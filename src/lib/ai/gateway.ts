import "server-only";

import { isFounderUser } from "@/lib/productMode";
import { aiBinding } from "@/lib/ai/binding";
import { createHash, randomUUID } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { callOpenAI, type ChatMsg, type JsonSchemaResponseFormat, type NormalizedLLMResponse } from "@/lib/openai";
import { candidateModels, taskProfile, type AiTask } from "@/lib/ai/modelConfig";
import { estimatedCostUsd, modelPrice } from "@/lib/ai/modelPricing";

export { listAvailableModels } from "@/lib/openai";

type GenerateAiOptions = {
  task: AiTask;
  operationId?: string;
  actorId?: string | null;
  source?: "internal" | "refresh" | "test" | "intake";
  signal?: AbortSignal;
  messages: ChatMsg[] | string;
  userId?: string | null;
  maxTokens?: number;
  timeoutMs?: number;
  temperature?: number;
  responseFormat?: JsonSchemaResponseFormat;
};

function stableHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function safetyIdentifier(userId?: string | null) {
  return userId ? stableHash({ namespace: "lve360-member", userId }) : undefined;
}

function errorCode(error: unknown) {
  // SDK error bodies, codes, and messages may echo sensitive request data.
  if (error instanceof Error && /timeout|timed out/i.test(error.message)) return "timeout";
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599
    ? `http_${status}` : "generation_failed";
}

async function recordGeneration(row: Record<string, unknown>) {
  try {
    const ledger = getSupabaseAdmin().from("ai_generation_ledger");
    const { error } = await ledger.insert(row);
    if (!error) return true;
    // Schema cache during rollout: retain the original accounting fields.
    if (error.code === "PGRST204" || error.code === "42703") {
      const legacy = Object.fromEntries(Object.entries(row).filter(([key]) =>
        ["id","user_id","task","capability","prompt_version","context_hash","requested_model",
         "model_used","fallback_used","status","prompt_tokens","cached_input_tokens",
         "completion_tokens","reasoning_tokens","total_tokens","latency_ms","estimated_cost_usd","error_code"].includes(key)));
      await ledger.insert(legacy);
    }
  } catch { /* Never log provider or database payloads. */ }
  console.warn("[ai.gateway] attribution unavailable");
  return false;
}

export class ProbeLedgerError extends Error {}

export async function finishOperation(operationId: string, accepted: boolean, reportId?: string | null) {
  try {
    const { error } = await getSupabaseAdmin().from("ai_generation_ledger")
      .update({ application_outcome: accepted ? "accepted" : "rejected", report_id: reportId ?? null })
      .eq("operation_id", operationId).eq("status", "succeeded").is("application_outcome", null);
    if (!error) return;
  } catch { /* Telemetry must never trigger regeneration. */ }
  console.warn("[ai.gateway] outcome unavailable");
}

function providerId(value: unknown, prefix: string) {
  return typeof value === "string" && value.startsWith(prefix) && /^[a-zA-Z0-9_-]{8,120}$/.test(value)
    ? value : null;
}

export async function parseGeneration<T>(response: { text: string; finish: (accepted: boolean) => Promise<void> }, parse: (text: string) => T) {
  let accepted = false;
  try {
    const value = parse(response.text);
    accepted = value != null;
    return value;
  } finally {
    await response.finish(accepted);
  }
}

