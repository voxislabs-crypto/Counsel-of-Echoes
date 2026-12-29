# CouncilLoop Shared-State Contract

Status: Phase 2 design specification, based on the Phase 1 repository audit (2026-12-28). No runtime behavior changed by this document.
Parent: `COUNCILLOOP_BLACKBOARD_CONVERGENCE_PLAN.md`.

## 1. Architectural decision

Use one RunStore-backed event substrate and one canonical Blackboard adapter, with distinct typed projections for distinct collaboration modes. Do not force the conversational round-table data model into the engineering-collaboration contribution schema.

- RunStore is the authoritative append-only event history.
- `RunStoreBlackboardAdapter` is the canonical append/read/projection boundary for shared collaboration state.
- The conversational CouncilLoop gets a typed `ConversationalBlackboard` port implemented by that adapter. The host/session must not write collaboration state directly to RunStore or keep an independent authoritative board.
- A `ConversationalCouncilWorkspace` is a mode-specific projection over the same RunStore history. Existing `CouncilWorkspace` remains available for chamber/engineering-style artifacts. Both share run identity, event sequence, provenance, idempotency, and access policy.
- CouncilLoop continues to own scheduling, provider invocation, interruption control, and transient presentation mechanics. Its `LoopSnapshot` becomes a runtime/recovery projection, not a second durable copy of public/private collaboration artifacts.
- Keep a compatibility reader for legacy full-snapshot checkpoints. New checkpoints store only runtime state and a canonical Blackboard cursor/version.

This gives one collaboration authority without conflating two different workspace views.

## 2. Identity and vocabulary

The conversational runtime currently uses `model_a`, `model_b`, and `model_c`. Provider bindings and the canonical collaboration layer use `gpt`, `claude`, and `grok`.

Canonical actor IDs:
- `gpt` — Architect
- `claude` — Contrarian
- `grok` — Catalyst
- `judge` — supervisory fourth seat; non-voting
- `user` — user

A single explicit mapper translates the three runtime aliases to canonical IDs at the adapter boundary. Persisted events and workspace projections use canonical IDs only. Provider/model assignments remain separate immutable run configuration metadata.

The Judge is a mandatory, permanent supervisory seat and non-voter. Every full Council run requires exactly one valid Judge provider/model binding. Seat settings reject a missing or duplicate Judge binding; run startup validates that the provider is enabled and has the required credential before creating a run. If Judge capability is unavailable after startup, the run must fail explicitly rather than silently continue without supervision.

## 3. State classification and ownership

| Current `LoopSnapshot` / session state | Canonical classification | Authoritative representation | Projection/runtime rule |
|---|---|---|---|
| `question` | Shared objective | `council.loop.started` event | Root objective in conversational workspace; never duplicated as a competing board entry. |
| `transcript` | Public deliberation history | Typed turn events | Rebuild full transcript in sequence; each turn has stable ID and reply/reference links. |
| `blackboard` | Public shared contributions | Typed contribution/turn events | Rebuild public board entries; preserve references and ordering. Do not store a second mutable board as authority. |
| `dialogue` | Public user/Judge exchange | Typed dialogue events | Rebuild and interleave by `afterTurnId`; retain distinct from seat debate turns. |
| `judgeDecision` | Supervisory decision | Typed Judge decision event | Project validated action, rationale, source, cursor, and confirmation requirement. Never implies execution authority. |
| `judgeNotes` | Restricted Judge working context / operator audit | Private note event, with Judge actor | Not part of ordinary public workspace. Provide a separately authorized audit view. |
| `scratch` | Private seat working context | Seat-private note events | Seat-scoped, durable, bounded; never embedded in public contributions or public event responses. |
| `pendingBids` | Ephemeral scheduling state plus restricted audit | Structured bid events | Current pending set is derived from latest bids/selection; raw private bid rationale is not public debate. |
| `log` | Append-only orchestration audit | Typed bid, selection, pause, failure, stop, and recovery events | Reconstruct audit log; expose only a visibility-filtered summary in the public view. |
| `status`, `pauseReason`, `stopReasonText`, `error` | Runtime lifecycle | Typed lifecycle events | Current status is derived from lifecycle events; display-safe reasons may be public. |
| `activeSeat`, `failedSeats` | Runtime/provider execution state | Seat started/completed/failed events | Active state is ephemeral; failures are durable and can be projected as safe summaries. |
| `round` | Ephemeral model-context window | None as a canonical artifact | Recompute from current transcript and turn-selection rules; it is not an independent history. |
| `theatrics` | Ephemeral presentation | None | Recompute from bids, turns, Judge mode, and status. Never authoritative. |
| `streamingText`, `liveLines` | Ephemeral streaming state | None by default | Keep in memory/UI. If interrupted, persist a bounded restricted partial-output record only when required for recovery/audit. |
| `report` | Public final synthesis | Typed report-completed event | Rebuild final report and public completion state. |
| `providerAssignments` | Immutable run configuration | Start event and/or run configuration snapshot | Read-only after run start; no credentials or endpoints in the event. |
| `routing` | Route decision metadata | Start/route-selected event | Preserve confidence, lane, and reasons; no coding workspace is created by this milestone. |
| ID counters, Judge generation/exchange counters, timers, promises, controllers, queued in-memory tasks | Runtime mechanics | None as mutable canonical artifacts | Derive counters from canonical IDs/events where practical; persist accepted user input before queueing work. |

