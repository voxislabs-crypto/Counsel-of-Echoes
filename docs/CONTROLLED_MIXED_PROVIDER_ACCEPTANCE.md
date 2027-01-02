# Controlled Mixed-Provider Council Acceptance

**Status:** Bounded live execution completed on 2027-01-01; comparative quality evaluation and production approval remain open.
**Scope:** Bounded acceptance of the three voting seats using distinct direct providers, plus the mandatory non-voting Judge.
**Safety:** No production autonomy, no Forge execution, no changes to saved seat bindings, and no credential output.

## Why this run is needed

The current saved assignments put Architect, Contrarian, Catalyst, and Judge behind OpenRouter. That gives model diversity but does not prove direct cross-provider behavior. This acceptance profile deliberately uses three distinct provider adapters for the voting seats.

## Staged test profile

| Logical seat | CoE binding | Model | Reason |
|---|---|---|---|
| Architect | OpenAI | `gpt-5.4-mini` | Direct OpenAI adapter |
| Contrarian | Cloudflare Workers AI | `@cf/zai-org/glm-4.7-flash` | Direct Cloudflare OpenAI-compatible streaming adapter |
| Catalyst | Groq | `openai/gpt-oss-120b` | Direct Groq OpenAI-compatible streaming adapter |
| Judge | Cohere | `command-a-plus-05-2026` | Direct Cohere compatibility endpoint for supervisory completion |

This is a temporary in-memory test profile only. It must not be saved to `data/settings/seat-bindings.json`. Provider catalog membership and saved connection status are preflight signals, not proof that the exact model endpoint will accept a request.

## Test sequence

### Gate 0 — no-call preflight

Run `npm run build`, then `node scripts/controlled-mixed-provider-preflight.mjs`.

The preflight verifies:
- Live provider mode is selected.
- Each staged provider is enabled and has a configured credential.
- Each exact model ID appears in that provider's current model catalog.
- Provider connection status is currently recorded as connected.
- The current saved assignments are reported for comparison, but never modified.

No provider API requests are made by this preflight.

### Gate 1 — independent seat smoke tests

After explicit approval to spend provider credits, send one small, bounded prompt to each voting seat independently. Record provider/model, latency, success/failure, and response. Do not treat self-reported quality as a score.

### Gate 2 — one bounded full Council run

Run one representative architecture/debugging task through all three seats and the Judge. Capture the opening proposals, critiques, Judge decisions, final synthesis, RunStore events, and Blackboard projection. Enforce a finite run deadline and stop on provider errors or repeated Judge stalls.

### Gate 3 — evaluate contribution

Compare each seat's unique findings against a separately prepared reference checklist. Identify:
- Correct issues discovered only by one seat.
- Incorrect claims and unsupported assumptions.
- Critiques that materially improve or correct another seat.
- Redundant contributions and unproductive disagreement.
- Judge decisions that correctly redirect, continue, pause, or close.
- Whether the final synthesis is more accurate and actionable than the best independent opening answer.

### Gate 4 — report and preserve

Save a redacted report with the exact test profile, model/provider versions if returned, timings, failure details, and trace references. Never save API keys or authorization headers. Keep the saved production seat bindings unchanged unless a separate reassignment is explicitly approved.

## Stop conditions

Stop the run if any provider returns an authentication/configuration error, the Judge repeatedly stalls, the run exceeds its bounded deadline, or output becomes malformed enough that the trace cannot be trusted. Do not silently substitute a different provider/model.

## Current known provider constraints

- Anthropic returned HTTP 400 because the account credit balance is insufficient. No credits were purchased.
- OpenRouter returned HTTP 429 because its free-model daily allowance was exhausted. The previous `recursive/flint-v1.1:free` Judge assignment is therefore not used for this acceptance run.
- NVIDIA NIM has a saved credential and a previously recorded connected status, but a fresh live request returned HTTP 401. Its registry status was updated to failed; the credential needs rotation before NVIDIA can be used again.
- xAI has a saved credential, but a fresh model-catalog request returned HTTP 403. Its registry status remains failed; check account/API access and rotate the key if necessary.
- Ollama's saved LAN endpoint timed out on `/api/tags` and its connection status was updated to failed. The endpoint at `192.168.1.2:11434` was unreachable during this test window.
- Cloudflare Workers AI and Cohere both completed fresh live inference using their existing saved credentials. No new account signup was needed.

## Execution boundary

A successful smoke test proves only request/response compatibility. A successful full run proves only that the tested configuration completed the tested scenario. Neither result enables production autonomy or authorizes Forge changes.

## Live acceptance results — 2027-01-01

### Independent provider smoke tests

