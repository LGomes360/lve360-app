import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Run the actual routes, auth, model selection, transport and gateway with
// in-memory dependencies. No process credentials or networking in this context.
const founderId = "10000000-0000-4000-8000-000000000001";
const env = { NODE_ENV: "production", VERCEL_ENV: "preview", LVE360_FOUNDER_USER_ID: founderId,
  OPENAI_API_KEY: "synthetic-only", OPENAI_MINI_MODEL: "test-mini", OPENAI_MAIN_MODEL: "test-main" };
const sensitive = "private-sentinel";
const failure = { status: 429, code: sensitive, message: sensitive };
const calls = [], rows = [], logs = [], limits = [];
let user = { id: founderId }, allowed = true, ledgerDown = false, insertFails = false;
let catalogCalls = 0, catalogFails = false, failModel, output = "ok";
const admin = {
  async rpc(name, options) {
    limits.push({ name, ...options });
    return { data: allowed };
  },
  from(table) {
    assert.equal(table, "ai_generation_ledger");
    return {
      select: () => ({ limit: () => ({ error: ledgerDown ? failure : null }) }),
      async insert(row) {
        if (insertFails) return { error: failure };
        rows.push(row);
        return {};
      },
    };
  },
};
class FakeProvider {
  models = { list: async () => {
    catalogCalls++;
    if (catalogFails) throw failure;
    return { data: [{ id: "gpt-5.6-luna" }, { id: "irrelevant" }] };
  } };
  responses = { create: async (body, options) => {
    calls.push({ body, options });
    if (body.model === failModel) throw failure;
    return { model: body.model + "-actual", output_text: output,
      usage: { input_tokens: 13, output_tokens: 5, input_tokens_details: { cached_tokens: 2 } } };
  } };
}
const modules = {
  "server-only": {}, "node:crypto": crypto, "next/server": { NextResponse: Response },
  openai: { default: FakeProvider },
  "@/lib/supabase": { supabaseRoute: () => ({ auth: { getUser: async () => ({ data: { user } }) } }) },
  "@/lib/supabaseAdmin": { getSupabaseAdmin: () => admin },
};
function load(file) {
  const exports = {};
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  runInNewContext(outputText, {
    exports, process: { env }, console: { warn: (...args) => logs.push(args) },
    URL, setTimeout, clearTimeout,
    require: name => { assert.ok(Object.hasOwn(modules, name), name); return modules[name]; },
  }, { filename: file });
  return exports;
}
modules["./productModeConfig"] = load("src/lib/productModeConfig.ts");
modules["./promptVersions.ts"] = load("src/lib/ai/promptVersions.ts");
for (const name of ["productMode", "ai/modelConfig", "ai/modelPricing", "ai/responsesText",
  "openai", "ai/gateway", "ai/founderDiagnostics"]) {
  modules["@/lib/" + name] = load("src/lib/" + name + ".ts");
}
const { GET, POST } = load("app/api/models-healthcheck/route.ts");
const origin = "https://preview.example";
function request(test = "model-probe", from = origin) {
  return new Request(origin + "/api/models-healthcheck", { method: "POST",
    headers: { origin: from, "x-lve360-paid-test": test },
    body: JSON.stringify({ userId: "forged", model: "forged", prompt: sensitive, submissionId: "sample" }),
  });
}

for (const value of ["production", undefined, "unexpected"]) {
  env.VERCEL_ENV = value;
  assert.equal((await GET()).status, 404);
  assert.equal((await POST(request())).status, 404);
}
env.VERCEL_ENV = "preview";
for (user of [null, { id: "other", user_metadata: { founder: true } }]) {
  assert.equal((await GET()).status, 404);
  assert.equal((await POST(request())).status, 404);
}
user = { id: founderId };
assert.equal((await POST(request(""))).status, 403);
assert.equal((await POST(request("model-probe", "https://other.example"))).status, 403);
assert.equal(limits.length + catalogCalls + calls.length, 0);

const passive = await (await GET()).json();
assert.equal(passive.probe, "not_run");
assert.deepEqual(passive.available_latest_models, ["gpt-5.6-luna"]);
catalogFails = true;
assert.equal((await (await GET()).json()).model_catalog_error, "catalog_unavailable");
allowed = false;
assert.equal((await POST(request())).status, 429);
allowed = null;
assert.equal((await POST(request())).status, 503);
allowed = true;
ledgerDown = true;
assert.equal((await POST(request())).status, 503);
ledgerDown = false;
env.OPENAI_API_KEY = "";
assert.equal((await POST(request())).status, 503);
env.OPENAI_API_KEY = "synthetic-only";
assert.equal(calls.length + rows.length, 0);

