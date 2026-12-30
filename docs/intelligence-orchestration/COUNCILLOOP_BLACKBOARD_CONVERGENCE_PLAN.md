# CouncilLoop-to-Canonical-Blackboard Convergence Plan

Status: Tactical implementation plan; Phase 1 baseline inspection started 2026-12-28.
Parent direction: `COE_COLLABORATION_AND_SCOPE_ROADMAP.md` and `NEXT_STEPS.md`.
Scope: Blackboard-Centric Enforcement for one CoE instance, beginning with the contextual/conversational CouncilLoop.

## Objective

Make the RunStore-backed Blackboard the canonical collaboration state for the conversational Council, while retaining the visible theatrical debate, Judge supervision, private seat working context, durable recovery, research adapters, and existing dynamic 3C capability/profile pool.

This is a convergence effort, not a rewrite. RunStore remains the authoritative append-only event history. The Blackboard remains a deterministic, rebuildable projection over durable events. CouncilLoop remains responsible for conversational turn-taking and theatrical presentation, but it must not maintain a competing collaboration truth.

## Invariants and guardrails

1. Preserve the three deliberative seats and the Judge as the supervisory fourth seat.
2. Architect, Contrarian, and Catalyst are cognitive orientations, not exclusive task assignments. All three seats receive the same complete objective and authorized shared context.
3. Preserve task-specific profiles, dispositions, and evolving assignments as dynamically adoptable capabilities/lenses. Do not delete or permanently bind them to a seat.
4. Preserve the existing seat-associated research adapters (Wikipedia, Semantic Scholar, Reddit); do not replace them with one generic search path.
5. Keep visible debate. The Judge mediates the user-facing interaction; users are not required to participate in unfiltered seat-to-seat traffic.
6. Keep private seat workspaces and internal orchestration state distinct from public debate. Enforce access at service/API boundaries, not only in the UI.
7. Preserve event provenance, deterministic replay/rebuild, idempotency, version checks, and explicit authorization boundaries. A proposal is not approval; a candidate patch is not execution.
8. No federation runtime, cross-instance bridge, or multi-CoE networking in this milestone.
9. Conversation/context first. Code workspace is the next major workspace on the same Blackboard substrate, after this foundation is stable.
10. Preserve the existing working tree. No reset, clean, broad rewrite, commit, or push without explicit authorization.

## Phase 1 â€” Baseline and dependency audit

Purpose: establish the actual state/data flow before changing behavior.

Inventory:
- CouncilLoop lifecycle: start, user interjection, Judge aside/handoff, seat turn, pause, stop, failure, checkpoint, recovery.
- RunStore event lifecycle: event schemas, append/idempotency, persistence, subscriptions, replay, checkpoint recovery.
- Canonical collaboration projection: `RunStoreBlackboardAdapter`, `foldBoard`, shared workspace projection, private seat workspace projection, work queue and negotiation paths.
- Consumers and routes: CouncilLoop host, Judge, UI snapshot consumers, seat workspace APIs, CouncilService, engineering collaboration, research, Forge boundaries.
- Existing tests and working-tree modifications; identify ownership and avoid overwriting in-flight changes.

Deliverable: a state-flow map, divergence/bypass inventory, migration risks, and a recommended first end-to-end slice. No source behavior changes in this phase.

### Phase 1 baseline findings (initial inspection)

