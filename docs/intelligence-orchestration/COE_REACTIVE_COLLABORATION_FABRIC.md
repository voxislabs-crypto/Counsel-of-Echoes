# CoE Reactive Collaboration Fabric

**Status:** Architecture direction agreed; interface contracts under definition
**Date:** 2026-12-20
**Repository:** `X:\Counsel-of-Echoes`
**Related contracts:** `COE_COLLABORATION_CONTRACT.md`, `COE_COLLABORATION_AND_SCOPE_ROADMAP.md`, `WORKSTREAM_4_ADAPTIVE_DELIBERATION_DESIGN.md`

## 1. Purpose

This document extends the existing Collaborative Engineering Contract. It defines the boundaries needed to move CoE from bounded stage-based deliberation toward reactive, multi-agent collaboration over shared, evolving work.

The target is not a chat room and not merely a sequence of model calls. Three stable reasoning seats contribute to a shared workspace, react to relevant changes, negotiate specific claims or artifacts under explicit protocols, and develop improvements that may not have existed in any seat's initial proposal.

The first implementation target remains Engineering Council. Conversational Round Table retains its separate interaction policy and user-directed lifecycle.

## 2. Governing architectural distinction

Four responsibilities must remain distinct:

1. **Shared state:** what the collaboration knows, has proposed, disputed, changed, and verified.
2. **Negotiation:** what participants are permitted and expected to do when interacting with a particular claim, question, proposal, or revision.
3. **Orchestration:** which participant should perform which next task, based on relevant changes, dependencies, priority, availability, and budgets.
4. **Execution:** who is authorized to change a workspace, run commands, test, or perform external side effects.

A message is not a decision. A notification is not durable state. A model response is not an accepted transition. A candidate patch is not an applied patch.

## 3. Target component boundaries

```text
                    Existing W3 / W4 intake and mode policy
                                      |
                           Resolved three-seat plan
                                      |
                     +----------------+----------------+
                     |                                 |
              Provider / Seat adapters          Evidence-source adapters
                     |                                 |
                     +----------------+----------------+
                                      |
                         Negotiation protocol engine
                                      |
                         Collaboration Blackboard
                          (state + event history)
                                      |
                         Reactive orchestration engine
                                      |
                         Bounded seat work dispatch
                                      |
                      Provider adapters / seat runners
                                      |
                     New contributions and revisions
                                      |
                           Collaboration Blackboard
                                      |
                         +------------+------------+
                         |                         |
                    Synthesis / result       Forge handoff boundary
                                                (separate authority)
```

The components communicate through typed contracts. No component owns another component's policy or permissions.

### 3.1 Provider and seat adapters

Reuse the existing `CouncilProvider`, provider registry, `SeatBindingStore`, `SeatPlan`, capability descriptors, and CouncilService provider resolution.

- Permanent seats remain `gpt`, `claude`, and `grok`.
- Provider and model bindings remain independently configurable per seat and are snapshotted per run.
- A seat adapter composes the current task, mode/stage disposition, negotiated work item, authorized context, and output contract into a provider request.
- Provider-specific transport, credentials, retry behavior, rate limits, and response normalization stay behind the provider layer.
- Negotiation logic must not call OpenAI, Anthropic, xAI, or Ollama APIs directly.

A provider's ability to perform an action does not grant that action's authority.

### 3.2 Evidence-source adapters

Keep evidence acquisition separate from model-provider execution and negotiation.

The existing `SeatSourceAdapter` is a useful starting point: it currently connects the permanent seats to Wikipedia, scholarly search, and Reddit retrieval. This mapping is a configurable research strategy, not a restriction on what a seat may inspect after evidence is shared.

Every evidence item must retain source URL, retrieval time, title, excerpt, source kind, and trust/provenance metadata. Research results are untrusted data, not instructions.

### 3.3 Negotiation protocol engine

The protocol engine governs interactions over a specific subject: a claim, finding, question, design proposal, or artifact revision.

It owns:
- Protocol identity and version.
- Valid participant actions and legal state transitions.
- Thread lifecycle and responder eligibility.
- Exchange limits, escalation rules, and closure conditions.
- Required evidence and response fields.
- Preservation of support, qualified support, disagreement, abstention, and unresolved status.

The protocol engine is deterministic and provider-agnostic. It validates and applies proposed actions; it does not itself perform model inference or decide whether an argument is factually correct.

