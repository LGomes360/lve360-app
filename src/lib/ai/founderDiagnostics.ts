import "server-only";

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { isFounderUser } from "@/lib/productMode";
import { supabaseRoute } from "@/lib/supabase";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";

type Diagnostic = "model-probe" | "test-stack";

export async function diagnosticFounder() {
  try {
    const { data: { user }, error } = await supabaseRoute().auth.getUser();
    return !error && user && isFounderUser(user.id) ? user.id : null;
  } catch {
    return null;
  }
}

export async function authorizePaidTest(request: Request, test: Diagnostic) {
  const userId = await diagnosticFounder();
  if (!userId) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (request.headers.get("origin") !== new URL(request.url).origin ||
      request.headers.get("x-lve360-paid-test") !== test) {
    return NextResponse.json({ error: "confirmation_required" }, { status: 403 });
  }
  try {
    const admin = getSupabaseAdmin();
    // Reuse the service-only atomic counter across instances. The namespace
    // keeps these windows independent of invitations and of one another.
    const { data, error } = await admin.rpc("consume_invitation_request_rate_limit", {
      p_request_hash: createHash("sha256").update(`ai-test:${test}:${userId}`).digest("hex"),
      p_limit: 1,
      p_window_seconds: 300,
    });
    if (error || typeof data !== "boolean") throw new Error();
    if (!data) {
      return NextResponse.json({ error: "rate_limited" }, {
        status: 429, headers: { "Retry-After": "300" },
      });
    }
    const ledger = await admin.from("ai_generation_ledger").select("id", { head: true }).limit(1);
    if (ledger.error) throw new Error();
    return userId;
  } catch {
    return NextResponse.json({ error: "diagnostics_unavailable" }, { status: 503 });
  }
}