- `CouncilLoop` owns mutable in-memory `transcript`, `round`, `blackboard`, `scratch`, `judgeNotes`, `judgeDecision`, `dialogue`, bids, log, and status. These are included in `LoopSnapshot`.
- `CouncilLoopHost` creates a RunStore run and supplies a `recordEvent` callback that appends `council.loop.*` events. Recovery reads the latest `council.loop.checkpoint` snapshot and reconstructs the loop.
- CouncilLoop checkpoints therefore durably serialize the local loop state, but its `blackboard` entries and private `scratch` remain fields of the loop snapshot rather than canonical collaboration artifacts.
- `RunStoreBlackboardAdapter` reconstructs its collaboration board by folding RunStore events through the collaboration event contracts. Its collaboration snapshot/workspace views are distinct from the CouncilLoop snapshot model.
- This confirms the key convergence gap: both systems use RunStore events, but conversational state is checkpointed as a CouncilLoop snapshot while canonical collaboration artifacts are projected from `collaboration.*` events. Durable storage is shared; the collaboration state contract is not yet unified.
- CouncilLoop emits lifecycle, seat completion/failure, user-interjection, Judge-decision, and checkpoint events. The initial review shows the event stream is useful for recovery/observability, but not every user-visible debate item or private workspace mutation is represented as a first-class canonical Blackboard artifact.
- The existing operational event integration plan is a separate observability workstream. Do not conflate its normalized Activity feed with the canonical collaboration Blackboard or make it a prerequisite for this convergence milestone.
- The working tree is already heavily modified, including existing edits to `NEXT_STEPS.md`, the collaboration roadmap, RunStore, CouncilService, UI files, and untracked CouncilLoop/operational-plan files. Treat all of these as user-owned in-flight work; inspect before touching and preserve them.

## Phase 2 â€” Define the shared-state contract

Deliverable: versioned contract and mapping specification before implementation.

Define:
- Stable identities and schemas for public debate contributions, user messages, Judge observations/decisions, seat proposals/revisions, evidence references, challenges/rebuttals, and work items.
- Visibility classes and access policy for public deliberation, private seat workspace, restricted orchestration state, and auditable event metadata.
- Event ownership and causality: which service emits each event, which events are authoritative, and how projections are rebuilt.
- Idempotency keys, expected-version/sequence checks, correlation IDs, and deterministic ordering.
- How transcript/theatrical presentation is projected from canonical artifacts without making UI presentation state authoritative.
- How private scratch notes remain durable and seat-scoped without leaking into public snapshots or operational feeds.
- How checkpoint/recovery references canonical state and handles interrupted provider calls without duplicating work.

Acceptance: every CouncilLoop state element is classified as (a) canonical shared artifact, (b) private seat artifact, (c) ephemeral presentation/runtime state, or (d) derived projection. No ambiguous duplicate source of truth remains.

## Phase 3 â€” Migrate one conversational vertical slice

Select the smallest complete workflow that exercises the shared contract, preferably: user objective -> independent seat contributions -> visible debate projection -> Judge observation/decision -> pause or continue -> durable recovery.

Implementation rules:
- Add adapters/mappers at explicit boundaries; do not make the UI or CouncilLoop reach into RunStore internals.
- Publish canonical events/artifacts through the existing validated RunStore-backed Blackboard adapter and collaboration contracts.
- Keep the current user-visible behavior and API response shape compatible where practical; version intentional contract changes.
- Retain a single authoritative write path. Avoid dual writes unless a temporary, testable migration bridge has an explicit removal condition.
- Keep the existing CouncilLoop snapshot only for ephemeral orchestration/recovery fields that are not canonical collaboration artifacts; snapshots must reference canonical cursors/versions rather than duplicate the full board as a second truth.

Acceptance: the vertical slice can be rebuilt from RunStore events; the UI still renders the same debate/Judge experience; a restart/recovery does not lose or duplicate canonical contributions; and tests prove no conflicting local Blackboard copy is used as authority.

## Phase 4 â€” Expand enforcement across conversational paths

Migrate remaining paths in small batches: user/Judge dialogue and handoffs, seat bids and turn outcomes, pause/resume/stop/failure, research evidence references, and any CouncilLoop-to-CouncilService or engineering handoff that belongs in conversational scope.

For each path, add contract, replay, idempotency, version-conflict, interruption, and visibility tests. Retire legacy state only after the canonical path is verified and callers are migrated.

Acceptance: all in-scope conversational collaboration reads/writes pass through the canonical contract; bypasses are either removed or explicitly documented as ephemeral/presentation-only; public APIs do not expose private seat data.

## Phase 5 â€” Security, recovery, and regression hardening