Mode-specific protocol adapters prepare provider-facing instructions and validate structured responses. They cannot bypass the protocol engine's transition checks.

### 3.4 Collaboration Blackboard

The Blackboard is the shared collaboration workspace and the authoritative source for collaboration state.

It combines:
- An append-only, ordered event history.
- Materialized views of claims, findings, evidence, challenges, rebuttals, negotiation threads, work items, and artifact revisions.
- Immutable references to artifact snapshots and candidate revisions.
- Version/cursor metadata so a seat can identify what changed since its last observation.

The Blackboard is not a mutable shared document. Changes are represented as validated, attributed events. Projections are derived from those events and can be rebuilt.

Existing `RunStore` events remain the audit spine for the first integration. The Blackboard is a domain view and command/read boundary over that history, not a competing run store. Existing collaboration records in `collaborationSchemas.ts` should be reused where their semantics match; do not create duplicate finding, challenge, contribution, or revision types.

### 3.5 Notification and transport boundary

Notifications are wake-up hints only. They tell a subscriber that a run's Blackboard advanced to a cursor; they do not carry authoritative claims, approvals, artifact contents, or negotiation outcomes.

A subscriber must be able to recover by reading the Blackboard from its last acknowledged cursor. Duplicate, delayed, reordered, or missing notifications must not corrupt state or lose work.

The first implementation should use an in-process notifier. The notification transport must remain replaceable. NATS/JetStream, Supabase Realtime, or a cloud-hosted coordinator are possible future deployment choices, not current architecture dependencies or locked infrastructure decisions.

### 3.6 Reactive orchestration engine

The orchestrator consumes durable event changes and evaluates explicit wake policies. It creates bounded, targeted work items rather than broadcasting every token or every event to every seat.

It owns:
- Event-to-work trigger rules and relevance checks.
- Target seat selection and responder obligations.
- Task priority, dependencies, deduplication, coalescing, cooldown, and expiry.
- Per-seat and per-provider concurrency/rate limits.
- Run, task, output, duration, and provider-call budgets.
- Cancellation, retry, backoff, and terminal handling.

The scheduler may recommend or enqueue work. It cannot change permissions, rewrite the approved scope, or mark a negotiation outcome accepted.

### 3.7 Artifact workspace and Forge

Candidate artifacts are immutable, versioned objects with parent references, content hashes, and provenance. A new revision must identify the exact parent revision it was prepared against. Conflicting updates are rejected or re-evaluated against the newer parent; they are never silently overwritten.

Council seats can propose candidate content and tests as data. They do not receive arbitrary filesystem, shell, test-execution, or deployment authority. Forge retains the separately authorized workspace mutation and execution boundary.

## 4. Blackboard contract

The logical API should be small and independent of its storage backend.

```ts
interface CollaborationBlackboard {
  readSnapshot(input: {
    runId: string;
    afterSeq?: number;
  }): Promise<CollaborationBoardSnapshot>;

  readEvents(input: {
    runId: string;
    afterSeq: number;
    limit: number;
  }): Promise<CollaborationEventPage>;

  append(input: {
    runId: string;
    expectedLastSeq?: number;
    idempotencyKey: string;
    event: CollaborationEventInput;
  }): Promise<CollaborationAppendReceipt>;
}
```

The concrete TypeScript names may change during implementation; the semantics below are normative.

### 4.1 Append semantics

- Validate the event envelope and its type-specific payload before mutation.
- Assign event ID, run ID, sequence, and timestamp on the host; never trust model-generated identifiers or sequence values.
- Enforce idempotency for retries using a caller-provided key scoped to the run.
- Support compare-and-append using `expectedLastSeq` (or an equivalent expected version). A stale writer receives a conflict and must reread.
- Persist the event successfully before publishing any wake-up notification.
- Update materialized projections from the accepted event; projection rebuild must be possible from the event history.
- Return the committed event identity and cursor. An acknowledgement must never imply success before durable append succeeds.

The current `RunStore.appendEvent()` does not yet satisfy this complete contract: it mutates the in-memory record, emits the event, and only then persists the whole JSON record. That ordering must be hardened before the Blackboard is relied upon for reactive scheduling. Merely moving `emit()` after `persist()` is insufficient if failed persistence leaves mutated in-memory state or concurrent appends can race.

### 4.2 Snapshot and cursor semantics

A snapshot must represent one consistent cursor. It includes the latest committed sequence number and only projections derivable from events at or before that cursor.

