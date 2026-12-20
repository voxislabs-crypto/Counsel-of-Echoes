# CoE Provider Reliability Audit

**Audit date:** 2026-12-04  
**Scope:** Read-only audit of `provider-apis-hardening-followup` at `772089a1651f607dea1b88b66b36d1d3d2fdd4be`.  
**Outcome:** No source files or Git refs were changed. This report is the only requested deliverable.  
**Remediation:** Findings 1–3 are addressed after `d742803` in section 11. Section 12 records the later run-lifecycle milestone. Sections 1–10 record the pre-change audit and are unchanged.

## 1. Executive summary

The provider implementation is present and the worktree is clean. The active branch is synchronized with its remote, and all six commits in the known implementation lineage are ancestors of `HEAD`. Provider configuration, credential encryption, atomic provider-registry persistence, local request protections, provider/model assignment, and run metadata snapshots are implemented.

The focused validation passed: **79 tests passed, 0 failed, 0 skipped**, and `npm run build` succeeded. These checks do not certify real provider availability: tests use mocks/fixtures and no external provider credentials or live provider endpoints were exercised.

**Recommendation: C. Provider layer has architectural or security defects requiring investigation.**

The key architectural finding is that the optional `COE_INCLUDE_VOXIS=true` path adds Voxis as a `CouncilProvider` in mock/live configurations and in mixed non-Ollama bound runs. The Council executes every provider in its proposal and critique stages, so this creates a fourth participant, contrary to the stated invariant that Voxis is not a reasoning seat. Separately, the legacy live-mode path can return only two providers when exactly two live keys are configured. These are configuration-dependent deviations from the three-seat contract.

Before the Dynamic Competence Controller, investigate and resolve the seat-count invariant. Also address or explicitly accept the lack of run cancellation and application-level timeouts in live Council calls, post-response rather than provider-token streaming, and non-atomic seat-binding persistence. These are not test failures; they are implementation gaps or limitations.

## 2. Repository state

| Item | Result |
|---|---|
| Current branch | `provider-apis-hardening-followup` |
| Current commit | `772089a1651f607dea1b88b66b36d1d3d2fdd4be` |
| Working tree | Clean at audit start and after validation; no tracked or untracked changes reported |
| Local/remote sync | Synchronized with `origin/provider-apis-hardening-followup` (`0` ahead, `0` behind) |
| Uncommitted changes | None observed |
| Known lineage | All six commits are ancestors of `HEAD`: `f67ee23`, `cc4f2dc`, `dd1e4fe`, `491529d`, `1b17835`, `772089a` |

The lineage is: provider configuration (`f67ee23`), local credential endpoints (`cc4f2dc`), request validation/secret guard (`dd1e4fe`), credential lifecycle (`491529d`), atomic provider credential persistence (`1b17835`), and endpoint confirmation/secret guard follow-up (`772089a`).

## 3. Architecture inventory