- Enforce caller/seat authorization for private workspace reads and writes.
- Verify replay/rebuild determinism, duplicate delivery behavior, cursor/version conflicts, crash recovery, interrupted Judge exchanges, and provider failures.
- Verify that public debate and Judge output do not expose private scratch or restricted orchestration state.
- Verify all three seats retain access to the same complete problem and can contribute across domains; profiles remain dynamic lenses, not permission filters.
- Run focused tests first, then build and the full regression suite. Run live-provider validation only within the existing zero-cost model constraints.

Acceptance: the conversational Blackboard can be rebuilt from durable history; recovery is deterministic; visibility boundaries are enforced server-side; existing Council behavior and profile/research capabilities remain intact; no paid inference is introduced.

## Phase 6 â€” Close milestone and prepare the code workspace

Publish a verified implementation report with migrated paths, remaining explicit exceptions, test evidence, and known limitations. Only after conversational/contextual CoE and Judge governance are stable, design the parallel code workspace on the same Blackboard substrate with cross-linked discussion/code artifacts and explicit Forge authorization.

## First execution sequence

1. Complete Phase 1 inventory and state-flow map.
2. Review the current uncommitted CouncilLoop and operational-event changes before selecting files for modification.
3. Produce the Phase 2 contract/mapping document and get the architecture internally consistent.
4. Implement one vertical slice with focused regression tests.
5. Expand incrementally; do not start code workspace or federation work in this milestone.

## Exit criteria for Blackboard-Centric Enforcement

- One canonical collaboration state contract is used by CouncilLoop and the RunStore-backed Blackboard.
- Every in-scope conversational contribution, evidence reference, Judge decision, and work handoff is durably represented with provenance and version/cursor semantics.
- The Blackboard projection is deterministic and rebuildable from RunStore history.
- CouncilLoop recovery does not depend on a duplicated local collaboration board.
- Public debate remains visible and coherent; Judge remains the user-facing supervisory layer.
- Private seat workspaces and restricted orchestration state are protected at API/service boundaries.
- All three seats independently address the same objective; dynamic profiles and distinct research adapters remain available.
- Replay, recovery, idempotency, interruption, authorization, and regression tests pass.
- No federation or code workspace is pulled into scope prematurely.

### Phase 1 baseline findings (consumer and boundary inventory)

- The canonical `RunStoreBlackboardAdapter` is already used by the conversation service, engineering collaboration, planning orchestration, reactive scheduler, and server workspace routes. This is not a missing Blackboard implementation; it is an integration gap concentrated in the CouncilLoop conversational runtime and its relationship to the broader artifact model.
- `CouncilLoopHost` receives a `RunStore` but does not receive or use the canonical Blackboard adapter. Its event callback appends `council.loop.*` lifecycle/checkpoint events directly to RunStore. This is the cleanest identified integration seam for the first migration slice.
- The server exposes shared Council workspace and per-seat workspace read routes through the canonical adapter. The per-seat route validates the requested seat identifier but the inspected route does not establish caller-to-seat authorization. This remains a security finding to address during the enforcement phase; do not mistake a seat ID parameter for authorization.
- Existing CouncilLoop test coverage is split across `src/councilLoop/` test files, including session, host, Judge interruption durability, orchestration, and resilience. These are the primary regression suite for conversational behavior. Canonical projection/replay coverage already exists in `collaborationBlackboard.test.ts`, with additional integration coverage in conversation, engineering, and planning tests.
- The first safe vertical slice should be chosen only after reviewing the current uncommitted changes to `src/councilLoop/`, `src/core/schemas.ts`, `src/store/runStore.ts`, `src/server/app.ts`, and the corresponding tests. The existing modified files and untracked CouncilLoop files are in-flight work and must not be overwritten or reformatted wholesale.

### Phase 1 remaining work

- Complete a field-by-field mapping of `LoopSnapshot` and CouncilLoop event payloads to canonical shared artifacts, private seat workspace artifacts, and ephemeral presentation/runtime state.
- Trace exactly how public debate entries, user/Judge dialogue, seat replies, and Judge decisions are consumed by the UI and how their IDs/references are currently represented.
- Inspect the seat workspace projection and authorization tests in detail; define the current exposure surface and required access model.
- Review the in-flight CouncilLoop and schema changes before proposing a vertical slice. Phase 1 is not complete until this review and mapping are recorded.