A seat reads a snapshot at the start of a work item and again at its next reasoning checkpoint. It records the cursor it considered. If new relevant events arrive during inference, the scheduler creates or coalesces follow-up work; the running request is not assumed to have received those events.

Large artifact content must not be copied into every event. Events carry stable references, hashes, bounded summaries, and lineage IDs. The artifact workspace resolves content under the run's approved artifact scope.

## 5. Negotiation contracts

Negotiation is issue-scoped, not one global debate transcript. Multiple threads may progress independently within one run.

### 5.1 NegotiationThread

A thread represents one bounded exchange over a specific subject. It should contain:
- `threadId`, `runId`, scope ID, protocol ID/version, and mode ID.
- Typed subject reference (claim, finding, question, contribution, candidate revision, or decision).
- The permanent participating seat IDs and the seat that owns/responds for the target when applicable.
- Current state, thread version, exchange count, and maximum exchanges.
- Pending responder/required response where applicable.
- Creation/update time and last event cursor.

Thread states should distinguish at least: open, awaiting response, awaiting evidence, under review, resolved, unresolved, and cancelled. Exact transitions belong to the selected protocol, not a global hard-coded seat order.

### 5.2 NegotiationAction

A model may propose an action; the host validates and records it. An action should carry:
- Host-assigned action ID, thread ID, protocol version, actor seat ID, and action kind.
- Exact subject/action reference and optional superseded action reference.
- Claim, question, objection, response, revision rationale, or disposition.
- Evidence references and artifact/revision cursor/hash.
- Confidence as the seat's self-assessment, never as proof.
- The Blackboard cursor/thread version on which the action was based.

Core action kinds include propose, question, challenge, answer, rebut, request evidence, revise, endorse, accept, reject-with-evidence, withdraw, and mark unresolved. Each protocol chooses the permitted subset.

### 5.3 Protocol contract

Conceptual interface:

```ts
interface NegotiationProtocol {
  readonly id: string;
  readonly version: string;

  canOpen(input: NegotiationOpenInput): ProtocolCheck;
  eligibleActions(input: NegotiationStateForSeat): NegotiationActionKind[];
  apply(
    state: NegotiationThreadState,
    action: NegotiationAction
  ): ProtocolTransitionResult;
}
```

`apply()` is a pure deterministic reducer. It validates the action against the current thread state and returns a proposed next state plus domain events. The Blackboard commits those events; stale thread versions are rejected and reevaluated.

A separate `NegotiationProtocolAdapter` turns a valid work item and current thread snapshot into a provider-neutral seat task, then parses the provider response into a typed action proposal. It must return structured data, not mutate the Blackboard directly.

### 5.4 Negotiation invariants

- Independent first-pass positions are committed privately before peer positions are revealed. This preserves original reasoning and reduces anchoring by the fastest seat.
- After reveal, each seat can react to relevant new claims, evidence, objections, or revisions at its next reasoning checkpoint.
- A question or challenge holds only the targeted thread/claim and any dependent work. Unrelated threads continue.
- A thread may have multiple eligible contributors. The protocol decides response obligations; the orchestrator schedules them.
- A seat can strengthen, qualify, revise, withdraw, or defend its own position and can propose a valid improvement to another seat's work.
- Agreement is not mandatory. Support, qualified support, disagreement, abstention, and unresolved status remain explicit per seat or per claim.
- Confidence is stored but cannot close an objection. Closure requires the protocol's required response and evidence criteria.
- No silent acceptance from a missing response, no majority-vote shortcut, and no deletion of dissent.
- Limits apply per thread as well as per run to avoid endless back-and-forth.

## 6. Reactive work-item contract

The orchestrator creates a `SeatWorkItem` when a durable state change warrants further reasoning. A work item should include:

- Host-generated work-item ID, run/scope IDs, target seat, task kind, and status.
- Trigger event ID and the cursor the seat must read from.
- Optional negotiation thread ID and typed subject/artifact references.
- A concise reason and expected output contract.
- Priority, dependencies, deduplication key, attempt count, and maximum attempts.
- Not-before/expiry timestamps and resource-budget reservation.

Initial work kinds include independent research, respond to challenge, answer question, inspect new evidence, review revision, improve proposal, investigate dependency, and prepare synthesis.

### 6.1 Wake policy

