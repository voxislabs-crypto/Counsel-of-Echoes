# Controlled Mixed-Provider Smoke Results

**Date:** 2027-01-01
**Scope:** Gate 1 only — one bounded independent request per staged seat.
**Execution:** Live requests were made sequentially. No full Council run was started.

## Preflight

- Build: passed.
- No-call provider preflight: passed.
- Live mode: confirmed.
- Staged profile: OpenAI / Anthropic / Groq / OpenRouter.
- Saved production seat bindings: unchanged.
- Production autonomy: unchanged and disabled.

## Results

| Seat | Provider / model | Result | Latency |
|---|---|---:|---:|
| Architect | OpenAI / `gpt-5.4-mini` | Success | 3,089 ms |
| Contrarian | Anthropic / `claude-sonnet-5-5` | HTTP 400 | 11,805 ms |
| Catalyst | Groq / `openai/gpt-oss-120b` | Success | 685 ms |
| Judge | OpenRouter / `recursive/flint-v1.1:free` | HTTP 429 | 948 ms |

## Findings

1. **OpenAI:** The direct adapter completed the request and returned parseable JSON content.
2. **Anthropic:** The endpoint returned HTTP 400. The current adapter reports only the status and discards the provider error body, so the cause is not established. Do not infer that this is a quota or credit failure. Improve bounded error-body capture before diagnosing or retrying.
3. **Groq:** The direct adapter completed the request and returned content. Its response was concise and contract-shaped, though the observation was less substantive than the OpenAI response.
4. **OpenRouter Judge:** The endpoint returned HTTP 429 with the explicit reason `free-models-per-day`. The response indicated the free-model daily allowance was exhausted and suggested adding credits. This confirms the anticipated free-tier constraint; no paid credits were added.

## Acceptance interpretation

- Two of four independent requests succeeded.
- One provider rejected the request with an unresolved HTTP 400.
- The Judge provider was unavailable because of its free-model daily limit.
- These results establish basic direct request compatibility for OpenAI and Groq only. They do not establish end-to-end Council reliability or Judge orchestration quality.
- The smoke runner used a temporary in-memory provider profile. It did not write or alter `data/settings/seat-bindings.json`.
- No fallback provider was substituted.
- No Forge execution or production autonomy was enabled.

## Next gate

Do not start the full Council run yet. First improve Anthropic's bounded error diagnostics and decide whether to wait for the OpenRouter free-model daily allowance to reset. A full Council run should remain a separate, explicitly approved test because it can consume additional provider quota and depends on the Judge path.