## Phase 1 completion and Phase 2 contract

Phase 1 baseline inspection is complete. The detailed field-by-field state classification, event contract, visibility policy, projection rules, and recovery model are recorded in [CouncilLoop Shared-State Contract](COUNCILLOOP_BLACKBOARD_SHARED_STATE_CONTRACT.md). Phase 2 design is documented. The next implementation step is the first conversational vertical slice, after resolving the Judge-provider availability policy and preserving the in-flight changes.

### Phase 1 final findings ï¿½ state ownership and visibility

- `CouncilLoopHost` is the correct integration seam. It currently receives `RunStore` only. `createApp` already receives the canonical `blackboard` dependency, but the host is constructed separately with only `store`; the existing adapter is therefore not available to CouncilLoop.
- `RunStoreBlackboardAdapter.readCouncilWorkspace()` projects chamber proposals/critiques/synthesis and `collaboration.*` artifacts. `foldBoard()` does not currently fold `council.loop.*` events into public conversation turns or dialogue. Those events appear only as generic history metadata.
- `RunStoreBlackboardAdapter.readSnapshot()` requires a collaboration `scopeId`. A pure CouncilLoop run has no collaboration scope and cannot use this snapshot API as-is. This supports a mode-specific conversational projection over the same event substrate rather than forcing engineering scope contracts onto every CouncilLoop run.
- The collaboration contract already has `collaboration.seat.private.recorded` and `seatWorkspaceView()` filters notes by seat. However, private-note schema currently accepts only `gpt`, `claude`, and `grok`, not the Judge. The conversational contract needs a distinct Judge-private context classification or a deliberate extension of actor/visibility schemas.
- Runtime aliases map as `model_a -> gpt`, `model_b -> claude`, and `model_c -> grok` in `seatCall.ts`. Canonical persisted events must use `gpt`, `claude`, and `grok`; the mapping belongs at the boundary.
- The `council.loop.*` event names were added to `councilEventTypeSchema`, but their payloads currently receive only the generic record validation. In contrast, `collaboration.*` events have strict Zod payload contracts and additional cross-event sequence/identity checks.
- `CouncilLoop.project()` mutates an in-memory `blackboard` array. Those public entries are not individually appended as events; they become durable only because full snapshots are checkpointed. `transcript` is also separately stored in the same snapshot, so public debate history has two overlapping in-memory representations.
- User/Judge aside dialogue is stored in `dialogue` and the checkpoint but does not have a first-class dialogue event. Judge decisions do have a `council.loop.judge.decision` event. Judge observation notes and per-seat scratch are only stored in full snapshots.
- Bids, selection rationale, pause log entries, and current-round context are stored in `log`/`pendingBids` and checkpoints. Provider calls emit `council.loop.seat.completed` before their parsed result is converted into a `Turn`; this event contains the full provider prompt and raw response. Prompts can include private seat scratch, so the raw event payload is not safe to expose as an ordinary public audit event.
- `council.loop.checkpoint` contains the full `LoopSnapshot`, including transcript, blackboard, scratch, Judge notes, dialogue, bids, and orchestration log. The raw `/api/runs/:runId/blackboard/events` route returns event payloads, so these checkpoint payloads and prompt-bearing seat events cross the current public event API boundary.
- `/api/council-loop` returns the complete snapshot. `public/councilLoop.js` renders scratch, bid reasons, moderator reasons, and Judge notes in a page Debug panel. This is an operator/debug surface today, but it is not separated from the ordinary snapshot contract.
- `/api/runs/:runId/workspace/:seatId` returns private notes for the seat named by the request. It validates that the seat ID exists but does not authenticate the caller as that seat. The current server binds to `127.0.0.1` and applies local Host/Origin/CSRF checks; no public internet exposure was established. Still, private/public access policy is not enforced as a distinct service boundary.
- Stop handling currently fires completion/checkpoint persistence without awaiting it in `CouncilLoop.halt()`, while `CouncilLoopHost.stop()` separately updates RunStore status. The terminal event/checkpoint/status ordering should be made deterministic as part of lifecycle convergence.
- The Judge is the permanent, mandatory supervisory fourth seat and non-voter. Seat settings now require exactly one Judge provider/model binding, and runtime startup validates that the provider is enabled and credentialed before creating a run. Missing or unavailable Judge capability blocks startup; loss of Judge capability during a run must be surfaced as an explicit supervisory failure.