| Feature | Implementation evidence | Status | Coverage and limitations |
|---|---|---|---|
| Provider adapters | `src/providers/liveProvider.ts` (`LiveProvider`) implements OpenAI-compatible OpenAI/xAI calls and Anthropic messages calls. `src/providers/ollamaProvider.ts` (`createOllamaProvider`) implements Ollama proposal, critique, synthesis, and response. `src/providers/mockProvider.ts` implements deterministic mock results. All use the `CouncilProvider` interface in `src/providers/types.ts`. | IMPLEMENTED_NOT_VERIFIED | Normalization and Ollama prompt/output tests exist; no live-adapter contract test makes an actual or fully simulated end-to-end live Council request. No external API call was made in this audit. |
| Provider/model registry | `src/providers/registry.ts` (`ProviderRegistry`, `providerIds`, `discoverProviderModels`) holds OpenAI, Anthropic, xAI, and Ollama endpoint/model/configuration state; model discovery uses bounded results and a 15-second timeout. | VERIFIED | `src/providers/registry.test.ts` exercises discovery and public details. It verifies representative behavior, not provider-vendor compatibility or uptime. The registry does not implement a provider capability matrix. |
| Three reasoning-seat identity | `src/providers/seatBindings.ts` (`councilSeatIds`, `SeatBindingStore`) declares `gpt`, `claude`, and `grok`; competency labels are hard-coded in `seatCompetencies`. | PARTIALLY_IMPLEMENTED | The seat identifiers and binding validation are present, but the configured `includeVoxis` paths can add a fourth Council provider. Competencies are static seat descriptions, not discovered or evaluated provider/model capabilities. |
| Dynamic provider/model assignment | `src/server/app.ts` (`GET/PUT /api/seats`, provider routes) validates configured/enabled providers and selected model IDs. `src/providers/index.ts` (`createBoundProviders`) constructs an adapter for each binding; `src/core/council.ts` (`createRunProviders`) selects this path for normal chamber runs with saved bindings. UI handling is in `public/app.js` and `public/providerSettings.js`. | IMPLEMENTED_NOT_VERIFIED | `registry.test.ts` verifies per-seat Ollama model construction; HTTP/security tests cover seat writes. There is no end-to-end test that assigns all three seats across live/mixed providers and verifies each actual adapter call. |
| Credential encryption and provider isolation | `src/providers/registry.ts` encrypts saved keys using AES-256-GCM with a random 12-byte IV and authentication tag. The key is SHA-256-derived from `COE_CREDENTIAL_ENCRYPTION_KEY`, whose configured value must be at least 32 bytes. `get(providerId, runtime)` returns only that provider's credential; public `list()` omits credentials. | VERIFIED (provider-scoped) | Registry/lifecycle tests check encrypted persistence, wrong-key rejection, and no key in public details. Keys are isolated by provider, not by seat: seats assigned to the same provider use the same provider credential. A minimum length is enforced, but actual key entropy is an operator responsibility. |
| Credential persistence | `ProviderRegistry.persist()` writes/syncs a mode-`0600` same-directory temp file and renames it into place; registry mutations are serialized. Initialization validates saved ciphertext and does not rewrite on decryption failure. | VERIFIED | `atomicPersistence.test.ts` covers successful reload, write/rename failures, temp cleanup, and overlapping mutations. Directory-entry durability/full crash consistency is explicitly not claimed in README. Seat-binding persistence is separate and does not use this atomic mechanism. |
| Seat-binding persistence | `src/providers/seatBindings.ts` (`SeatBindingStore.save`) writes mode-`0600` JSON, separately from credentials. | PARTIALLY_IMPLEMENTED | Persistence/reload is tested, but not write failure. `save()` updates in-memory bindings before `writeFile` succeeds, so a failed save can leave the running process using bindings that the API reported as unsaved. File replacement is not atomic. |
| Per-run configuration snapshot | `src/core/council.ts` (`configurationSnapshot`, `startRun`, `runAndWait`) records seat ID, provider name, and model name in the run record and `run.started` event. | IMPLEMENTED_NOT_VERIFIED | A mock snapshot is asserted in `src/core/secondCritique.test.ts`. Snapshot excludes endpoint, provider mode/config version, and credentials; therefore it is credential-free but not sufficient to reproduce the exact endpoint/configuration later. Provider objects are created before execution and hold their selected endpoint/key/model for that run. |
| Runtime configuration loading | `src/providers/index.ts` (`readRuntimeConfig`, `readProviderMode`) loads provider mode, environment keys, default models, Ollama URL, Voxis settings, and port. `src/index.ts` initializes runtime configuration and the provider/seat stores at process startup. | IMPLEMENTED_NOT_VERIFIED | Code path and build were inspected. No dedicated environment-matrix test was run for all values/fallbacks. `.env.example` contains placeholders only. |
| Mock, Ollama, and live modes | `createProviders()` in `src/providers/index.ts` routes to mock/live/Ollama. Ollama assigns the three fixed seat IDs; live mode selects configured environment-backed providers; normal saved assignments use `createBoundProviders()`. | PARTIALLY_IMPLEMENTED | Mode/helper tests cover mock and Ollama behavior, not the full dynamic live matrix. In legacy live mode, exactly two configured live keys satisfy the `>= 2` condition and return only those two live providers. When fewer than two are configured, it falls back to mock. |
| Streaming | `src/server/websocket.ts` publishes run events. `CouncilService.streamText()` emits `proposal.delta` chunks, but it is called after `provider.propose()` has returned the complete proposal. Live requests do not set a streaming option; Ollama requests set `stream: false`. | PARTIALLY_IMPLEMENTED | Event transport exists, but this is delayed text chunking, not token streaming from a provider. No test establishes provider-token streaming or interruption behavior. |
| Cancellation/interruption | No cancellation endpoint or run-level abort controller is present in `src/server/app.ts`, `src/core/council.ts`, or the `CouncilProvider` contract in `src/providers/types.ts`. WebSocket disconnect only removes a subscriber. | MISSING | No provider cancellation tests. Disconnecting a client does not cancel the underlying provider request or Council work. |
| Timeouts | `discoverProviderModels()` uses a 15-second `AbortSignal.timeout`; conversation live completion has a 120-second timeout in `src/providers/conversationComplete.ts`; `requestOllamaChat()` uses a 600-second HTTP timeout. | PARTIALLY_IMPLEMENTED | `LiveProvider` Council calls use `fetch()` without an explicit timeout or abort signal. Ollama's long timeout is not caller-cancellable. Tests exercise timeout/error classification for the Ollama helper, not provider-level cancellation. |
| Loopback-only binding | `src/index.ts` calls `server.listen(config.port, "127.0.0.1")`. `src/server/app.ts`, `src/server/security.ts`, and `src/server/websocket.ts` validate local Host/Origin and mutation CSRF headers. README states the app has no authentication and must not be exposed through an unsafe proxy. | VERIFIED for configured local deployment | HTTP and WebSocket tests check local origins, invalid hosts, duplicate headers, and CSRF. This is not a substitute for authentication if deployment is changed or proxied onto a network. |

