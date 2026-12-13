/* eslint-disable no-console */
// Low-level OpenAI transport. Product features should call the task-aware
// gateway in src/lib/ai/gateway.ts instead of selecting models directly.

import "server-only";
import OpenAI from "openai";
import { extractResponsesText } from "@/lib/ai/responsesText";

/** ANCHOR: ChatMsg */
export type ChatMsg = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
};

export type CallOpts = {
  maxTokens?: number;     // output-token cap; min 16
  max?: number;           // alias of maxTokens
  temperature?: number;   // only sent to non-reasoning model families
  timeoutMs?: number;     // default 75s
  singleAttempt?: boolean;
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  safetyIdentifier?: string;
  responseFormat?: JsonSchemaResponseFormat;
};

export type JsonSchemaResponseFormat = {
  type: "json_schema";
  name: string;
  description?: string;
  schema: Record<string, unknown>;
  strict?: boolean;
};

/** ANCHOR: NormalizedLLMResponse */
export type NormalizedLLMResponse = {
  model: string;
  modelUsed?: string;
  text: string;
  usage?: {
    total_tokens?: number | null;
    prompt_tokens?: number | null;
    completion_tokens?: number | null;
    cached_tokens?: number | null;
    reasoning_tokens?: number | null;
  };
  __raw?: unknown; // carry through for debugging
};

let client: OpenAI | null = null;

function getClient() {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY missing");
  if (!client) client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return client;
}

// Read-only catalog metadata. Never invoke generation to discover model access.
export async function listAvailableModels() {
  const models = await getClient().models.list({ maxRetries: 0, timeout: 5_000 });
  return models.data.map((model) => model.id);
}

function pickMaxTokens(opts?: CallOpts) {
  const v = typeof opts?.maxTokens === "number" ? opts!.maxTokens : opts?.max;
  return typeof v === "number" ? v : undefined;
}

/**
 * Build one privacy-conscious Responses API payload for every supported text
 * model. The task gateway controls the model and reasoning settings.
 */
function toResponsesPayload(model: string, messages: ChatMsg[], opts?: CallOpts) {
  const minOut = 16;
  const want = Math.max(pickMaxTokens(opts) ?? 256, minOut);

  let instructions = "";
  const input: Array<{ role: "user" | "assistant"; content: string }> = [];

  for (const m of messages) {
    if (m.role === "system") {
      instructions += (instructions ? "\n" : "") + m.content;
    } else {
      input.push({ role: m.role === "user" ? "user" : "assistant", content: m.content });
    }
  }

  const body: any = {
    model,
    input: input.length ? input : [{ role: "user", content: " " }],
    max_output_tokens: want,
    store: false,
  };
  if (instructions.trim()) body.instructions = instructions.trim();
  if (opts?.responseFormat) body.text = { format: opts.responseFormat };
  if (opts?.safetyIdentifier) body.safety_identifier = opts.safetyIdentifier;
  if (model.toLowerCase().startsWith("gpt-5") && opts?.reasoningEffort) {
    body.reasoning = { effort: opts.reasoningEffort };
  } else if (typeof opts?.temperature === "number") {
    body.temperature = opts.temperature;
  }

  return body;
}

function usageFromResponses(resp: any) {
  const u = resp?.usage || {};
  const input = u.input_tokens ?? u.prompt_tokens ?? null;
  const output = u.output_tokens ?? u.completion_tokens ?? null;
  const total = u.total_tokens ?? (input != null && output != null ? input + output : null);
  const cached = u.input_tokens_details?.cached_tokens ?? u.prompt_tokens_details?.cached_tokens ?? null;
  const reasoning = u.output_tokens_details?.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens ?? null;
  return input != null || output != null || total != null
    ? {
        total_tokens: total,
        prompt_tokens: input,
        completion_tokens: output,
        cached_tokens: cached,
        reasoning_tokens: reasoning,
      }
    : undefined;
}

/** ANCHOR: callOpenAI (canonical) */
export async function callOpenAI(
  model: string,
  messagesOrString: ChatMsg[] | string,
  opts: CallOpts = {}
): Promise<NormalizedLLMResponse> {
  const messages: ChatMsg[] = Array.isArray(messagesOrString)
    ? messagesOrString
    : [{ role: "user", content: String(messagesOrString) }];

  const timeoutMs = opts.timeoutMs ?? 75_000;

  const body = toResponsesPayload(model, messages, opts);

  const resp = await new Promise<any>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`OpenAI Responses timeout after ${timeoutMs} ms`)), timeoutMs);
    const requestOptions = opts.singleAttempt ? { maxRetries: 0, timeout: timeoutMs } : undefined;
    getClient().responses.create(body, requestOptions).then((r) => { clearTimeout(t); resolve(r); })
      .catch((e) => { clearTimeout(t); reject(e); });
  });

  const text = extractResponsesText(resp);

  return {
    model: (resp as any)?.model ?? model,
    modelUsed: (resp as any)?.model ?? model,
    text,
    usage: usageFromResponses(resp),
    __raw: resp,
  };
}

// --- Back-compat type shim ---------------------------------------------------
export type LLMResult = NormalizedLLMResponse;