### Phase 1 verification

- `npm run build`: passed (`tsc -p tsconfig.json`, exit code 0).
- Source-based TypeScript test run: 89 test files, 263 tests completed successfully (exit code 0).
- `public/councilLoop.test.mjs`: 1 test passed.
- `git diff --check`: passed after documentation updates.
- An initial attempt to run compiled tests from `dist/**/*.test.js` was not a valid harness because several existing tests resolve source files relative to the repository root; the source-based `node --import tsx --test` run is the relevant verification.
- The mandatory Judge enforcement slice is implemented and verified. Existing working-tree changes were preserved. No commit or push was made.

### Phase 3: mandatory Judge enforcement

- The Judge is a permanent, mandatory, non-voting supervisory seat. Seat settings require exactly one provider/model binding for each of Architect, Contrarian, Catalyst, and Judge.
- The Seats UI and provider attachment UI now retain and validate the Judge binding instead of silently omitting it.
- Runtime startup validates Judge assignment, provider enabled state, and credential availability before creating a RunStore run. An invalid Judge configuration cannot leave an orphaned run.
- A Judge provider failure during initial observation or user-facing conversation is terminal for that Council run. The failure is recorded as council.loop.failed, and RunStore status becomes failed; the three deliberative seats are not silently released to continue unsupervised.
- The existing configured Judge binding remains openrouter / recursive/flint-v1.1:free. The local provider endpoint reported OpenRouter enabled, configured, and connected, and that model remained in its discovered catalog at verification time.
- Verification: npm run build passed; all 550 source TypeScript tests passed; the two public Council UI test files passed (3 tests); git diff --check passed.

### Phase 3 implementation progress â€” canonical public turn records

- Added strict `collaboration.conversation.turn.recorded` and `collaboration.conversation.dialogue.recorded` payload validation. Turn records carry canonical actor IDs, bounded text, stance/confidence, move, reply target, urgency, and references; dialogue records carry user/Judge attribution and their transcript anchor.
- Added the typed `ConversationalBlackboard` port (`appendTurn`, `appendDialogue`, `readConversationalWorkspace`) and implemented it in `RunStoreBlackboardAdapter`. The adapter uses deterministic per-record idempotency keys and projects validated public turns/dialogue from the authoritative RunStore event history.
- Injected the existing adapter into `CouncilLoopHost` through `createApp`. Parsed seat turns and public user/Judge dialogue are appended through the port; runtime aliases are translated at the host boundary (`model_a` â†’ `gpt`, `model_b` â†’ `claude`, `model_c` â†’ `grok`). User dialogue is durably appended before the Judge provider is called or active seat work is aborted.
- Added `GET /api/council-loop/:runId/workspace` as a filtered read endpoint for the canonical conversational projection. The Council UI now receives its public transcript and Judge/user dialogue from the canonical projection through a server-side public snapshot mapper; it no longer receives private scratch, Judge working notes, raw bids/rationales, provider assignments, or private round state. Live orchestration status and theatrical state remain in the runtime snapshot.
- User messages directed to the deliberative seats now append canonical user turn records; casual Judge asides remain separately typed dialogue records. Legacy runs with no canonical conversational records retain a public-only compatibility fallback to their checkpoint transcript/dialogue.
- Recovery now rebuilds the public transcript and Judge/user dialogue from canonical RunStore events. New checkpoints omit those duplicated public arrays and store the canonical cursor alongside runtime-only state; legacy full checkpoints remain readable. A recovery guard rejects a canonical history cursor that is behind the checkpoint cursor.
- New checkpoints no longer duplicate scratch, Judge notes, or the latest Judge decision; recovery reconstructs those fields from typed private and Judge-decision events. Checkpoints still retain bids, selection state, and other orchestration fields; provider assignments have since been moved to a restricted typed event and are no longer duplicated in new checkpoints. Judge decisions append through the ConversationalBlackboard port. Public raw-run and Blackboard event replay filter private notes, Judge decisions, legacy Judge decisions, and full checkpoints; the unauthenticated seat-workspace HTTP route refuses private reads. The internal seat-read method enforces same-seat access, but there is not yet an authenticated seat identity or a production Judge-audit authorization principal. This remains an incremental slice, not completion of Phase 3.
- Verification: `npm run build` passed; the full source TypeScript suite passed (430 tests); the public CouncilLoop UI test passed (1 test); focused recovery/projection/Blackboard tests passed (20 tests); tests cover canonical recovery, compact checkpoints, and legacy full-checkpoint compatibility; the live `GET /api/council-loop` smoke test returned HTTP 200 with no private fields; `git diff --check` passed.

