# OpenAI call inventory and diagnostic checks

This inventory covers the repository through AI-COST-01, based on the main branch after PR195. All model generations use `generateAI` in `src/lib/ai/gateway.ts`, which chooses one configured model per task. Only the server transport in `src/lib/openai.ts` creates Responses requests. Each transport attempt tries to write one outcome to `ai_generation_ledger`. A multi-step workflow can produce several rows.

## Where generation can happen

| Entry point | Implementation and ledger task | Attribution available today |
| --- | --- | --- |
| POST /api/generate-stack, including public and premium results and deferred Tally webhook requests | `generateStack.ts` runs `blueprint_recommendations`, `blueprint_safety`, `blueprint_narrative` and conditional `blueprint_repair` or `blueprint_repair_main` passes | Submission owner when present. Anonymous submissions can have a null user. |
| POST /api/blueprints/[stackId]/refresh | Same Blueprint tasks on generation. Reusing or copying existing results does not require a model call. | Authenticated owner |
| POST /api/test-stack | Local-only forced Blueprint generation with the same tasks and developer-test generation reason | Founder and submission owner must match |
| GET /api/today-brief | `todayBriefData.ts` can generate `today_brief` on a cache miss. Loading Today can incur cost. | Authenticated member |
| POST /api/coach | `contextualCoachData.ts` uses `contextual_coach` for generation and any bounded repair. Deterministic replies may skip generation. | Authenticated member |
| POST /api/daily-intention | `dailyIntentionData.ts` uses `daily_intention` for suggestions | Authenticated member |
| POST /api/routine/copilot | `routineCopilotData.ts` uses `routine_label_parser` | Authenticated member |
| POST /api/weekly-review/synthesis | `weeklySynthesisData.ts` uses `weekly_review_synthesis` when needed | Authenticated member |
| POST /api/ai-insights | Route calls `weekly_insight` | Authenticated member |
| POST /api/models-healthcheck | `model_probe_mini` then `model_probe_main`, both with fixed input, 256 output tokens maximum each and no SDK retries | Verified founder only in preview or local development |

The read-only catalog exception is `listAvailableModels()` in the transport, exposed through the gateway. GET /api/models-healthcheck can list models for a verified founder. It reports `probe: "not_run"` and never submits generation. Listing access alone does not establish working generation.

No paid call was found in the reminder dispatcher, scheduled workflows, health handoff MCP function, scripts, build or automated tests. CI checks OpenAI key presence without passing the credential to installation, tests or build. No current Agents execution, hosted tool calls (including web search), embeddings, images, speech/audio, realtime, video, fine-tuning, batches or vector-store operations were found. Before adding any, route billable work through the gateway and define usage units, safe metadata, pricing and failure coverage. External clients and other repositories using shared credentials are outside this inventory.

## Diagnostics

Both model-check methods return 404 in production. Missing or invalid founder identity also returns 404. The local test-stack route stays unavailable on Vercel and in production builds. Paid diagnostics require a verified founder session, a matching Origin and the explicit `X-LVE360-Paid-Test` header. Its value is `model-probe` for the two-model check or `test-stack` for a local Blueprint test. The latter requires the founder's own submission ID and can save a report. Never run paid diagnostics as uptime checks.

One paid run per founder per diagnostic is allowed every five minutes across instances sharing the database. The existing service-only atomic counter (`consume_invitation_request_rate_limit`) uses a separate hashed namespace. A denied run returns 429. Limiter or ledger read errors stop the run with 503. A failed probe ledger write also returns 503 and stops any remaining probe. A successful provider response with unexpected text can still cost money, so its row records transport success while the probe reports a mismatch. Responses omit sample text and provider errors.

## Verification and limits

Run `npm run qa:ai-gateway` or `npm run qa:release` from a Git checkout with Node 22. Fixtures execute the route, transport, and ledger logic with simulated dependencies. The architecture check scans tracked and non-ignored source files, including tests, CI commands and scripts. It checks JS/TS imports, exports, literal endpoints and recognized SDK calls, plus common provider signatures in other runtimes. Review computed URLs, dependency wrappers and generated code manually. Static analysis cannot guarantee coverage of arbitrary runtime behavior.

## AI-COST-02 rollout

1. Apply the additive pr197_ai_attribution migration before deploying. Old rows keep null attribution. The existing service role gets column updates only for application outcome and report association. Exports explicitly select member fields. Deleting a subject, actor or stack clears its corresponding reference.
2. In each deployment scope bind OPENAI_API_KEY separately as a server secret. Set LVE_AI_PROJECT_ID and LVE_AI_KEY_ID to the target provider IDs (proj_ and key_ prefixes). Set LVE_AI_PRODUCTION_PROJECT_ID and LVE_AI_PRODUCTION_KEY_ID to the production IDs for comparison, never the secret. Verify against the provider console. Labels cannot prove which secret was installed. The client sends the selected project to the provider.
3. Run npm run qa:env on Node 22.19+ with target settings. Without all four IDs the preflight fails. Legacy production alone can keep serving with all four absent while the founder separates projects. Preview, CI and local generation are disabled without the bindings. The non-production project and key must both differ from production unless the founder documents and approves LVE_AI_ALLOW_SHARED_PROJECT=true. Never set this flag by default. No paid call is needed in CI.
4. Verify signed-out diagnostics return 404 and the founder GET lists configured models once bound. No paid POST unless separately authorized.

Each terminal transport attempt has its own id and timestamps. Group by generation_id for retries and operation_id for Blueprint passes and coaching repairs. Sum known estimated_cost_usd across attempts and count null estimates separately. Never add cached or reasoning tokens to their parent totals. Pricing version identifies the local table, not the invoice. Dashboard generation counts now reflect attempts. Provider reconciliation remains separate.

Actor identity derives from verified server callers, independent of user_id (subject). Internal calls are system activity. Unverified intake stays unknown. Test calls use test, even for a paid subject. Workflow is a server-defined label. Provider success does not imply application acceptance. The report outcome covers the assembled report, including its repairs. Null outcome is unconfirmed. No prompts, provider bodies or credentials belong in telemetry.

SDK retries are disabled. Member calls may retry explicit 408, 409, 429 and 5xx responses twice within the original time budget. Aborts, ambiguous connection failures, timeouts and probes are not retried. Unknown spend stays unknown. A crash before terminal recording, late provider completion or storage outage can still leave gaps. Schema-cache misses attempt legacy insert using the same primary key. Never replay generation to fix accounting.

Rollback: restore PR196 code first, leave the additive columns and history intact, then revoke the migration's two column privileges if needed.

Rollback can disable both diagnostic routes with 404 while retaining the gateway checks. Avoid restoring paid GET requests or unauthenticated forced generation. No database, pricing, or credential rollback is needed.