| Provider / model | Path | Result | Latency |
|---|---|---:|---:|
| Cloudflare / `@cf/zai-org/glm-4.7-flash` | `LiveProvider.propose` | Success; 3 validated claims | 27,151 ms |
| Cohere / `command-a-plus-05-2026` | `LiveProvider.propose` | Success; 2 validated claims | 15,296 ms |
| Cohere / `command-a-plus-05-2026` | Council Judge `completePrompt` | Success | 1,534 ms |
| Cloudflare / `@cf/zai-org/glm-4.7-flash` | Council seat streaming | Success; 16 streamed tokens | 5,339 ms |
| NVIDIA / `nvidia/nemotron-3.5-lightning-30b-a3b` | `LiveProvider.propose` | HTTP 401 | 610 ms |

### Bounded four-provider Council loop

- Run ID: `0c1caab2-44f3-45eb-8e77-6a06d5fc2303`.
- Profile: Architect/OpenAI `gpt-5.4-mini`; Contrarian/Cloudflare `@cf/zai-org/glm-4.7-flash`; Catalyst/Groq `openai/gpt-oss-120b`; Judge/Cohere `command-a-plus-05-2026`.
- Outcome: completed normally in 23,226 ms; no timeout and no fallback.
- All three voting seats completed and recorded three canonical conversation turns.
- The Judge completed its supervisory call and recorded a `conclude` decision with confidence 1.0.
- RunStore recorded 10 provider-call lifecycle events (five started/completed calls), four Blackboard entries, three private seat notes, one Judge private observation, and the completed lifecycle event.
- The Judge synthesis covered fail-fast handling for authentication and quota failures, schema validation with bounded retries, timeout detection/manual escalation for a stalled Judge, and operator approval before provider reassignment.

### Classic proposal/critique/synthesis pipeline

- Run ID: `2b2c41d5-42ed-4990-b437-d41c08617bde`.
- Profile: Architect/Cohere `command-a-plus-05-2026`; Contrarian/Groq `qwen/qwen3.8-27b`; Catalyst/Cohere `command-a-plus-05-2026`.
- Outcome: completed normally in 22,219 ms.
- Three proposals and three critiques completed; one synthesis completed; `run.completed` was recorded.
- Groq Qwen 3.8 27B was selected as the synthesis Judge through the existing Contrarian-seat preference. No fallback occurred.
- The synthesis returned low confidence and correctly marked implementation as provisional pending evidence verification. However, it mischaracterized one seat's quota-recovery position in its agreement analysis. Treat the synthesis as useful but not fully reliable; source-grounded attribution checks remain necessary.

### Verification after Judge-selection change

- `npm run build` passed.
- Full source test suite via `npx tsx --test` over all `src/**/*.test.ts`: 696 passed, zero failed.
- Focused `src/core/runLifecycle.test.ts`: 10 passed, zero failed.
- The regression test verifies that an explicit `judgeAgentId: "grok"` is recorded as the synthesis Judge and marked as an explicit selection.

### Explicit synthesis-Judge selection

The classic run request now accepts optional judgeAgentId (gpt, claude, or grok). When supplied, synthesis uses that exact seat and fails clearly if the requested seat is absent; when omitted, the existing claude, then gpt, then grok preference remains for backward compatibility. The synthesis.started event records both the selected seat and whether selection was explicit or used the legacy preference. A lifecycle regression test pins an explicit grok selection. This is a per-run control only; persisted production seat bindings are unchanged.

### Additional bounded failure probes
- A follow-up live run with OpenAI Architect, Groq Qwen 3.8 27B Contrarian, and Cohere Catalyst completed all three proposals and two critiques, but the Groq critique remained in flight beyond the 90-second test bound. The run was canceled before synthesis; no Judge-selection conclusion can be drawn from this attempt. The cancellation was recorded as `groq request aborted`, not as a provider-authentication or schema error.


- Cloudflare GLM 4.7 Flash succeeded in the conversational streaming path but did not complete a classic structured proposal request within 150 seconds. The request was canceled; no critiques or synthesis were run in that probe.
- Cohere Command A Plus completed the classic proposal and critique phases but did not complete synthesis within 150 seconds when selected as the synthesis Judge.
- Groq GPT-OSS 120B completed proposal and critique phases but its synthesis output failed schema validation at `deliberation.agreementState`.
- A retry with Groq Qwen 3.8 27B as synthesis Judge completed the classic pipeline.
- These probes show that provider compatibility is model- and pipeline-specific; a successful streaming or proposal smoke test does not guarantee classic synthesis compatibility.

### Production isolation

The persisted production seat bindings were read before and after the tests and remained unchanged: all four seats still point to their original OpenRouter assignments. All alternative profiles existed only in memory. Production autonomy remained disabled; Forge was not invoked. No API keys or authorization headers were written to the report.

### Acceptance interpretation

The direct provider paths for OpenAI, Groq, Cloudflare, and Cohere are now exercised successfully. The conversational Council loop completed with all four providers and durable RunStore/Blackboard evidence. A separate classic proposal/critique/synthesis run also completed with Groq and Cohere. The previous Judge-provider availability blocker is cleared for controlled testing, but synthesis attribution still needs quality work and no production seat reassignment or autonomy activation is authorized.
