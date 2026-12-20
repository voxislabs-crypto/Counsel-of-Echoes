# VIP Adoption Map — Council of Echoes

**Status:** Architecture alignment record; no runtime integration enabled
**Protocol specification:** `X:\Voxis\docs\interoperability\VIP_PROTOCOL_SPEC_v0.1.md`
**CoE repository branch inspected:** `provider-apis-hardening-followup`

## 1. Existing CoE architecture to preserve

The current code confirms exactly three deliberative seat bindings:
- `gpt` — Strategist
- `claude` — Analyst
- `grok` — Ara / Chaos Gremlin

The canonical list is `councilSeatIds` in `src/providers/seatBindings.ts`. `src/providers/index.ts` also asserts exactly these three providers and explicitly rejects `voxis` as a council provider.

`src/core/agents.ts` still contains a legacy `voxis` AgentId/profile labelled Humanist. It is not included in `councilSeatIds`, seat binding, or provider fan-out. It must not be mistaken for a fourth deliberative seat.

The fourth architectural position discussed for VIP is the Voxis/human interaction and I/O pipeline. It is outside the three-seat council, has no vote, does not affect quorum, and is not a provider assignment.

## 2. Reuse existing CoE capabilities

- `src/intelligence/advisory.ts` already defines strict advisory input and packet schemas. The packet is explicitly `voting: false` and `authority: advisory_only`.
- `src/intelligence/contextAdapters.ts` already maps Voxis materials into context and explicitly describes them as contextual input, not a seat or authority source.
- `src/providers/index.ts` already routes three Ollama-backed council providers in Ollama mode.
- `src/providers/seatBindings.ts` owns the three-seat model binding contract.
- `src/core/council.ts` owns the existing council lifecycle and deliberation.
- `src/server/websocket.ts` and the run lifecycle events are existing candidates for task event delivery.
- `src/server/app.ts` currently binds the application to loopback and validates local Host/Origin/CSRF conditions. It does not yet implement VIP service-to-service authentication.

VIP must extend these capabilities rather than create a second council, parallel seat registry, or alternate synthesis engine.

## 3. Shadow Review integration shape

The CoE consumer should accept a validated VIP `shadow_review` task, construct non-voting advisory/context material, and route the temporary task through the existing three-seat deliberation path.

The task-specific review lenses are temporary metadata/instructions for that run. They must not be written into:
- `agentProfiles`
- seat system prompts as permanent changes
- `SeatBindingStore`
- provider registry configuration
- saved user/council settings

The existing CoE advisory contract is a strong fit for evidence entering the council as non-voting context. It is not by itself a complete task request/result protocol; VIP must define correlation, idempotency, expiry, cancellation, typed result, and service authentication around it.

## 4. Inference placement

The already configured remote Ollama node is an inference provider, not a fourth seat. The first VIP implementation should not create a separate 1B-agent orchestration pool. Instead, CoE should dispatch bounded subtasks through its existing provider abstractions and model bindings, then compare whether the local small model adds measurable value.

Start with one sequential worker/model assignment. Do not assume multiple 1B models can run concurrently on the remote machine's 8 GB RAM. Benchmark actual latency, memory pressure, output quality, and failure rates before parallelizing.

## 5. Voxis-side integration boundary

The CoE consumer must request only a dedicated read-only VIP evidence operation. Do not call Voxis `POST /api/internal/round` for Shadow Review: that existing route can enqueue persona mood/memory writes.

Do not treat the existing Voxis `x-voxis-internal-key` gate as the complete VIP authentication design. VIP needs a dedicated service identity, operation scope, and credential lifecycle. The existing gate may be adapted behind a VIP adapter after the threat model and contract are accepted.

## 6. Implementation order

1. Review/freeze the VIP v1 envelope and authority contract.
2. Add strict contract schemas and conformance fixtures.
3. Add a CoE VIP client/consumer that can validate and process a synthetic fixture without network access.
4. Add a Voxis read-only provider adapter for a bounded shadow observation packet.
5. Add authenticated internal transport and cross-system tests.
6. Add task lifecycle/cancellation and event delivery.
7. Benchmark one sequential local Ollama worker against the existing evaluation fixtures.

No public endpoint, live routing, Voxis state mutation, permanent seat guideline change, or production activation is part of this adoption record.

## 8. VIP v1 contract implementation — initial slice