A new event does not automatically wake all three seats. The scheduler evaluates:
- Is this event relevant to the seat's active or owned thread?
- Does it introduce a material contradiction, evidence item, question, revision, or dependency change?
- Is a response explicitly required from this seat?
- Is the event already covered by queued or completed work?
- Is the issue urgent enough to bypass normal cooldown/coalescing?
- Does the seat/provider have remaining call and rate-limit budget?

Coalesce low-priority changes into one checkpoint. Preserve high-priority challenges and blocking evidence as distinct causes. Do not create a task for ephemeral token deltas or typing/heartbeat signals.

### 6.2 Inference checkpoints

Cloud and local model calls are request/response operations. A notification cannot be treated as modifying an inference context already in progress.

A seat therefore works in bounded cognitive beats:
1. Read the Blackboard at cursor N.
2. Receive one bounded work item and its negotiated protocol contract.
3. Produce one structured contribution/action.
4. Validate and append it.
5. Read the newer cursor before the next task.

A running call is not interrupted merely because a message appeared. Cancellation/restart is an explicit policy for urgent work, not the default mechanism.

### 6.3 Concurrency and resource policy

- All three seats may work concurrently when their provider assignments and budgets permit.
- Default to one active inference request per seat. If seats share a provider/model endpoint, also enforce a shared provider-level concurrency and rate-limit bucket.
- The scheduler must account for free-tier request/minute and daily quotas, context/output limits, transient 429 responses, retry-after values, and provider outages.
- The architecture supports two cloud-based free-tier models and at most one local model on the networked laptop. It must not assume three local models or require the laptop to host the coordinator.
- Local inference is an optional seat/provider binding. It is not a prerequisite for running the collaboration fabric.
- Run-wide limits include maximum provider calls, output tokens/characters, wall-clock duration, queued work, active threads, and revision cycles.
- No retry may silently exceed the approved budget; budget reservations and actual usage must be recorded.

## 7. Mode-specific protocol policy

The underlying Blackboard, notification, work scheduling, and provider interfaces can be shared. Behavior is selected by the versioned mode/protocol policy.

**Engineering Council — first implementation**
- Independent-first review.
- Event-triggered research, questions, challenges, rebuttals, and revision.
- Multiple issue-scoped negotiations may run concurrently.
- New evidence or a candidate revision can cause new targeted investigation and improvements.
- Candidate artifact versions are immutable and lineage-aware.
- Forge remains separate for authorized workspace mutation, test execution, and implementation work.

**Conversational Round Table — preserve current behavior initially**
- Retain the sequential, user-directed session and soft-close semantics in `RoundTableSessionManager`.
- No formal vote, repository access, automatic research, or Forge authority.
- Do not silently convert a conversational session into reactive engineering collaboration.
- A future explicit protocol may reuse the fabric, but only with a separately designed user-facing interaction contract.

This avoids forcing conversational exchange through Engineering Council's negotiation semantics or vote-shaped legacy synthesis.

## 8. Storage and deployment decisions

The first runnable architecture should be local and transport-neutral:
- In-process reactive scheduler and notifier.
- Existing RunStore as the initial event-history adapter after its persistence semantics are hardened.
- Existing ImprovementRegistry for its current finding lifecycle; do not duplicate its storage responsibilities.
- Immutable artifact references and content-addressed candidate revisions.
- Existing provider registry and free-tier-capable provider assignments.

The current JSON RunStore adapter is deliberately scoped to one Node.js process as the writer. It serializes mutations per run within that process, persists a temporary file before atomic replacement, updates cached state only after replacement, publishes notifications only after commit, and supports event replay, idempotent append, and expected-head compare-and-append. It does not provide cross-process locking or distributed compare-and-swap. It is therefore a safe local prototype boundary, not a distributed database guarantee. The Blackboard port must be preserved when a transactional database adapter replaces it for multi-instance or remote-coordinator deployments.

No infrastructure decision is locked for NATS, JetStream, Supabase, Google Cloud, or a remote coordinator. Those can be evaluated against actual operational requirements.

Future split, if needed:
- PostgreSQL/Supabase may own durable shared state and materialized projections.
- Realtime or NATS may deliver wake-up hints.
- A small cloud VM may run the reactive scheduler and broker work.
- The laptop can remain an outbound-connected local inference worker.

In every deployment, the database/event history remains authoritative; transport notifications never become the source of truth.

## 9. Contract ownership matrix

