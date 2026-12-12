import { NextResponse } from "next/server";
import { authorizePaidTest, diagnosticFounder } from "@/lib/ai/founderDiagnostics";
import { generateAI, listAvailableModels, ProbeLedgerError } from "@/lib/ai/gateway";
import { resolvedModels } from "@/lib/ai/modelConfig";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function disabled() {
  const vercelEnvironment = process.env.VERCEL_ENV;
  return vercelEnvironment === "production" ||
    (vercelEnvironment !== "preview" && process.env.NODE_ENV === "production");
}

export async function GET() {
  if (disabled() || !(await diagnosticFounder())) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const key_present = Boolean(process.env.OPENAI_API_KEY?.trim());
  let available_latest_models: string[] = [];
  let model_catalog_error: string | null = null;
  if (key_present) {
    try {
      available_latest_models = (await listAvailableModels())
        .filter((id) => /^gpt-5\.(4|5|6)(-|$)/.test(id))
        .sort();
    } catch {
      model_catalog_error = "catalog_unavailable";
    }
  }
  return NextResponse.json({
    probe: "not_run", key_present, resolved: resolvedModels(), available_latest_models, model_catalog_error,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

async function pingModel(task: "model_probe_mini" | "model_probe_main", userId: string) {
  try {
    const response = await generateAI({
      task, userId, messages: "Reply exactly: ok", maxTokens: 256, timeoutMs: 10_000,
    });
    const ok = response.text.trim().toLowerCase() === "ok";
    return {
      ok, used: response.modelUsed,
      prompt_tokens: response.usage?.prompt_tokens ?? null,
      completion_tokens: response.usage?.completion_tokens ?? null,
      error: ok ? null : "unexpected_response",
    };
  } catch (error) {
    if (error instanceof ProbeLedgerError) throw error;
    return { ok: false, error: "probe_failed" };
  }
}

export async function POST(request: Request) {
  if (disabled()) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const founder = await authorizePaidTest(request, "model-probe");
  if (typeof founder !== "string") return founder;
  const key_present = Boolean(process.env.OPENAI_API_KEY?.trim());
  if (!key_present) return NextResponse.json({ ok: false, key_present }, { status: 503 });

  try {
    // Do not start a second paid request if accounting failed on the first.
    const mini = await pingModel("model_probe_mini", founder);
    const main = await pingModel("model_probe_main", founder);
    const ok = mini.ok && main.ok && key_present;
    return NextResponse.json({ ok, mini, main, resolved: resolvedModels(), key_present },
      { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ ok: false, error: "accounting_unavailable" }, { status: 503 });
  }
}