The first contract slice is now present:
- `src/vip/contracts.ts`: strict Zod envelope, task, result, scope, and authenticated-principal schemas.
- `src/vip/index.ts`: stable exports.
- `src/vip/contracts.test.ts`: unit and shared conformance-vector tests.
- `src/vip/fixtures/conformance-v1.json` and `src/vip/fixtures/operations-v1.json`: mirrored cross-repository fixture sets.

The Voxis mirror is `backend/vip/contracts.js`, with its own tests and the matching fixture at `backend/vip/fixtures/conformance-v1.json`.

The contract currently enforces the fixed v1 operation list, operation-specific payloads, standard typed error envelopes, version, message IDs, sender/recipient distinction and operation direction, bounded message lifetime and receive-time clock skew, read-only shadow-review scope, idempotency on task submission, exactly the three CoE seat IDs, reference-only evidence delivery with explicit scope binding, bounded budgets, typed findings/contradictions/seat outputs, task snapshots and lifecycle events, and an advisory-only result that cannot vote, mutate Voxis, or invoke Forge. Idempotency retention is specified as 24 hours; durable enforcement remains a task-registry responsibility and is not implemented by these pure validators. Both runtimes execute the same mirrored conformance vectors; the fixture copies were SHA-256 verified byte-identical (bccd8d8ee65e6495b6747bbf6daa18aca9ba1420b6b21c5271e18bae5d7c52cb).

The authenticated principal is passed separately to the validation function. The future HTTP middleware must authenticate first; a body-level sender field is not an identity proof.

Phase 1B verification: CoE TypeScript build passed and its VIP contract suite passed **15/15**; Voxis JavaScript syntax checks passed and its VIP contract suite passed **15/15**. Both mirrored fixture bundles were SHA-256 verified byte-identical:
- `conformance-v1.json`: `cdb0f273599f47229ed03b79874eb6dcabad7e8c68782c542bd248b1043deef9`
- `operations-v1.json`: `d1998660eb22cfa7bd4990a157991639b7faabee17cb63b4c397b7d69ccfeec2`

Phase 2A adds a pure local mapping adapter:
- `src/vip/consumer.ts` validates a resolved evidence packet against the submitted packet reference and scope, then maps it into the existing `runRequestSchema`.
- The adapter emits the existing advisory packet with `voting: false`, `authority: advisory_only`, and required evidence provenance.
- Temporary Strategist/Analyst/Ara review lenses are placed in per-seat run context only; no permanent prompts, seat bindings, or provider registry entries are changed.
- The task's context budget is passed through `contextBudgetChars`; required advisory content now fails closed rather than being silently truncated.
- `validateVipResultForTask` verifies task/correlation identity and the serialized output character ceiling.

The adapter is pure: it does not call `CouncilService`, start a provider, access a database, resolve evidence itself, or persist a task. The evidence resolver is now represented by a disconnected Voxis-side registry at `backend/vip/evidenceRegistry.js`. It validates shadow-only packet invariants, owner/persona scope, both L1 adapter statuses, memory provenance, and owner-applied identity revision proof before issuing opaque evidence and scope references. Resolution requires an authenticated CoE principal and exact scope match. The registry is bounded and in-memory only (100 entries, 10-minute TTL, 8,000-character content limit); it is not durable and is not exposed through a route.

Phase 2A verification: CoE TypeScript build passed; 37 selected CoE tests passed across VIP contracts, VIP consumer, advisory handling, and CouncilService lifecycle. Voxis contract and evidence-registry suites passed **22/22**. No provider execution, routes, credentials, network calls, task persistence, or production state mutation were introduced.

Phase 2C adds a standalone durable task registry at `src/vip/taskStore.ts`. It persists task records as atomic JSON files under `data/vip-tasks`, consistent with CoE's existing per-run JSON persistence pattern. It implements canonical request-digest idempotency for 24 hours, same-key conflict detection, a 1,000-task bound, serialized in-process transitions, monotonic event sequencing, cancellation states, snapshots, deadline expiry, and restart recovery. On startup, expired active tasks become terminal `VIP_TASK_EXPIRED` failures; previously running tasks become retryable `VIP_UPSTREAM_UNAVAILABLE` failures because their in-memory CouncilService run cannot be safely resumed. Queued tasks remain queued for an explicitly invoked worker. It stores only the opaque evidence descriptor, not the evidence content.