### Architectural boundary checks

- **CoE reasoning:** Council orchestration and typed provider work are implemented in `src/core/council.ts` and `src/providers/*`.
- **Voxis:** It is used as context/personality integration in `src/providers/voxisContext.ts`; however, `COE_INCLUDE_VOXIS=true` also causes `createProviders()` or `createBoundProviders()` to append `MockProvider("voxis")` in applicable non-Ollama cases. `CouncilService` maps all providers into proposal/critique work, so Voxis then participates as a fourth provider. This violates the stated boundary.
- **Forge:** `src/conversation/service.ts` requires an explicit engineering route/request, an armed Forge bridge and authorized repository; implementation tasks additionally require implementation arming. Chamber outcome incorporation does not call the Forge execution path. Existing conversation tests verify that ordinary discussion/refactor wording does not start Forge and that the verdict interpretation says nothing was executed.

## 4. Feature verification matrix

| Requirement | Classification | Evidence / qualification |
|---|---|---|
| Provider adapter implementations exist | IMPLEMENTED_NOT_VERIFIED | Live, Ollama, and mock adapters exist and satisfy the typed contract; live provider behavior was not exercised end to end. |
| Provider/model catalog and settings APIs | VERIFIED | Registry and HTTP tests cover model discovery, settings, and sanitized responses. |
| Three fixed seat IDs and binding validation | PARTIALLY_IMPLEMENTED | The three seat IDs are defined, but configurations can execute two or four provider participants. |
| Dynamic assignment for all three seats | IMPLEMENTED_NOT_VERIFIED | API/UI/runtime construction is implemented; comprehensive mixed-provider live run coverage is absent. |
| Encrypted saved provider credentials | VERIFIED | AES-256-GCM and lifecycle/failure tests; depends on a strong external encryption secret. |
| Atomic provider credential store | VERIFIED | Atomic persistence tests pass; no equivalent guarantee for seat-binding store. |
| Stable run configuration metadata | PARTIALLY_IMPLEMENTED | Seat/provider/model snapshot is captured; endpoint and exact runtime config identity are omitted. |
| Mock mode | VERIFIED | Default/fallback implementation and tests exist. Voxis inclusion can violate the seat count. |
| Ollama mode | IMPLEMENTED_NOT_VERIFIED | Adapter, long request timeout, model selection, normalization tests exist; no actual Ollama server was exercised. |
| Live mode | IMPLEMENTED_NOT_VERIFIED | Adapters and route construction exist; no external or complete simulated lifecycle test. Live Council requests lack explicit timeout/cancellation. |
| Provider-token streaming | MISSING | The UI receives WebSocket deltas only after complete proposal generation. |
| Run/provider cancellation | MISSING | No propagated abort signal or run cancellation endpoint. |
| Loopback-only local protection | VERIFIED | Bind and request checks are present and focused HTTP/WebSocket security tests pass. No authentication is provided by design. |
| Three-seat/Voxis boundary | PARTIALLY_IMPLEMENTED | Default behavior keeps Voxis out, but enabling `COE_INCLUDE_VOXIS` adds it to provider execution in non-Ollama paths. |
| Chamber verdict cannot authorize Forge | VERIFIED | Outcome incorporation is separate from engineering routing; Forge path has explicit request/arming/authorization gates and related tests. |

