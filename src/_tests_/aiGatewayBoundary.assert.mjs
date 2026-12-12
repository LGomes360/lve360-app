import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";

const transport = "src/lib/openai.ts";
const gateway = "src/lib/ai/gateway.ts";
const provider = /^(?:npm:|jsr:)?(?:openai|@openai\/[^/]+|@ai-sdk\/openai(?:-compatible)?|@langchain\/openai|@azure\/openai|ai)(?:[/@]|$)/i;
const endpoint = /(?:\bapi\.openai\.com\b|\.openai\.azure\.com\b|\bai-gateway\.vercel\.sh\b|(?:^|\s|\/v1)\/(?:responses|chat\/completions|embeddings|images\/(?:generations|edits|variations)|audio\/(?:transcriptions|translations|speech)|realtime|batches|fine_tuning\/jobs|vector_stores|assistants|threads)(?:[/?#\s'"]|$))/i;
const operation = /(?:^|\.)(?:responses\.(?:create|stream|parse)|(?:chat\.)?completions\.(?:create|stream|parse)|embeddings\.create|images\.(?:generate|edit|createVariation)|audio\.(?:speech|transcriptions|translations)\.create|(?:batches|assistants|vectorStores|runs|fineTuning\.jobs|videos)\.create)$/;

function literal(node) {
  if (!node) return "";
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(s => " " + s.literal.text).join("");
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return literal(node.left) + literal(node.right);
  }
  return "";
}

function inspect(file, source) {
  const problems = [];
  if (!/\.[cm]?[jt]sx?$/i.test(file)) {
    // Non-JS scripts, SQL, inline CI commands, package scripts and other runtimes.
    if (endpoint.test(source) || /\b(?:from|import|require|using)\s*[( ]*['"]?(?:openai\b|@openai\/|@ai-sdk\/openai\b)|\bopenai\s+(?:api|responses|chat)\b|\b(?:responses|embeddings|completions)\.create\s*\(/i.test(source)) {
      problems.push(file + " - review provider call outside JS transport");
    }
    return problems;
  }

  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function inside(node, fn) {
    return ts.findAncestor(node, n => ts.isFunctionDeclaration(n))?.name?.text === fn;
  }
  function reject(node, why) {
    const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    problems.push(file + ":" + line + " - " + why);
  }
  function checkModule(node, name) {
    if (!name) return;
    if (provider.test(name) && !(file === transport && name === "openai")) {
      reject(node, "direct provider import");
    }
    const target = name.startsWith(".") ? posix.join(posix.dirname(file), name) : name.replace(/^@\//, "");
    if (/^(?:src\/)?lib\/openai(?:\.[cm]?[jt]s)?$/i.test(posix.normalize(target))) {
      const catalogOnly = ts.isExportDeclaration(node) && node.exportClause &&
        ts.isNamedExports(node.exportClause) && node.exportClause.elements.every(
          e => (e.propertyName ?? e.name).text === "listAvailableModels");
      if (file !== gateway || (ts.isExportDeclaration(node) && !catalogOnly)) {
        reject(node, "transport access outside the approved gateway");
      }
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.isTypeOnly || node.importClause?.isTypeOnly) return;
      checkModule(node, literal(node.moduleSpecifier));
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      checkModule(node, literal(node.moduleReference.expression));
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const name = node.expression.getText(tree).replace(/\s|\?/g, "").replace(/\[['"](\w+)['"]\]/g, ".$1");
      if (name === "import" || name === "require" || name === "module.require") {
        checkModule(node, literal(node.arguments?.[0]));
      }
      if (operation.test(name) && !(file === transport && name === "getClient().responses.create" && inside(node, "callOpenAI"))) {
        reject(node, "direct model operation");
      }
      if (file !== transport && /^(?:OpenAI|AzureOpenAI|ChatOpenAI|OpenAIEmbeddings)$/.test(name)) {
        reject(node, "direct provider client");
      }
      if (/(?:^|\.)callOpenAI$/.test(name) && !(file === gateway && inside(node, "generateAI"))) {
        reject(node, "ungated generation");
      }
    }
    if (endpoint.test(literal(node))) reject(node, "direct provider endpoint");
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return problems;
}

// These are inert input strings. Exercise the scanner itself without loading any SDK.
const host = ["api", "openai", "com"].join(".");
for (const [file, source] of [
  ["app/api/new/route.ts", 'import Client from "openai";'],
  ["src/lib/new.ts", 'export * from "./openai.js"'],
  ["src/lib/new.ts", 'export { callOpenAI as generate } from "@/lib/openai"'],
  ["src/_tests_/new.mjs", 'const client = require("openai")'],
  ["supabase/functions/demo/index.ts", 'import Client from "npm:openai@4"'],
  ["scripts/run.cjs", 'require("../src/lib/openai")'],
  ["src/foo.ts", 'const m = await import("@openai/agents")'],
  ["src/foo.ts", 'const m = await import("@/lib/" + "openai")'],
  ["src/foo.ts", 'client["images"].generate(input)'],
  ["src/foo.ts", "sdk?.audio.transcriptions.create(options)"],
  ["app/api/new/route.ts", 'fetch("https://' + host + '/v1/" + type)'],
  ["scripts/run.py", "from openai import OpenAI"],
  [".github/workflows/run.yml", "run: curl https://" + host + "/v1/models"],
  ["package.json", '{"scripts":{"run":"openai api chat.completions.create"}}'],
  [gateway, 'export * from "@/lib/openai"'],
  [gateway, 'function debug() { return callOpenAI(model, text) }'],
  [transport, 'function listAvailableModels() { return getClient().responses.create(payload) }'],
  ["src/api.ts", ['fetch(`${base}/v1', 'chat', 'completions`)'].join("/")],
]) assert.ok(inspect(file, source).length, file + " fixture must fail");

assert.deepEqual(inspect(transport, 'import Client from "openai"; getClient().models.list()'), []);
assert.deepEqual(inspect(gateway, 'import { callOpenAI } from "@/lib/openai"'), []);
assert.deepEqual(inspect("app/example.ts", 'import type { ChatMsg } from "@/lib/openai"'), []);
assert.deepEqual(inspect("app/example.ts", 'fetch("/api/coach"); generateAI(opts)'), []);
assert.deepEqual(inspect("app/example.ts", 'fetch("/api/threads")'), []);
assert.doesNotMatch(readFileSync(".github/workflows/ci.yml", "utf8"),
  /\$\{\{\s*secrets\.OPENAI_API_KEY\s*\}\}/, "CI must only check presence of the AI key");

const files = execFileSync("git", [
  "-c", "safe.directory=" + process.cwd().replaceAll("\\", "/"),
  "ls-files", "-z", "--cached", "--others", "--exclude-standard",
], { encoding: "utf8" }).split("\0").filter(Boolean);
const sources = files.filter(file => /\.(?:[cm]?[jt]sx?|py|rb|php|go|rs|sh|bash|ps1|cmd|bat|ya?ml|sql|html|swift|java|cs|vue|svelte|mdx)$/i.test(file)
  || /(?:^|\/)(?:package\.json|Dockerfile|Makefile)$/.test(file));
assert.ok(sources.includes(gateway) && sources.includes(transport), "Expected full source checkout");
const violations = sources.flatMap(file => inspect(file, readFileSync(file, "utf8")));
assert.deepEqual(violations, [], "Route paid calls through generateAI:\n" + violations.join("\n"));
console.log("AI gateway boundary passed across " + sources.length + " source files.");