const paid = await (await POST(request())).json();
assert.equal(paid.ok, true);
assert.deepEqual(calls.map(c => c.body.model), ["test-mini", "test-main"]);
assert.deepEqual(rows.map(r => r.task), ["model_probe_mini", "model_probe_main"]);
assert.equal(limits[0].name, "consume_invitation_request_rate_limit");
assert.ok(limits.every(l => l.p_limit === 1 && l.p_window_seconds === 300 &&
  l.p_request_hash === limits[0].p_request_hash && /^[a-f0-9]{64}$/.test(l.p_request_hash)));
for (const { body, options } of calls) {
  assert.equal(body.store, false);
  assert.equal(body.max_output_tokens, 256);
  assert.equal(body.input[0].content, "Reply exactly: ok");
  assert.equal(options.maxRetries, 0);
  assert.equal(options.timeout, 10_000);
}
assert.ok(rows.every(r => r.user_id === founderId && r.status === "succeeded" &&
  r.model_used === r.requested_model + "-actual" && !r.fallback_used && r.total_tokens === 18 &&
  r.cached_input_tokens === 2 && r.estimated_cost_usd === null && /^[a-f0-9]{64}$/.test(r.context_hash)));

failModel = "test-mini";
output = "not ok " + sensitive;
const failed = await (await POST(request())).json();
assert.equal(failed.ok, false);
assert.equal(failed.mini.error, "probe_failed");
assert.equal(failed.main.error, "unexpected_response");
assert.equal(rows[2].status, "failed");
assert.equal(rows[2].error_code, "http_429");
assert.equal(rows[3].status, "succeeded"); // Paid response, but failed the diagnostic.
assert.equal(rows.length, 4);
insertFails = true;
for (failModel of ["test-mini", undefined]) {
  const before = calls.length;
  assert.equal((await POST(request())).status, 503);
  assert.equal(calls.length, before + 1, "stop spending after accounting failure");
}
const member = await modules["@/lib/ai/gateway"].generateAI({ task: "today_brief", messages: sensitive });
assert.equal(member.text, output, "ordinary member generation survives a ledger outage");
assert.equal(calls.at(-1).options, undefined);
assert.doesNotMatch(JSON.stringify({ logs, rows, paid, failed }), /private-sentinel|synthetic-only|Reply exactly/);

let owner;
modules["@/lib/generateStack"] = { generateStackForSubmission: async (_id, options) => {
  owner = options.requiredOwnerId;
} };
const stack = load("app/api/test-stack/route.ts");
assert.equal((await stack.POST(request("test-stack"))).status, 404);
env.NODE_ENV = "development";
delete env.VERCEL_ENV;
assert.equal((await stack.POST(request())).status, 403);
assert.equal((await stack.POST(request("test-stack"))).status, 200);
assert.equal(owner, founderId);
assert.notEqual(limits.at(-1).p_request_hash, limits[0].p_request_hash);
const filters = {};
modules["@/lib/supabase"].supabaseAdmin = { from: () => ({
  select() { return this; },
  eq(key, value) { filters[key] = value; return this; },
  single() { return { data: null }; },
}) };
const { getSubmissionWithChildren } = load("src/lib/getSubmissionWithChildren.ts");
await assert.rejects(getSubmissionWithChildren("sample", founderId), /not found/);
assert.deepEqual(filters, { id: "sample", user_id: founderId });
const generator = readFileSync("src/lib/generateStack.ts", "utf8");
assert.match(generator, /getSubmissionWithChildren\(id, options\?\.requiredOwnerId\)/);
assert.doesNotMatch(generator, /gen\.intake\.check|evidence\.lookup|evidence\.fuzzy_match|ledger_item_names:/);
assert.doesNotMatch(readFileSync("app/api/generate-stack/route.ts", "utf8"),
  /logFailure\([^)]*\bbody\b|console\.error\([^)]*\b(?:err|error|genErr|msg)\s*\)/);
console.log("Founder diagnostics and gateway accounting passed with stubbed dependencies.");