## 5. Test results

**Command executed:**

```text
node --import tsx --test src/providers/*.test.ts src/server/*.test.ts src/core/secondCritique.test.ts src/core/proposalStage.test.ts public/providerSettings.test.mjs public/seatState.test.mjs
```

| Result | Count |
|---|---:|
| Tests discovered/executed | 79 |
| Passed | 79 |
| Failed | 0 |
| Skipped | 0 |
| Cancelled | 0 |

The command covered all `src/providers/*.test.ts`, all `src/server/*.test.ts`, `src/core/secondCritique.test.ts`, `src/core/proposalStage.test.ts`, and the two selected public provider/seat UI tests. Relevant covered behaviors include encrypted storage, credential lifecycle, registry atomicity, model discovery, Ollama timeout/error handling, seat task failure reporting, provider settings, local HTTP/WebSocket protections, and provider-test endpoint/secret handling.

**Build:** `npm run build` completed successfully (`tsc -p tsconfig.json`).

**Environmental failures:** None. No external provider API or Ollama service was contacted, so real provider credentials, vendor availability, response compatibility, network latency, and provider-side timeout behavior remain unverified. Passing tests should not be read as certification of those behaviors.

### Uncovered requirements

- No full three-seat live or mixed-provider run test proves each binding reaches its intended adapter and that returned results normalize into Council stages.
- No live Council adapter timeout/cancellation test; live adapter calls have no explicit abort signal.
- No test for provider-token streaming; the existing delta path operates after the response completes.
- No test for `COE_INCLUDE_VOXIS=true` seat counts, or the two-live-provider legacy configuration.
- No test for run snapshot immutability/reproducibility after provider endpoint/model settings change.
- No failure-injection test for `SeatBindingStore.save()` consistency/atomicity.
- No real-provider test of authentication headers, vendor schema variations, rate limits, or transient server failures.

## 6. Security assessment

### Verified protections

- **Saved credentials at rest:** Provider keys are encrypted with AES-256-GCM; registry writes use restrictive temporary-file permissions and atomic replacement. Missing/wrong encryption material prevents decryption and does not rewrite the saved registry.
- **Credential responses:** Provider list/details contain credential presence/source metadata, not key values. HTTP tests verify that saved credentials are not returned on provider test failures or in provider settings.
- **Endpoint testing:** `/api/providers/:providerId/test` rejects caller-supplied endpoint or key fields and uses saved settings only. Tests verify a hostile caller-supplied endpoint receives no request and saved credentials are not returned in the response.
- **Endpoint changes:** Reusing a saved or environment-backed credential with a changed endpoint requires explicit confirmation. API-key replacement/removal behavior is covered by lifecycle tests.
- **Local request boundary:** The server binds to IPv4 loopback; HTTP checks exact local Host/Origin and CSRF for state changes, while WebSocket upgrades require local Host/Origin. Duplicate/unexpected security headers are rejected. No CORS allowance is configured.
- **Error responses:** Provider connection failures return generic messages/statuses rather than response bodies or authorization headers. Live adapter HTTP errors include provider/status only, not the provider response body.
- **Forge separation:** A chamber verdict is not wired to invoke Forge. Explicit routing, armed bridge/repository, and implementation authorization gates exist separately.

