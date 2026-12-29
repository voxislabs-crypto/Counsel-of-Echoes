# CoE Operational Event Integration Plan

Status: Design plan; global operational event integration is not yet implemented.
Scope: Unify observability across Council runs, conversations, Blackboard, research, engineering collaboration, Forge, provider health, and orchestration without replacing the RunStore as the authoritative append-only history for Council runs.

## 1. Design principles

1. RunStore remains authoritative for Council run records and their ordered, durable event histories.
2. The operational feed is a normalized, queryable projection over domain events. It is not a second source of truth and must be rebuildable.
3. Domain owners publish events through explicit adapters. The feed must not reach into service internals or infer activity from UI polling.
4. Preserve domain boundaries: a conversation event is not a deliberation event; a proposal is not an approved work item; a candidate patch is not an applied patch; Forge execution remains separately authorized.
5. Event delivery is at-least-once. Every event has a stable event ID, source identity, timestamp, schema version, and deduplication behavior.
6. Missing or unavailable event sources must be reported as partial coverage, not represented as a healthy complete stream.
7. No credentials, raw secrets, full prompts, private seat notes, or unredacted user content are emitted to the shared operational feed.

## 2. Target architecture

- Domain sources: RunStore, ConversationStore/ConversationService, Blackboard projection, ImprovementRegistry, research adapters, EngineeringCollaborationService, Forge bridge, provider registry, and orchestration scheduler.
- Domain adapters: translate source-specific events into a versioned OperationalEvent envelope. Adapters preserve original source IDs and domain references.
- Operational event journal: append-only, local durable journal with idempotent writes. It stores normalized event envelopes and ingestion metadata, not authoritative domain state.
- Projection/read model: rebuildable indexes for recent activity, filters, counts, source health, and timeline queries.
- Delivery: WebSocket subscriptions for live events plus cursor-based REST replay. The WebSocket is a notification channel; REST replay is the recovery mechanism.
- UI: Activity view consumes the operational feed, displays source coverage/connection state, and supports filtering by source, run, conversation, project, event type, and time.

## 3. Canonical envelope (v1)

Required fields:
- schemaVersion: 1
- eventId: stable source event ID or deterministic adapter ID
- eventType: namespaced domain event type
- occurredAt: source occurrence timestamp (ISO 8601)
- recordedAt: journal ingestion timestamp (ISO 8601)
- source: { domain, service, instanceId }
- subject: { kind, id, optional revision }
- correlation: { optional runId, conversationId, projectId, sessionId, parentEventId, causationId }
- actor: { kind, optional actorId, optional seatId }
- visibility: public_operational | restricted_operator
- payload: schema-validated, domain-specific, redacted object

Envelope metadata must be sufficient to correlate activity without copying sensitive content. Unknown event types are retained only when their envelope passes baseline validation and are labeled unclassified; they must not trigger actions.

## 4. Initial event families

- council.run.* — run created, started, completed, failed, cancelled; source remains RunStore.
- council.seat.* — seat started, proposal completed, critique completed, synthesis completed, seat failed.
- conversation.* — thread created, message accepted, route decided, response completed, deliberation offered/confirmed/declined, run linked.
- blackboard.* — snapshot published/rebuilt, contribution published, evidence attached, challenge/rebuttal recorded, negotiation version advanced, private workspace updated (restricted metadata only; never private note body).
- improvement.* — finding created, lifecycle transitioned, evidence/staleness updated.
- research.* — gather started/completed/failed, adapter outcome, source packet count and source kinds; no raw prompt or unrestricted excerpt in operational payload.
- engineering.* — scope proposed/approved/rejected/expired, snapshot captured, loop/seat started/completed/failed, finding recorded, candidate patch created, cross-review completed.
- forge.* — packet prepared, approval requested/granted/denied, execution started/completed/failed, verification completed. Approval and execution are distinct events.
- provider.* — connection test started/completed/failed, provider enabled/disabled, model catalog refreshed; never include credentials or credential-bearing endpoints.
- orchestration.* — work queued/leased/completed/failed/cancelled/superseded, scheduler wake/reconcile, dedupe decisions.

## 5. Delivery, replay, and consistency

- Each source adapter tracks a durable source cursor or uses stable source event IDs for deduplication.
- Journal append is idempotent on (source.domain, source.service, eventId).
- WebSocket messages include journal sequence and event ID. Clients reconnect with the last acknowledged cursor.
- REST replay accepts afterCursor and bounded limit, returns nextCursor, headCursor, and hasMore.
- On reconnect, the client replays missed events before treating the live stream as caught up.
- Events are committed to the journal before live notification.
- A subscriber failure cannot roll back a committed event.
- Projection rebuild is deterministic from the journal and can be run independently.
- Source health reports last event time, last successful poll/heartbeat where applicable, lag, and explicit unavailable/error states.

## 6. Security and data boundaries

- Bind the service to localhost while it remains single-user and unauthenticated.
- Apply existing local Host, Origin, and CSRF checks to all mutating routes.
- Validate every event against source-specific schemas; reject malformed payloads and over-sized events.
- Redact secrets, access tokens, credentials, private workspace contents, full prompts, and unnecessary personal data before journaling.
- Enforce visibility at the API and subscription layer; UI hiding alone is not authorization.
- Operational events are observational. They cannot invoke Forge, mutate Blackboard state, change provider configuration, or advance an Improvement Registry lifecycle.
- Any future remote/federated access requires authentication, authorization, tenant boundaries, retention policy, and audit review before implementation.

## 7. Implementation sequence

1. Inventory current emitters and define source ownership, stable IDs, and event schemas.
2. Implement the envelope package, schema validation, redaction helpers, and contract tests.
3. Implement the durable journal with idempotent append, cursor replay, retention controls, and recovery tests.
4. Add adapters in this order: RunStore, ConversationService, Blackboard/ImprovementRegistry, research, engineering collaboration, Forge, provider registry, orchestration.
5. Add source health and coverage reporting; distinguish connected transport from complete source coverage.
6. Add REST replay and WebSocket notification delivery with reconnect/replay semantics.
7. Replace Activity's run-only aggregation with the operational projection while retaining direct run drill-down into RunStore.
8. Run failure-injection, restart, duplicate-delivery, redaction, authorization, and UI reconnection tests.

## 8. Acceptance criteria

- A server restart does not lose operational history or create duplicate events.
- Every event can be traced to its domain source and, where relevant, a run/conversation/project.
- Replaying from any valid cursor yields a complete ordered sequence with no gaps or duplicates from the journal.
- WebSocket disconnect/reconnect recovers missed events through REST replay.
- Activity never reports global coverage as healthy when a required source is unavailable or unregistered.
- Private seat notes, secrets, full prompts, and credential material are absent from operational event payloads.
- Operational event ingestion cannot cause domain mutations or execution.
- RunStore remains the canonical run history and Blackboard remains a rebuildable projection over its source events.
