# Controlled Mixed-Provider Smoke Results

**Date:** 2027-01-01
**Scope:** Gate 1 independent provider smoke tests and Gate 2 bounded four-provider Council loop.
**Execution:** Live requests were made sequentially for the newly activated providers, followed by one bounded in-memory Council profile.

## Preflight

- Build: passed.
- No-call provider preflight: passed.
- Live mode: confirmed.
- Original staged profile: OpenAI / Anthropic / Groq / OpenRouter.
- Accepted replacement profile: OpenAI / Cloudflare Workers AI / Groq / Cohere.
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
2. **Anthropic:** The follow-up diagnostic established HTTP 400 `invalid_request_error` caused by insufficient account credit balance. The adapter now preserves bounded provider error details and request IDs without exposing credentials. No credits were purchased.
3. **Groq:** The direct adapter completed the request and returned content. Its response was concise and contract-shaped, though the observation was less substantive than the OpenAI response.
4. **OpenRouter Judge:** The endpoint returned HTTP 429 with the explicit reason `free-models-per-day`. The response indicated the free-model daily allowance was exhausted and suggested adding credits. This confirms the anticipated free-tier constraint; no paid credits were added.

## Acceptance interpretation

- The original profile had two successful requests, one Anthropic credit-balance failure, and one OpenRouter free-model daily quota failure.
- Cloudflare and Cohere were then tested using existing saved credentials and both completed live proposal requests.
- Cohere also completed the exact Council Judge `completePrompt` path; Cloudflare completed the exact Council streaming-seat path.
- A fresh NVIDIA NIM request returned HTTP 401, and its registry connection status was marked failed.
- The replacement profile completed one bounded end-to-end Council loop with OpenAI, Cloudflare, Groq, and Cohere. All three voting seats completed, the Judge recorded a `conclude` decision, and RunStore/Blackboard evidence was persisted.
- The replacement profile existed only in memory. The persisted `data/settings/seat-bindings.json` remained unchanged.
- No fallback provider was substituted, no Forge execution occurred, and production autonomy remained disabled.

## Remaining work

- The four-provider conversational Council loop completed with OpenAI, Cloudflare, Groq, and Cohere; production OpenRouter bindings were preserved.
- The classic proposal/critique/synthesis pipeline completed with three seats using Groq and Cohere. The synthesis Judge was Groq Qwen 3.8 27B.
- The classic synthesis returned low confidence and misattributed one seat's quota-recovery position. Keep synthesis advisory and add source-grounded attribution validation before relying on it for implementation decisions.
- Cloudflare GLM 4.7 Flash was successful for streaming but stalled in the classic structured-proposal path. Cohere Command A Plus also stalled when used as the classic synthesis Judge. Groq GPT-OSS synthesis failed the enum contract; Groq Qwen 3.8 completed it.
- NVIDIA's saved credential returned HTTP 401 and is marked failed.
- xAI model discovery returned HTTP 403 despite a saved credential; its status is failed.
- Ollama's LAN endpoint timed out on `/api/tags`; its status is failed until the host is reachable again.
- Anthropic remains blocked by insufficient API credits; OpenRouter's free-model daily allowance remains exhausted.

The next engineering gate is synthesis quality and model qualification, not adding more provider IDs. Do not change production seat bindings or enable autonomy without separate approval.


## Anthropic diagnostic follow-up

A follow-up single-request diagnostic was run after improving Anthropic error reporting. It returned HTTP 400 with provider error type `invalid_request_error` and message: `Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.` Request ID: `req_011CicXeERLJ1e1AKFCawCmS`.

This establishes that the original Anthropic failure was an account credit-balance restriction, not evidence that the configured model ID was invalid. No credits were purchased and no billing settings were changed.

The Anthropic adapter now includes bounded provider error type/message and request ID in failures, without exposing credentials. Regression coverage was added to `liveTimeout.test.ts`; build passed and all six focused tests passed.

**Updated interpretation:** The original Anthropic and OpenRouter blockers remain unresolved, but they no longer block controlled Council operation. Cloudflare and Cohere provide working alternatives. The bounded four-provider Council loop completed successfully with Cohere as Judge. The production OpenRouter bindings were preserved; any production reassignment requires separate approval.