### Limitations and assumptions

- The application has **no authentication** and assumes a single trusted local user. Local Host/Origin/CSRF checks do not make a network reverse proxy or other exposure safe; README correctly warns against it.
- Custom provider endpoints accept arbitrary HTTP(S) URLs. The endpoint test route prevents request-time endpoint substitution, but it intentionally calls the saved endpoint with that provider's credential. There is no outbound host/private-network allowlist. This is safe only within the documented trusted local configuration model; do not expose this capability to untrusted users.
- Credentials are isolated by provider ID, not by seat. If multiple seats use the same provider ID, the same provider credential is supplied to those adapter instances. The API does not expose saved key values, but the architecture does not provide per-seat credential separation.
- Encryption key length is checked, but entropy/quality is not measurable from the implementation. Operators must use a randomly generated secret kept outside the repository.
- Run snapshots do not include endpoint identity or config version. They omit secrets, as desired, but cannot independently establish exactly which configured endpoint a historical run used.
- No centralized runtime log scrubber was found. Inspected provider error paths avoid including authorization headers/response bodies, and endpoint-test errors are generic; broader redaction for arbitrary upstream exceptions has not been independently proven.

## 7. Provider lifecycle assessment

| Lifecycle step | Assessment |
|---|---|
| Seat receives assignment | Dynamic path checks exactly three unique seat bindings in `createBoundProviders`; the HTTP API also checks configured/enabled provider and discovered model. Legacy provider mode does not guarantee three participants. |
| Correct adapter/model selected | Binding factory selects Ollama or the matching live adapter and copies the selected endpoint/model/key into the provider object. Focused test coverage proves per-seat Ollama model assignment only. |
| Provider invocation | `CouncilService` calls `propose`, `critique`, and `synthesize` through `CouncilProvider`. Live adapters use provider-specific request formats; Ollama uses `/api/chat` with `stream: false` and structured output. |
| Provider failures | Proposal/critique stages use settled task handling and record individual seat failures; the stage/run then fails if any task failed. This preserves completed seat outputs but does not continue to a verdict with partial seats. Synthesis failure has a heuristic fallback. |
| Timeouts | Model discovery has a 15s timeout; live conversation completion has 120s; Ollama chat has a 600s timeout and retries one transient failure. Live Council calls have no explicit application timeout, and Ollama/live calls have no caller-driven cancellation. |
| Cancellation/interruption | Not implemented for Council runs. Dropping a browser/WebSocket subscription does not stop provider work. |
| Run configuration preservation | Each run constructs providers before execution and records a credential-free seat/provider/model snapshot. That preserves the selected adapter/model in memory, but endpoint/config-version provenance is not captured in the snapshot. |
| Normalization | Adapter results are parsed/recovered into shared proposal/critique/synthesis schemas; Ollama-specific and output-recovery tests cover normalization paths. Live end-to-end vendor response compatibility remains unverified. |

### Inconsistent behavior

- Live and Ollama Council provider calls have different timeout semantics: explicit 600 seconds for Ollama, no explicit application timeout for `LiveProvider`.
- Ollama retries one transient failure; live Council calls have no retry wrapper.
- Live conversation completion is separately timeout-bounded, but it uses the environment-selected first available live provider and is not the dynamic seat-binding path.
- Provider errors abort the relevant Council stage after settled tasks report outcomes; this is explicit failure handling, not partial successful chamber completion.
- The legacy live mode can omit a seat when only two live credentials are configured. `COE_INCLUDE_VOXIS=true` can then add a mock Voxis participant, which is not an acceptable substitute for a reasoning seat under the stated architecture.

## 8. Outstanding defects