### Remaining Phase 3 implementation sequence

1. Defer authenticated seat/Judge audit principals until seats or operators become distinct remote principals. The current seats and Judge are in-process roles behind a loopback-only server; adding nominal identity tokens now would not create a real trust boundary. Keep private HTTP reads disabled.
2. In progress: move provider assignments, bids, selections, provider-call metadata, and orchestration audit out of full runtime checkpoints into typed restricted event classes, then reduce checkpoint contents further. Provider assignments now have a strict event contract, are persisted separately from the public start event, are restored from RunStore history, and are omitted from new checkpoints.
3. Audit all public transports, including WebSocket and debug paths, for private event/prompt leakage. HTTP filtering and WebSocket replay/live filtering are now implemented; continue auditing other debug and transport surfaces.
4. Verify replay, recovery, interruption, visibility, idempotency, and version behavior before migrating the remaining lifecycle paths.


### Typed Judge decision event slice (2026-12-28)

- Added strict `collaboration.council.judge.decision.recorded` payload validation. The event carries schema version, a validated `JudgeDecision`, a bounded source discriminator (`deliberation_observer` or `user_aside`), and an ISO timestamp.
- `CouncilLoopHost` translates the existing runtime `council.loop.judge.decision` callback into the typed collaboration event for both new and recovered sessions when a RunStore is available. Invalid/missing source metadata does not get silently coerced into the typed event.
- Added schema tests covering valid decisions and rejection of unknown sources and malformed actions.
- Verification: `npm run build` passed; all 263 source TypeScript tests passed, including the 33 focused CouncilLoop/Judge/collaboration schema tests. The repository has no `npm test` script; tests were invoked directly with `node --import tsx --test`.
- Still outstanding: route decision persistence through the `ConversationalBlackboard` port and project it with a deliberate visibility policy; no claim is made that raw event API exposure or private checkpoint contents are resolved.


### Blackboard decision and private-note persistence slice (2026-12-29)

- Extended ConversationalBlackboard with typed append/read operations for Judge decisions, seat-private notes, and Judge-private observations.
- CouncilLoopHost now routes Judge decisions through appendJudgeDecision; checkpoint persistence emits deterministic, idempotent private-note events for each seat scratch summary and Judge observation. Stable note IDs and stable creation timestamps prevent repeated checkpoints from colliding with changed event payloads.
- Added collaboration.council.judge.private.recorded with a strict Judge-note schema. Existing collaboration.seat.private.recorded remains seat-scoped; the internal read method rejects cross-seat reads.
- Recovery rebuilds seat scratch, Judge observations, and the latest validated Judge decision from typed events. New compact checkpoints omit those duplicated fields; a recovery test verifies reconstruction and confirms the checkpoint contains none of them.
- Public readEvents and GET /api/runs/:runId now omit seat-private notes, Judge-private notes, typed Judge decisions, legacy Judge decisions, and full checkpoints. The public seat-workspace route returns 403 because no authenticated seat identity is currently available.
- The judge_audit selector is an internal contract discriminator, not an authenticated principal. Do not expose Judge-private read methods over HTTP until real server-side identity/capability enforcement is implemented.
- Focused tests cover typed Judge/private event writes, seat isolation, audit-only read paths, public replay filtering, and refusal of unauthenticated seat-workspace HTTP reads.