The store is not instantiated in `src/index.ts`, no task data directory has been created, and tests use temporary directories only. CoE TypeScript build passed and the task-store suite passed **9/9**, including persisted event publication and unsubscribe behavior.

The Phase 3 transport profile is documented in Voxis at `docs/interoperability/VIP_TRANSPORT_DESIGN_v0.1.md`. The CoE reference router now exists in `src/vip/transport.ts`, exported by `src/vip/index.ts`. It implements dedicated loopback HTTP task control and SSE lifecycle replay/subscription, dedicated Bearer authentication with constant-time comparison, loopback peer enforcement, typed VIP errors, a 64 KiB body ceiling, and terminal stream closure.

The router factory fails closed unless explicitly enabled with a dedicated secret of at least 32 UTF-8 bytes. It is not imported or mounted by `src/index.ts` or `src/server/app.ts`; no service credential, environment flag, listener, worker, or runtime task store was configured. It cannot execute CouncilService or providers. The Voxis-side resolver now exists as an isolated router in `backend/vip/evidenceResolverTransport.js`, backed by a new `resolveForVip` registry method that binds the opaque reference to packet ID and scope reference after owner/persona validation at registration. It uses a separate >=32-byte Bearer secret and loopback peer enforcement. It is not mounted by `backend/server.js`. The CoE evidence client now exists in `src/vip/evidenceClient.ts`; it accepts loopback HTTP origins only, requires a >=32-byte dedicated secret, enforces a timeout and response-size ceiling, and validates the returned packet/scope descriptor against the submitted task. A synthetic cross-system smoke exchange passed using both isolated routers, the evidence registry, temporary task store, evidence client, and pure CoE request adapter. No providers were invoked and no Voxis state was mutated.

Phase 3A/3B and 4A verification: CoE TypeScript build passed; selected VIP contract, consumer, task-store, transport, evidence-client, worker, advisory, and CouncilService lifecycle suites passed **61/61**. Transport tests cover fail-closed construction, typed authentication rejection, 64 KiB body rejection, submit, snapshot, queued cancellation, per-principal rate limiting, and SSE replay plus terminal delivery. Voxis syntax checks passed and its VIP contract, evidence-registry, and resolver-transport suites passed **26/26**. A synthetic HTTP exchange between the two isolated routers also passed: task accepted, evidence resolved and scope-bound, and request mapped into the existing three-seat advisory-only contract; no providers invoked and no Voxis state mutated.

Phase 4A adds an isolated explicit-invocation worker in `src/vip/worker.ts`. It resolves evidence through an injected client, constructs the existing non-voting CoE request, starts the existing CouncilService only when the worker is explicitly called, forwards task cancellation to the council run, and maps completed three-seat synthesis into the VIP result contract. It does not start a scheduler or queue consumer and is not constructed by `src/index.ts`. VIP requests set `disableVoxisIntegration: true`; `CouncilService` honors this by suppressing both Voxis context reads and round writeback even when the selected provider mode is Ollama. A dedicated lifecycle test verifies zero Voxis client calls under that configuration. Mock worker tests cover successful result mapping, cancellation, concurrent duplicate invocation rejection, and not-found error propagation. Worker reservation now occurs synchronously before the first await, closing a duplicate-execution race. Restart recovery explicitly fails orphaned running tasks rather than replaying potentially duplicated council work. No actual provider was invoked through the worker.

The durable task registry, resolver, evidence client, transport routers, and worker reference implementation are now present. All runtime wiring and activation remain intentionally outstanding. No route is mounted, no service secret is provisioned, no worker is scheduled, and no real CouncilService/provider execution is authorized by this implementation work.


## 7. Workspace safety

Both repositories had pre-existing working-tree modifications at inspection time:
- Voxis branch: `voxis-integration`
- CoE branch: `provider-apis-hardening-followup`

Those modifications are unrelated/ongoing work and must be preserved. This adoption record is additive. No branch switch, reset, stash, commit, push, provider setting change, or live service restart is authorized by this work.

## Workspace synchronization update — 2026-12-19

The workspace-safety restriction in section 7 described the scope and authorization state of the original VIP adoption work. A later explicit user instruction authorized synchronization of the current CoE working tree. That baseline was committed as `f18263d` and pushed to `origin/provider-apis-hardening-followup`. This repository synchronization did not activate VIP runtime wiring, provision service credentials, mount routes, start workers, or invoke Voxis state mutation.