## 4. Event contract

All conversational events must be strict, versioned Zod contracts. The existing `council.loop.*` names may be retained for compatibility, but their payloads must be validated. Do not rely on the current generic `Record<string, unknown>` payload alone.

Required event families:

1. **Lifecycle and configuration:** `started`, `recovered`, `paused`, `resumed`, `completed`, `failed`, and `route.selected` where applicable. Include schema version, run ID through the envelope, objective, canonical seat/provider assignment metadata, and safe lifecycle reason.
2. **Public debate:** `turn.recorded` for a fully parsed user/seat turn, including stable turn ID, canonical speaker ID, text, stance, confidence, move, reply target, urgency, and references. Public board contributions are derived from these records rather than separately mutated.
3. **Public Judge dialogue:** `dialogue.recorded` for user/Judge conversational lines, with stable line ID and `afterTurnId`. A Judge handoff/injection is a separate structured artifact linked to the dialogue and decision that produced it.
4. **Judge governance:** `judge.decision` with validated decision, source, decision ID, Blackboard cursor observed, affected branch/workflow, and whether user confirmation is required. Record the decision, not hidden chain-of-thought.
5. **Private context:** `private_note.recorded` with canonical actor ID (including `judge`), note ID, note kind, bounded body, context references, and explicit visibility. No private note is returned by a public projection.
6. **Orchestration audit:** `seat.started`, `seat.failed`, `bid.recorded`, `selection.recorded`, and `provider_call.completed` with canonical actor ID, phase, attempt ID, safe error metadata, prompt/context digest, and artifact references. Do not persist raw prompt text when it contains private scratch or restricted context.
7. **Recovery:** `checkpoint` with checkpoint schema version, canonical Blackboard cursor, and only runtime fields not already reconstructible from the event history.
8. **Final report:** `report.recorded` with the public report and provenance, followed by terminal completion.

Every mutating append uses an idempotency key derived from run ID, logical action ID, actor, and event kind. Where a read-modify-write decision depends on current board state, include `expectedLastSeq` or the appropriate expected board cursor. The event sequence is the canonical total order; timestamps are descriptive metadata, not ordering authority.

## 5. Visibility classes

Visibility is a first-class field/policy, not a convention inferred from endpoint names.

- `public`: user objective, public seat turns, public Judge speech, public handoffs, final report, safe status summaries.
- `seat_private`: private notes/drafts/tool results visible only to the owning seat runtime and explicitly authorized operator/audit access.
- `judge_private`: Judge working notes and restricted supervisory context; not ordinary public output.
- `orchestration_restricted`: bids, selection rationale, provider-call metadata, internal failures, prompt/context digests, checkpoint/runtime metadata.
- `operator_audit`: provenance and event metadata available to an authorized operator without automatically disclosing private working content.

The public workspace projection must never include private bodies, raw prompts, internal scratch, raw bid rationale, or unrestricted checkpoint payloads. The operator audit projection should show who/what/when/why references and provenance while keeping restricted content separately permissioned.

