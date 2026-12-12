# OpenAI call inventory and diagnostic checks

This inventory covers the repository through AI-COST-01, based on the main branch after PR195. All model generations use `generateAI` in `src/lib/ai/gateway.ts`, which chooses one configured model per task. Only the server transport in `src/lib/openai.ts` creates Responses requests. Each gateway call attempts to write one outcome to `ai_generation_ledger`. A multi-step workflow can produce several rows.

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

This change covers logical generations. Member ledger writes remain best effort. A write can fail after spend, product SDK retries can incur additional attempts, and timeouts can leave usage unknown. No actor classification, deployment separation or invoice reconciliation is inferred from user IDs or token estimates. AI-COST-02 handles attempt accounting and project isolation.

Rollback can disable both diagnostic routes with 404 while retaining the gateway checks. Avoid restoring paid GET requests or unauthenticated forced generation. No database, pricing, or credential rollback is needed.