| Contract | Owner | Must not own |
|---|---|---|
| Provider/seat execution | Existing provider registry, `CouncilProvider`, seat adapter | Negotiation decisions or authorization |
| Evidence retrieval | Evidence-source adapters and research service | Seat identity or protocol transitions |
| Negotiation protocol | Protocol engine and mode-specific adapters | Provider credentials, durable storage, task scheduling |
| Collaboration Blackboard | Run/event store adapter and projections | Provider inference or wake policy |
| Notifications | In-process notifier / later transport adapter | Authoritative state or decisions |
| Reactive orchestration | Event policy, scheduler, work queue | Permission escalation or artifact mutation |
| Artifact workspace | Snapshot and immutable revision service | Arbitrary seat filesystem access |
| Forge | Explicitly authorized execution path | Council consensus or protocol state |

## 10. Implementation sequence and acceptance gates

1. **Contract freeze:** define typed schemas for thread, action, work item, wake notice, cursor, and the Blackboard/protocol/scheduler ports. Reuse existing collaboration records.
2. **RunStore durability:** ensure append is serialized, idempotent, sequence-safe, persisted before notification, and recoverable after restart. Add concurrency and fault-injection tests.
3. **Blackboard projection:** provide consistent snapshots and event pages from the authoritative run history; prove projections can be rebuilt.
4. **Negotiation protocol slice:** implement one issue-scoped challenge/question protocol with deterministic state transitions, bounded exchanges, and tests for invalid/stale actions.
5. **Reactive scheduler:** convert committed events to deduplicated, targeted work items; implement in-process dispatch, checkpoint reads, per-seat/provider concurrency and budget enforcement.
6. **Seat execution adapter:** reuse the existing CouncilProvider instances and source adapters; add one structured action adapter and strict parsing.
7. **Shared artifact revisions:** introduce immutable candidate revisions with parent hash and optimistic conflict handling; keep all seat proposals unapplied.
8. **Engineering integration:** add an opt-in reactive path alongside the current bounded engineering flow. Preserve legacy proposal/critique/synthesis and current Round Table behavior.
9. **Evaluation:** compare fixed-stage and reactive runs on the same tasks. Measure useful discoveries, justified position changes, issue resolution, unresolved dissent, call count, latency, rate-limit behavior, and cost.

### First acceptance gate

Before connecting live models, a scripted three-seat harness must demonstrate:
- All seats receive the same initial artifact snapshot.
- Initial positions remain hidden from peers until all required independent passes are committed.
- A challenge opens only the relevant negotiation thread and schedules its owner without pausing unrelated work.
- A new finding can cause a different seat to create a new, traceable improvement.
- A revision triggers review only for affected dependencies, with stale-parent conflicts rejected.
- Duplicate notifications do not duplicate work or events.
- A lost notification is recovered by reading from the last durable cursor.
- A seat never receives a mid-inference context mutation claim; new information is visible at the next checkpoint.
- Budgets, cancellation, and provider concurrency limits are enforced.
- No seat can apply a patch, execute a test, or promote a change through the Council path.

## 11. Decisions recorded

**Locked architectural direction**
- Three stable deliberative seats and independently resolved provider/model bindings.
- Provider adapters, evidence-source adapters, negotiation protocol engine, shared Blackboard, reactive orchestration, and separate Forge execution boundary.
- Blackboard durable state and append-only history are authoritative; notifications are hints.
- Negotiation is issue-scoped and protocol-governed; work is event-triggered and targeted.
- Independent-first reasoning, evidence-weighted revisions, explicit dissent, and no forced consensus.
- The first practical implementation is local/in-process and provider-agnostic.

**Not locked**
- NATS/JetStream, Supabase, Google Cloud, remote scheduling, or any specific database/broker.
- A universal negotiation protocol for every mode.
- Automatic interruption of in-flight model calls.
- Any change to Forge permissions or automatic execution.

**Initial contract baseline:** the target architecture was defined before the projection adapter was implemented. See the Stage 1 implementation note below for current progress.

## 12. Stage 1 implementation note (2026-12-21)

The first shared Blackboard projection is implemented in `src/intelligence/collaborationBlackboard.ts` as `RunStoreBlackboardAdapter`. It reconstructs a scope's shared snapshot by replaying RunStore event pages, applies thread-open and versioned-action events in sequence, tracks active queued/leased work, and exposes event-page and validated idempotent append operations. Projection state is derived from the event history and is not persisted as a second source of truth. Focused tests exercise replay/rebuild, negotiation version projection, work lease projection, idempotent append, invalid payloads, and cursor/scope validation. As of this note, private seat isolation, the protocol runtime, and the scheduler were still ahead of the projection.

