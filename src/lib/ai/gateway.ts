import "server-only";

import { createHash } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { callOpenAI, type ChatMsg, type JsonSchemaResponseFormat, type NormalizedLLMResponse } from "@/lib/openai";
import { candidateModels, taskProfile, type AiTask } from "@/lib/ai/modelConfig";
import { estimatedCostUsd } from "@/lib/ai/modelPricing";

export { listAvailableModels } from "@/lib/openai";

type GenerateAiOptions = {
  task: AiTask;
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
    const { error } = await getSupabaseAdmin().from("ai_generation_ledger").insert(row);
    if (!error) return true;
  } catch {
    // Never emit the database error or row, even during a migration.
  }
  console.warn("[ai.gateway] usage ledger write failed");
  return false;
}

export class ProbeLedgerError extends Error {}

export async function generateAI(options: GenerateAiOptions): Promise<NormalizedLLMResponse> {
  const profile = taskProfile(options.task);
  const probe = options.task === "model_probe_mini" || options.task === "model_probe_main";
  const models = candidateModels(profile.capability);
  const requestedModel = models[0];
  const contextHash = stableHash({
    task: options.task,
    promptVersion: profile.promptVersion,
    messages: options.messages,
  });
  const startedAt = Date.now();
  let lastError: unknown = null;

  for (const [index, model] of models.entries()) {
    try {
      const response = await callOpenAI(model, options.messages, {
        maxTokens: options.maxTokens,
        timeoutMs: options.timeoutMs,
        singleAttempt: probe,
        temperature: options.temperature,
        reasoningEffort: profile.reasoningEffort,
        safetyIdentifier: safetyIdentifier(options.userId),
        responseFormat: options.responseFormat,
      });
      const modelUsed = response.modelUsed || response.model || model;
      const usage = response.usage;

      const recorded = await recordGeneration({
        user_id: options.userId ?? null,
        task: options.task,
        capability: profile.capability,
        prompt_version: profile.promptVersion,
        context_hash: contextHash,
        requested_model: requestedModel,
        model_used: modelUsed,
        fallback_used: index > 0,
        status: "succeeded",
        prompt_tokens: usage?.prompt_tokens ?? null,
        cached_input_tokens: usage?.cached_tokens ?? null,
        completion_tokens: usage?.completion_tokens ?? null,
        reasoning_tokens: usage?.reasoning_tokens ?? null,
        total_tokens: usage?.total_tokens ?? null,
        latency_ms: Date.now() - startedAt,
        estimated_cost_usd: estimatedCostUsd(modelUsed, response.usage),
      });

      // Keep member generation available during ledger outages. A diagnostic
      // must not report success when the accounting check failed.
      if (probe && !recorded) throw new ProbeLedgerError();
      return response;
    } catch (error) {
      if (error instanceof ProbeLedgerError) throw error;
      lastError = error;
      console.warn("[ai.gateway] generation failed", options.task, errorCode(error));
    }
  }

  const recorded = await recordGeneration({
    user_id: options.userId ?? null,
    task: options.task,
    capability: profile.capability,
    prompt_version: profile.promptVersion,
    context_hash: contextHash,
    requested_model: requestedModel,
    model_used: models.at(-1) ?? requestedModel,
    fallback_used: models.length > 1,
    status: "failed",
    latency_ms: Date.now() - startedAt,
    error_code: errorCode(lastError),
  });

  if (probe && !recorded) throw new ProbeLedgerError();
  throw new Error(errorCode(lastError));
}