### WebSocket visibility enforcement and local trust-boundary audit (2026-12-29)

- Found that WebSocket subscription replay and live RunStore fan-out sent raw events, bypassing the private-event filter already used by the HTTP run and Blackboard event APIs.
- Extracted the public event policy into src/server/runEventVisibility.ts and applied the same predicate to WebSocket replay and live delivery. Seat-private notes, Judge-private notes, typed/legacy Judge decisions, and runtime checkpoints are no longer sent through this transport.
- Added an integration regression test that subscribes to a run and checks both historical replay and live delivery: private seat/Judge sentinel payloads are absent while public events still arrive.
- Authentication boundary assessment: the production server binds to 127.0.0.1; HTTP state changes require exact local Origin plus X-COE-CSRF: 1; WebSocket upgrades require an exact local Origin and Host. There is no independent authenticated seat or Judge principal. The three seats and Judge are in-process model roles, not remote clients. A seat ID or the internal judge_audit selector therefore cannot be treated as authentication. Do not add nominal identity tokens that merely relabel the same browser/process trust boundary. If CoE later supports remote seats or separate operators, introduce an explicit authenticated principal/session model before enabling private read capabilities.
- Verification: npm run build passed; full source TypeScript suite passed (556 tests); focused src/server/security.http.test.ts passed (16 tests), including WebSocket replay/live visibility; no commit or push was performed.

### Restricted provider-assignment event slice (2026-12-29)

- Added strict `collaboration.council.provider.assignments.recorded` validation: exactly one assignment for each permanent seat (`architect`, `contrarian`, `catalyst`, `judge`), with bounded provider/model identifiers and an ISO timestamp.
- `CouncilLoopHost` now removes provider assignments from `council.loop.started` and persists them as a separate restricted event. The public event policy excludes this event class from HTTP and WebSocket event replay.
- New runtime checkpoints omit provider assignments. Recovery restores the immutable assignment set from the latest typed RunStore event, with a legacy checkpoint fallback for older runs.
- Added tests for strict unique-seat validation, public visibility exclusion, start-event minimization, checkpoint minimization, and recovery from the assignment event.
- This slice does not yet migrate bids, selections, provider-call metadata, or the remaining orchestration log. Those remain the next event-sourcing work; do not claim full runtime-state migration.
- Final verification after the visibility-filter update: `npm run build` passed; all 557 source tests across 90 files passed; `public/councilLoop.test.mjs` passed (1 test); `git diff --check` passed.

### Restricted bid and selection event slice (2026-12-29)

- Added strict `collaboration.council.orchestration.bids.recorded` and `collaboration.council.orchestration.selection.recorded` contracts. Bid batches carry stable log indexes; selection events carry the selected bid, moderator rationale, protocol-assignment flag, and log index. Both contracts validate bounded seat/move/urgency/text fields and timestamps.
- CouncilLoop now emits typed events when a usable bid batch is collected and whenever a seat is selected (including fallback selections). CouncilLoopHost persists them as restricted RunStore events with schema version and timestamp.
- New checkpoints no longer contain `pendingBids` or the full `log`. Non-orchestration log entries are retained as indexed checkpoint entries; bid and selection log entries are rebuilt from typed events. Recovery replays bid batches, selections, and user/turn boundaries to reconstruct pending bids and the ordered orchestration log. Older full checkpoints remain recoverable through the compatibility path.
- Both event classes are excluded from Blackboard replay and the shared HTTP/WebSocket public event visibility policy.
- Added regression coverage for event schema rejection, private replay filtering, real Council bid/selection persistence, checkpoint minimization, and recovery of pending bids from event history.
- Provider-call metadata and other orchestration audit details remain in scope for a later slice; this does not claim full orchestration-state migration.
- Final verification for the bid/selection slice: `npm run build` passed; all 557 source tests across 90 files passed; `public/councilLoop.test.mjs` passed (1 test); `git diff --check` passed.

### Restricted provider-call lifecycle event slice (2026-12-29)