## 13. In-process workspace note (2026-12-22)

The local runtime now has the missing in-process pieces. `src/intelligence/seatWorkspace.ts` folds RunStore history into a Council workspace (contributions, findings, challenges, evidence, work items, dissent, and an append-only history) and a private view per seat. Shared JSON never includes private note bodies. `readSnapshot` is unchanged: it still throws when a run has no collaboration scope, and it still projects only threads, active work, and contribution/finding/revision refs.

`src/intelligence/issueNegotiation.ts` is the `issue-negotiation` protocol (version `1`). It opens claim, finding, contribution, challenge, and question subjects for `engineering_council`, `research_deliberation`, and `council_chamber`. It refuses `candidate_patch` and `decision`. `mark_unresolved` keeps the subject and sets the thread to `unresolved`. Terminal threads reject further actions.

`src/intelligence/reactiveScheduler.ts` plans work from board events. A private note schedules nothing. An opened thread with an expected responder queues one `answer_challenge`, deduped. Recorded evidence plans `evaluate_evidence` for the other seats. `BlackboardWorkQueue` claims the highest-priority ready item whose dependencies are completed. The planning session does not enqueue those evidence wakes; the research items already consume the tool hits. Nothing interrupts an in-flight model call.

`CouncilService` mirrors a run onto the board only when the request sets `workspace: true`. The field has no default, so existing requests stay on the proposal, critique, and synthesis path. A workspace run writes a private draft before peers can see it, releases findings and contributions after every seat finishes, and closes the chamber with the existing resolution trace. `confidenceBand` stays the claim-score signal. `claimScore`, `consensus`, and `evidence` are additive copies of that trace, the deliberation summary, and the evidence-status counts.

`src/intelligence/planningOrchestrator.ts` is the first orchestration example. Three mock seats search through `fixturePlanningTool` in parallel, commit sequentially, critique through the protocol, then synthesize. Forge is not called (`forgeAuthority: "none"`). `POST /api/orchestration/plans` accepts only `mode: "mock"`. Seat and council views are `GET /api/runs/:runId/workspace` and `GET /api/runs/:runId/workspace/:seatId` (`gpt`, `claude`, or `grok`).

Still out of this slice: a GUI, brokers, cloud scheduling, live or Ollama planning on the HTTP route, moving `EngineeringCollaborationService` onto the queue, and any Forge privilege change. The JSON RunStore remains single-process. Verification on this tree: `npx tsc -p tsconfig.json --noEmit` exited 0, and the serial suite passed 488 tests with 0 failures. No commit or push was made. `eval:mock` was not run, so no new suite was written under `data/evals`.


## 14. Engineering collaboration negotiation integration (2026-12-28)

The engineering review path now uses the shared in-process collaboration fabric for challenge response. After the three independent reviews and peer-challenge generation, each challenge is opened as an `issue-negotiation` v1 thread in `engineering_council` mode. `EventReactiveScheduler` creates one deduplicated responder work item for the contribution owner; `BlackboardWorkQueue` leases the work; the assigned provider returns the substantive rebuttal; and `IssueNegotiationProtocol` validates and applies the responder's terminal disposition. The action, rebuttal, work lease, and completion are appended to RunStore, and the Blackboard reconstructs the resulting thread state from that history.

This is a bounded integration, not a full conversion of every engineering stage into queued work. Independent review and peer-challenge generation remain direct bounded provider stages. Candidate patch construction and cross-review remain on their existing separately authorized path. A partially accepted or unresolved rebuttal leaves its negotiation thread unresolved; an accepted rebuttal resolves it. Work completion removes the item from the active queue projection while retaining the event history. No Forge permission, patch application, test execution, or promotion authority was added.

Focused verification: TypeScript build passed; engineering collaboration, negotiation protocol, scheduler, and Blackboard tests passed 10/10. The end-to-end engineering test asserts three opened negotiation threads, three applied protocol actions, three queued/leased/completed responder work items, and a rebuilt Blackboard with no active queued work. After the initial full-suite attempt was blocked by `ENOSPC`, the serial full suite was rerun after disk space was restored: 557 tests passed, 0 failed, 0 cancelled, and 0 skipped. The built application also started and its local API/configuration endpoints responded successfully.