1. **Seat-count invariant violation (architectural):** `createProviders()` adds Voxis when `includeVoxis` is true in non-Ollama modes; `createBoundProviders()` also appends Voxis for non-Ollama provider mixes. `CouncilService` treats every returned provider as a proposal/critique participant. This contradicts “Voxis is not a fourth seat.”
2. **Legacy live mode can run only two reasoning providers:** With exactly two configured live keys, `createProviders()` returns those two providers because it accepts `liveProviders.length >= 2`. It does not preserve the three-seat invariant by providing a fallback for the missing seat.
3. **Live Council calls lack explicit timeout/cancellation:** `LiveProvider` uses `fetch()` without an application-defined timeout or `AbortSignal`; a stalled call can delay a stage. No run cancellation is exposed or propagated.
4. **Streaming is simulated after completion:** Provider calls are non-streaming; `proposal.delta` events are generated only after the full proposal exists.
5. **Seat-binding save is not failure-safe:** In-memory state changes before disk write; write failure can leave runtime bindings ahead of persisted settings. Writes are not atomic.
6. **Snapshot provenance is partial:** Run snapshot omits endpoint and configuration version, making exact historical endpoint/config verification incomplete.
7. **Provider lifecycle certification is incomplete:** No full dynamic live/mixed provider-to-Council test and no real endpoint compatibility test exist in the focused coverage.

## 9. Unverified assumptions

- No real OpenAI, Anthropic, xAI, or Ollama endpoint was available or contacted. Vendor authentication, rate limiting, model availability, response schema drift, DNS/TLS behavior, and latency are not certified.
- The configured encryption secret is generated with sufficient randomness and kept private outside the repository.
- The application remains a trusted single-user local service and is not exposed through a proxy/tunnel that weakens its loopback assumptions.
- Operators intentionally accept shared credentials when multiple seats are assigned to one provider.
- Provider endpoint allowlisting is not required for the local trusted-user model; if endpoints become remotely user-configurable, this assumption no longer holds.
- The Windows path named in task context was not the current workspace path; the audit ran against the mounted repository in the provided Linux workspace. The report's repository state and commands refer to that mounted checkout.

## 10. Recommended remediation sequence

1. **Resolve the seat contract first:** Ensure all supported modes and configuration flags always execute exactly the three reasoning seats. Keep Voxis strictly in the orchestration/personality/context layer and add regression tests for `COE_INCLUDE_VOXIS=true`, two live credentials, and all three saved bindings.
2. **Define reliability semantics:** Set explicit live Council request timeout budgets and decide whether failures fail the whole run or permit a clearly marked partial chamber result. Add tests for timeout, retry, and failure outcomes across live and Ollama adapters.
3. **Add run cancellation propagation:** Define a run cancellation API/state transition and carry an `AbortSignal` through Council stages into live fetch and Ollama HTTP requests. Verify client disconnect behavior separately from explicit cancellation.
4. **Clarify streaming contract:** Either implement upstream provider streaming through adapters and test incremental output/cancellation, or document the existing UI deltas as post-response presentation chunks rather than provider streaming.
5. **Make seat-binding persistence failure-safe:** Persist before publishing new in-memory bindings, using serialized atomic replacement or an equivalent pattern; add write/rename failure tests.
6. **Improve auditability without secrets:** Include a non-secret endpoint/config identifier or configuration version in snapshots; keep all credential values excluded. Test that changing settings mid-run does not alter the selected provider configuration for that run.
7. **Complete dynamic lifecycle coverage:** Add local fake-server tests for each live adapter and mixed assignments through run creation, proposal/critique/synthesis normalization, failure handling, and configuration snapshot generation. Do not require production credentials in CI.
8. **Reassess endpoint exposure before multi-user use:** If endpoints or credentials can be controlled by untrusted users or the service is exposed beyond localhost, add authentication and an outbound network policy before enabling provider tests.

## Final recommendation

**C. Provider layer has architectural or security defects requiring investigation.**