export async function generateAI(options: GenerateAiOptions) {
  const profile = taskProfile(options.task);
  const probe = options.task.startsWith("model_probe_");
  const blueprint = options.task.startsWith("blueprint_");
  const [model] = candidateModels(profile.capability);
  const binding = aiBinding();
  const actor = options.source === "internal" ? null : options.actorId ?? (blueprint ? null : options.userId);
  const generationId = randomUUID();
  const contextHash = stableHash({ task: options.task, promptVersion: profile.promptVersion, messages: options.messages });
  const base = {
    user_id: options.userId ?? null, actor_id: actor ?? null,
    actor_kind: probe || options.source === "test" ? "test" : options.source === "internal" ? "system"
      : !actor ? "unknown" : isFounderUser(actor) ? "founder" : "customer",
    operation_id: options.operationId ?? generationId, generation_id: generationId,
    environment: binding.environment, deployment_version: binding.version,
    provider_project: binding.project ?? null, provider_key_id: binding.key ?? null,
    workflow: blueprint ? "blueprint_" + (options.source ?? "unknown") : probe ? "model_check" : options.task,
    task: options.task, capability: profile.capability, prompt_version: profile.promptVersion,
    context_hash: contextHash,
    requested_model: model, fallback_used: false, price_version: "2026-08-30",
  };
  const deadline = Date.now() + (options.timeoutMs ?? 75_000);
  for (let attempt = 1; ; attempt++) {
    const start = Date.now();
    const remaining = deadline - start;
    if (remaining <= 0 || options.signal?.aborted) throw new Error(options.signal?.aborted ? "aborted" : "timeout");
    const row = { ...base, id: randomUUID(), attempt_number: attempt, started_at: new Date(start).toISOString() };
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, remaining);
    let response: NormalizedLLMResponse;
    try {
      const pending = callOpenAI(model, options.messages, {
        maxTokens: options.maxTokens, timeoutMs: remaining, signal: controller.signal,
        temperature: options.temperature, reasoningEffort: profile.reasoningEffort,
        safetyIdentifier: safetyIdentifier(options.userId), responseFormat: options.responseFormat,
      });
      response = await Promise.race([pending, new Promise<never>((_, reject) =>
        controller.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true }))]);
    } catch (error) {
      const code = options.signal?.aborted ? "aborted" : errorCode(error);
      const recorded = await recordGeneration({
        ...row, model_used: model, actual_model: null, status: "failed", error_code: code,
        provider_request_id: providerId((error as { request_id?: unknown })?.request_id, "req_"),
        application_outcome: code === "timeout" || code === "aborted" ? code : "failed",
        usage_coverage: "unknown", price_coverage: "unknown", estimated_cost_usd: null,
        latency_ms: Date.now() - start, finished_at: new Date().toISOString(),
      });
      if (probe && !recorded) throw new ProbeLedgerError();
      // Retry only explicit transient HTTP responses within the original budget.
      const delay = 500 * attempt;
      if (!probe && attempt < 3 && /^http_(408|409|429|5\d\d)$/.test(code) && Date.now() + delay < deadline) {
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      throw new Error(code);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    }

    const raw = response.__raw as { model?: string; id?: unknown; _request_id?: unknown } | undefined;
    const modelUsed = raw?.model || model;
    const u = response.usage;
    const cost = raw?.model ? estimatedCostUsd(modelUsed, response.usage) : null;
    const complete = u?.prompt_tokens != null && u.completion_tokens != null && u.cached_tokens != null;
    const recorded = await recordGeneration({
      ...row, model_used: modelUsed, actual_model: raw?.model ?? null, status: "succeeded",
      provider_request_id: providerId(raw?._request_id, "req_"), provider_response_id: providerId(raw?.id, "resp_"),
      prompt_tokens: u?.prompt_tokens ?? null, cached_input_tokens: u?.cached_tokens ?? null,
      completion_tokens: u?.completion_tokens ?? null, reasoning_tokens: u?.reasoning_tokens ?? null,
      total_tokens: u?.total_tokens ?? null, estimated_cost_usd: cost,
      usage_coverage: complete ? "complete" : u ? "partial" : "unknown",
      price_coverage: cost != null ? "estimated" : raw?.model && !modelPrice(modelUsed) ? "unpriced" : "unknown",
      application_outcome: probe ? (response.text.trim().toLowerCase() === "ok" ? "accepted" : "rejected") : null,
      latency_ms: Date.now() - start, finished_at: new Date().toISOString(),
    });
    if (probe && !recorded) throw new ProbeLedgerError();
    return { ...response, finish: async (accepted: boolean) => {
      try {
        const { error } = await getSupabaseAdmin().from("ai_generation_ledger")
          .update({ application_outcome: accepted ? "accepted" : "rejected" })
          .eq("id", row.id).is("application_outcome", null);
        if (!error) return;
      } catch { /* Preserve the application result. */ }
      console.warn("[ai.gateway] validation outcome unavailable");
    } };
  }
}