Current exposure findings to remediate:
- `/api/council-loop` returns the complete `LoopSnapshot`, including `scratch`, `judgeNotes`, and orchestration log.
- `public/councilLoop.js` renders scratch, bid reasons, moderator reasons, and Judge notes in the page's Debug panel.
- `/api/runs/:runId/blackboard/events` returns raw RunStore events. Current `council.loop.seat.completed` payloads include the full provider prompt; those prompts can contain a seat's private scratch context. `council.loop.checkpoint` payloads include the full snapshot, including scratch and Judge notes.
- `/api/runs/:runId/workspace/:seatId` accepts a caller-selected seat ID and returns that seat's private notes. The current local-only HTTP boundary has Host/Origin/CSRF checks, but no caller-to-seat identity authorization. Seat ID validation is not caller authorization.

The app currently binds to `127.0.0.1`, so these findings do not establish public internet exposure. They do establish that private/public separation is not yet enforced inside the application API. Ordinary user views must be filtered; operator audit access must be explicit.

## 6. Projection contract

`ConversationalCouncilWorkspace` should expose:
- `schemaVersion`, `runId`, `cursor`, and `status`;
- root objective and immutable provider assignment metadata (without secrets);
- ordered public turns and public board contributions;
- ordered public user/Judge dialogue and handoff artifacts;
- validated public Judge decisions and confirmation state;
- safe lifecycle/status summaries and final report;
- provenance/history metadata with event IDs, sequence numbers, actor IDs, event types, and visibility labels, but no private event bodies.

Private seat workspace reads return the shared projection plus only that seat's private notes. Judge private context is a separate supervisory view. Operator audit reads return event metadata and explicitly authorized restricted details. Do not return every seat's private context merely because the client supplied a seat ID.

The projection is deterministic from RunStore events. It must not depend on current wall-clock time, provider availability, UI state, or model output after the event is committed. Projection `capturedAt` may be metadata, but it must not affect board content/version.

## 7. Recovery and legacy compatibility

New recovery flow:
1. Load the RunStore event history and fold canonical conversational state through the Blackboard adapter.
2. Read the latest versioned runtime checkpoint and verify its cursor is not ahead of committed event history.
3. Reconstruct transcript, public board, dialogue, Judge decisions, and private workspaces from canonical events.
4. Restore only ephemeral runtime mechanics from the checkpoint (pending scheduling state where still valid, counters, provider assignments, safe pause reason, etc.).
5. Resume in paused/observing mode; never resume an in-flight provider request automatically.

Legacy runs with full `LoopSnapshot` checkpoints remain recoverable through a compatibility path. New writes must not continue duplicating canonical public/private artifacts into checkpoint snapshots. Migration is forward-only; do not rewrite historical RunStore events in place.

Queued user input must be durably accepted before it is placed in an in-memory queue or used to interrupt a provider call. Recovery must not silently lose or replay the same accepted user input twice.

## 8. First vertical slice

Implement only after the contract is accepted and the in-flight worktree has been reviewed:

`start objective -> three independent openings -> canonical public turn projection -> Judge observation/decision -> pause/recovery -> same visible transcript after recovery`.

The three seats receive the same complete objective and authorized shared public context. Their cognitive orientations and dynamic profiles affect their reasoning lens, not their assigned problem scope. The Judge remains a distinct supervisory role, not a voting seat. Existing Wikipedia, Semantic Scholar, and Reddit research adapters remain untouched by this slice.

## 9. Acceptance tests

- Canonical IDs are used in persisted events; runtime aliases never leak into the contract.
- The three openings are independently generated against the same complete objective and appear in canonical order.
- Public workspace rebuild exactly matches committed turns/dialogue/report after restart.
- Seat-private notes are isolated by seat; Judge-private notes are separately classified.
- Public workspace, public snapshot, and public event stream never expose private note bodies, raw prompts, raw checkpoint snapshots, or restricted bid rationale.
- Authorized operator audit can inspect event provenance and causal references without making private working content public.
- Duplicate append is idempotent; stale expected cursor is rejected; replay is deterministic.
- User input is durably accepted before interrupt/handoff; recovery neither loses nor duplicates it.
- Judge decisions and handoffs preserve explicit confirmation requirements and never grant Forge execution authority.
- Legacy checkpoints remain recoverable; new checkpoints contain no duplicate canonical transcript/board/private notes.
- UI theatrical debate and user-facing Judge dialogue remain unchanged in behavior.
