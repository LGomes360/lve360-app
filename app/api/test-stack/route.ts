import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { generateStackForSubmission } from "@/lib/generateStack";
import { authorizePaidTest } from "@/lib/ai/founderDiagnostics";

export async function POST(req: NextRequest) {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL_ENV) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const founder = await authorizePaidTest(req, "test-stack");
  if (typeof founder !== "string") return founder;

  try {
    const body = await req.json().catch(() => ({}));
    const submissionId = String(body.submissionId ?? body.submission_id ?? "").trim();
    if (!submissionId) {
      return NextResponse.json({ error: "submissionId required" }, { status: 400 });
    }

    const result = await generateStackForSubmission(submissionId, {
      requiredOwnerId: founder, actorId: founder, source: "test",
      forceRegenerate: true,
      generationReason: "developer-test",
    });

    return NextResponse.json({ ok: true, result });
  } catch {
    return NextResponse.json(
      { ok: false, error: "generation_failed" },
      { status: 500 },
    );
  }
}
