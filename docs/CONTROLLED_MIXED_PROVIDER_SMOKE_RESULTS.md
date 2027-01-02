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
- The classic proposal/critique/synthesis pipeline completed with OpenAI, Cohere, and Groq GPT-OSS 120B. Groq was explicitly selected as the synthesis Judge. All three proposals, all three critiques, and synthesis completed with no failed events in 22,161 ms.
- Groq GPT-OSS 120B direct seat checks completed a proposal in 1,745 ms and a critique in 1,099 ms. This is the preferred Groq model for the controlled profile.
- Verification after the synthesis-contract change: TypeScript build passed; the complete source suite passed 696/696; the focused provider fake-server suite passed 29/29.
- Groq Qwen 3.8 27B exceeded the 90-second bounded critique test and was canceled. This was model-specific latency, not a Groq endpoint or credential failure.
- The first full run with Groq GPT-OSS as synthesis Judge exposed enum drift: the model returned shorthand accept / reject where the contract requires accepted / rejected. The synthesis prompt now states the exact enum literals, and host normalization maps only those two known aliases while recording the normalization. A repeated full run with Groq as explicit Judge passed.
- Cloudflare GLM 4.7 Flash completed proposals but stalled during one classic critique; that run was canceled at the 120-second test bound before synthesis. This is a separate Cloudflare latency issue and does not invalidate the Groq result.
- Synthesis remains advisory: the successful run carried a host-derived provisional-evidence caveat and low confidence where source evidence was unchecked. Keep source-grounded attribution validation before relying on synthesis for implementation decisions.
- NVIDIA saved credentials returned HTTP 401 and are marked failed; xAI model discovery returned HTTP 403; Ollama LAN endpoint timed out on /api/tags.
- Anthropic remains blocked by insufficient API credits; OpenRouter free-model daily allowance remains exhausted.

The Groq seat is now qualified for the controlled mixed-provider profile using openai/gpt-oss-120b, including explicit synthesis-Judge operation. The production bindings remain unchanged. Do not enable autonomy or alter saved production assignments without separate approval.

## Anthropic diagnostic follow-up

A follow-up single-request diagnostic was run after improving Anthropic error reporting. It returned HTTP 400 with provider error type `invalid_request_error` and message: `Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.` Request ID: `req_011CicXeERLJ1e1AKFCawCmS`.

This establishes that the original Anthropic failure was an account credit-balance restriction, not evidence that the configured model ID was invalid. No credits were purchased and no billing settings were changed.

The Anthropic adapter now includes bounded provider error type/message and request ID in failures, without exposing credentials. Regression coverage was added to `liveTimeout.test.ts`; build passed and all six focused tests passed.

**Updated interpretation:** The original Anthropic and OpenRouter blockers remain unresolved, but they no longer block controlled Council operation. Cloudflare and Cohere provide working alternatives. The bounded four-provider Council loop completed successfully with Cohere as Judge. The production OpenRouter bindings were preserved; any production reassignment requires separate approval.
