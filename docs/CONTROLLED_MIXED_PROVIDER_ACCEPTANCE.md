# Controlled Mixed-Provider Council Acceptance

**Status:** Staged; live execution not yet started.
**Scope:** Bounded acceptance of the three voting seats using distinct direct providers, plus the mandatory non-voting Judge.
**Safety:** No production autonomy, no Forge execution, no changes to saved seat bindings, and no credential output.

## Why this run is needed

The current saved assignments put Architect, Contrarian, Catalyst, and Judge behind OpenRouter. That gives model diversity but does not prove direct cross-provider behavior. This acceptance profile deliberately uses three distinct provider adapters for the voting seats.

## Staged test profile

| Logical seat | CoE binding | Model | Reason |
|---|---|---|---|
| Architect | OpenAI | `gpt-5.4-mini` | Direct OpenAI adapter |
| Contrarian | Anthropic | `claude-sonnet-5-5` | Direct Anthropic Messages adapter |
| Catalyst | Groq | `openai/gpt-oss-120b` | Direct Groq OpenAI-compatible adapter |
| Judge | OpenRouter | `recursive/flint-v1.1:free` | Retains the previously exercised Judge model for supervisory-path validation |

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

## Current known risk

The previous Judge diagnostic using `recursive/flint-v1.1:free` took approximately 98 seconds. A later full Council run failed during mandatory Judge supervisory observation. The staged profile retains that Judge model so the acceptance test can determine whether the current Judge path is reliable; if it stalls again, record the failure and do not mask it with a fallback.

## Execution boundary

A successful smoke test proves only request/response compatibility. A successful full run proves only that the tested configuration completed the tested scenario. Neither result enables production autonomy or authorizes Forge changes.