Evidence: all six implementation commits are present, branch/worktree state is clean and synchronized, the focused suite passes 79/79, and the build succeeds. Nevertheless, the `COE_INCLUDE_VOXIS` code path can make Voxis a fourth Council participant, while legacy live mode can run only two providers. Those violate the stated seat boundary. Missing Council cancellation and explicit live request timeouts further prevent reliability certification. Do not proceed to the Dynamic Competence Controller until the seat invariant is resolved and the remaining reliability gaps are explicitly accepted or remediated.

## 11. Remediation of findings 1–3

**Date:** 2026-12-04  
**Baseline:** `d742803` (`docs: add provider reliability audit`), which records the read-only audit of `772089a`.  
**Scope:** Three-seat integrity, one execution contract for mock / legacy live / Ollama / saved bindings, and an explicit run lifecycle. The Dynamic Competence Controller and Vision integration were not started. Defects 4–8 in section 8 were not remediated.

### Decisions

- Every council constructor returns the reasoning seats `gpt`, `claude`, and `grok`. `createProviders()` returns them in that order. `createBoundProviders()` keeps the saved binding order, because critique rotation is index-based. `assertCouncilSeats()` rejects any other length or a `voxis` provider.
- `includeVoxis` / `COE_INCLUDE_VOXIS` remains on the runtime config for compatibility and is still returned by `GET /api/config`. It does not add a provider. `getEnabledAgentIds()` also returns only the three reasoning seats. The Voxis profile remains available to the sidecar and is not rendered as a reasoning card.
- A legacy live seat with a key is a `LiveProvider`. A missing key is a `MockProvider` for that same seat. Zero keys produce three mocks. One key now produces one live provider and two mocks. That is a behavior change: the old `>= 2` rule kept a one-key configuration entirely on mocks, so a single configured key can now spend a live call. Two keys produce two live providers plus a mock of the missing reasoning seat, instead of a two-seat live council. Three keys produce three live providers.
- `COE_BASELINE_AGENT=voxis` can still name the eval baseline. That value is not a council seat.
- Live council calls use a 120-second timeout, the same budget as conversation completion. The timer is cleared when the call settles. A caller abort is reported as aborted. A timeout is reported as timed out. Ollama chat stays at 600 seconds, `stream: false`, with one retry on a transient fetch or timeout. A caller `AbortError` is not retried and is not rewritten as the 600-second timeout.
- Cancellation is explicit: `POST /api/runs/:runId/cancel`, behind the existing local Origin and `X-COE-CSRF: 1` checks. Each run has its own `AbortController`, registered before `execute` is launched and removed in `finally` only when it is still that run's controller. The run status stays `failed` with the message `Run cancelled.` A second cancel, an unknown id, or a finished run returns 409.
- Sibling seat failure still uses settled tasks. It does not abort the other seats. Sequential Ollama checks the run signal before starting the next seat. A judge abort or provider timeout fails the run and does not emit `synthesis.fallback`. Invalid judge output still uses `buildHeuristicJudgeSynthesis`. WebSocket disconnect only drops the subscriber.
- `CouncilProvider.respond(prompt, signal?)` keeps the one-argument Forge call working. A chamber verdict does not start Forge.

### Validation

Command: `node --import tsx --test` on the 39 `src/**/*.test.ts` and `public/**/*.test.mjs` files.  
Result: **200 passed, 0 failed, 0 skipped.**

Command: `npm run build` (`tsc -p tsconfig.json`).  
Result: **exit 0.**

No OpenAI, Anthropic, xAI, or Ollama endpoint was called. The new coverage uses injected providers, a fake `fetch`, and a local HTTP stub.

### Remaining limitations

Section 12 records the later lifecycle milestone. It closes the seat-binding, snapshot endpoint, browser disconnect, research signal, Voxis context signal, and fake-server items in this list. The list itself stays as the record of `173eec5`.