- Added strict `collaboration.council.provider.call.recorded` lifecycle events with stable call IDs, seat/provider/model identity, logical attempt number, retry parent, start/finish timestamps, duration, output length, and bounded error identity/code. Credentials, endpoints, prompts, and provider response bodies are never persisted in this metadata event.
- CouncilLoop records a `started` event immediately before each provider invocation and a terminal `completed`, `failed`, or `interrupted` event afterward. A format-correction second call is explicitly linked to the first call through `retryOfCallId` and increments the logical attempt number. A provider response that completed but failed Council parsing is still correctly recorded as a completed provider call; the subsequent correction is a separate linked call.
- CouncilLoopHost persists lifecycle events directly to RunStore for both new and recovered sessions. Provider-call events are restricted alongside provider assignments and orchestration events in Blackboard replay and public HTTP/WebSocket event visibility. Recovery does not resume in-flight provider calls; a durable start without a terminal event remains auditable as incomplete after process loss.
- Added regression assertions for lifecycle pairing, provider/model attribution, duration/output metadata, and public visibility exclusion.
- Logical call attempts are captured at the Council invocation boundary. Transport-level reconnect retries internal to `seatCall.ts` are still aggregated within one logical call and are not yet emitted as separate attempt events.
- Final verification for this slice: `npm run build` passed; focused CouncilLoop, collaboration schema, and Blackboard tests passed (27 tests). Full-suite verification remains pending.
- Final verification result: `npm run build` passed; all 430 source tests across 90 test files passed; `public/councilLoop.test.mjs` passed (1 test); `git diff --check` passed. Git emitted only existing LF-to-CRLF working-copy warnings.

### Runtime checkpoint minimization audit (2026-12-29)

- Removed presentation and in-flight transport state from new runtime checkpoints: `theatrics`, `judgeMode`, `activeSeat`, `liveLines`, and `streamingText`. Recovery already forces the Judge back to observing and never resumes provider requests; these values are regenerated/reset at runtime and are not authoritative state.
- Removed `failedSeats` from checkpoints and reconstruct it by replaying `council.loop.seat.failed` and `council.loop.seat.completed` in RunStore order. A successful completion clears the corresponding prior failure, matching the live session's set semantics.
- Kept `round` and the local `blackboard` projection in checkpoints for now. `round` carries the current model-facing context boundary and cannot be reconstructed safely without an explicit round-reset event; the local blackboard also contains projected Judge handoff/context entries beyond the canonical conversation turns. `preferredNextSeat` remains persisted because its decision/consumption boundary needs a dedicated deterministic replay contract.
- Added recovery coverage proving failed-seat state is reconstructed from event history and transient fields are absent from the latest checkpoint. Legacy checkpoints remain supported.
- Final verification for this slice: pending.
- Final verification result: `npm run build` passed; all 362 source tests across 90 test files passed; `public/councilLoop.test.mjs` passed (1 test); `git diff --check` passed. Git emitted only existing LF-to-CRLF working-copy warnings.

### Event-sourced round reconstruction (2026-12-29)

- Added the strict restricted event `collaboration.council.orchestration.round.reset`, with a schema version, bounded reset reason (`user_interjection`, `seat_selection`, or `judge_release`), and timestamp. The existing orchestration visibility policy keeps it out of public HTTP/WebSocket event replay and Blackboard projection.
- CouncilLoop now emits a reset boundary at each of the three `clearRound` transitions. The reset event is persisted before the corresponding subsequent user turn or selected-seat turn is recorded.
- Recovery replays reset boundaries and then rebuilds the active model-facing round from ordered canonical conversation-turn events (Blackboard-backed runs) or `council.loop.turn.recorded` events (legacy/non-Blackboard runs). New checkpoints omit `round`; legacy checkpoints retain their compatibility path.
- Added recovery coverage proving round reconstruction from canonical turns after a reset and verifying the new checkpoint contains no `round` field.
- Verification: `npm run build` passed; the full source suite passed (430 tests across 91 files); focused CouncilLoop suite passed again (15 tests); `public/councilLoop.test.mjs` passed (1 test); `git diff --check` passed. Git emitted only routine LF-to-CRLF working-copy warnings.