- One configured legacy live key can now make a live call. The previous path would have stayed on mocks.
- Ollama chat is still a 600-second `stream: false` request with one transient retry. Live council calls time out at 120 seconds and are not retried.
- `proposal.delta` is still post-response chunking. Provider-token streaming was not added.
- Seat-binding `save()` still updates memory before the file write and is not atomic.
- The run snapshot still records seat, provider, and model, and still omits the endpoint and a config version.
- Disconnecting the browser does not cancel a run.
- In-flight research HTTP is not attached to the run signal. The next stage checks the signal after `gatherForRun` returns.
- The Voxis context fetch keeps its own short timeout and is not attached to the run signal.
- A non-abort synthesis failure still completes through the heuristic judge.
- Full vendor fake-server certification, multi-user auth, the Dynamic Competence Controller, and Vision integration were not part of this change.
- Forge is not started by a verdict.

## 12. Run lifecycle completion

**Date:** 2026-12-04  
**Branch:** `provider-run-lifecycle`, based on `173eec5`.  
**Scope:** Propagate run cancellation into research HTTP and Voxis context retrieval, abort a chamber run only after the last browser subscriber's grace expires, make seat-binding saves atomic, record the non-secret endpoint on the run snapshot, and certify council calls with local fake servers. The heuristic judge, Ollama timeout, vote math, Dynamic Competence Controller, and Vision integration were not changed.

### Decisions

- A run abort now reaches Wikipedia, Reddit, and Semantic Scholar fetches. `safeFetch` reports a caller abort as `Run cancelled.` and a research timeout as `Fetch timed out`. Cancellation is rethrown. An ordinary adapter failure or timeout still returns an empty bundle and does not by itself fail the run. Mock research still uses fixtures.
- Voxis context retrieval uses the same run signal. A caller abort fails the run as `Run cancelled.` and does not start proposals. A down sidecar or the sidecar's own timeout still returns empty context and the run continues. `writeRound` stays on its own short timeout and is not part of this cancellation path.
- Closing a chamber socket drops that subscriber only. If it was the last subscriber of a pending or running run, a 20-second grace starts. Resubscribing to the same run clears the grace. When the grace expires and the run is still pending or running, that run is aborted through its own controller. Eval runs, conversation runs, and any run that never had a browser subscriber are left alone. Switching a socket from one run to another unsubscribes the previous run.
- Seat-binding `save()` parses first, writes a mode `0600` temporary file, syncs, renames, and only then publishes the new assignments in memory. A failed write or replacement leaves the previous assignments in memory and on disk. Overlapping saves are serialized. The provider registry store is unchanged.
- `configurationSnapshot` copies each seat's provider endpoint at run start. The value is not an API key. A later settings change does not rewrite that run's snapshot.

### Validation

Command: `node --import tsx --test` on the `src/**/*.test.ts` and `public/**/*.test.mjs` files.  
Result: **225 passed, 0 failed, 0 skipped.**

Command: `npm run build` (`tsc -p tsconfig.json`).  
Result: **exit 0.**

OpenAI-compatible, Anthropic, and Ollama propose calls were exercised against local fake servers on `127.0.0.1`, including HTTP failure and abort. No paid vendor call and no real Ollama process was used.

### Remaining limitations

- One configured legacy live key can still make a live call.
- Ollama chat is still a 600-second `stream: false` request with one transient retry. Live council calls time out at 120 seconds and are not retried.
- `proposal.delta` is still post-response chunking.
- The snapshot has no config version.
- Voxis `writeRound` is still outside the run abort signal.
- A non-abort synthesis failure still completes through the heuristic judge. `synthesis.fallback` remains the measurement point.
- Multi-user auth, the Dynamic Competence Controller, and Vision integration were not started.
- Forge is not started by a verdict.

## Historical status clarification — 2026-12-19

Sections 1–10 record the original 2026-12-04 audit baseline and its recommendation; they are historical findings, not a current-state verdict. Sections 11–12 record the subsequent remediation and run-lifecycle work at that time. The repository has since advanced further. Use the current source tree, the W3/W4 design documents, and `docs/intelligence-orchestration/COE_COLLABORATION_AND_SCOPE_ROADMAP.md` for current architecture status. The original recommendation to block the Dynamic Competence Controller must not be treated as an unreviewed current gate.
