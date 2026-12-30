# Voxis Session Lifecycle Event Bridge v1

## Purpose
Provide CoE with a durable, privacy-minimized view of Voxis conversation session lifecycle without attaching unrelated session records to arbitrary Council runs.

## Authority boundary
- Voxis is authoritative for session identity, owner/persona scope, inactivity, and absolute expiry.
- CoE RunStore is authoritative for the received append-only event history.
- CoE does not decide whether a Voxis session is active or expire it.
- The event mirror does not contain Voxis owner IDs, user messages, transcripts, prompt content, memory content, or provider credentials.

## Event journal
RunStore persists session journals separately from Council run records in `data/runs/session-events/{sessionId}.json`. Each journal has its own monotonic sequence and durable atomic replacement. RunStore exposes idempotent append, replay paging, and session-event subscription.

Supported event types:
- `conversation.session.created`
- `conversation.session.activity`
- `conversation.session.expired`

Each event contains a UUID session ID, event ID, sequence, occurrence timestamp, persona ID, and session lifecycle timestamps. Activity events are emitted once per accepted turn and use the canonical turn ID as the delivery idempotency key. Expiry events include either `idle_timeout` or `absolute_lifetime`.

## Blackboard adapter
`RunStoreBlackboardAdapter.readSessionTimeline` returns ordered events and a session cursor. `readSessionSnapshot` folds the latest lifecycle event into active/expired state and exposes only the approved metadata fields. Local read endpoints are `GET /api/sessions/:sessionId/blackboard` and `GET /api/sessions/:sessionId/blackboard/events?afterSeq=...&limit=...`.

Session timelines are not collaboration-run event pages. They do not affect Council run sequence numbers, negotiation state, or seat work queues.

## Ingress
The local HTTP ingress is `POST /api/integrations/voxis/session-events`. It requires a Bearer token configured as `COE_VOXIS_SESSION_EVENTS_TOKEN`. The token is compared in constant time. Browser-origin/CSRF checks are not used for this server-to-server route; the bearer credential is mandatory. The app remains bound to loopback.

## Delivery guarantees
Voxis owns a durable transactional outbox and retries delivery. CoE appends before acknowledging. Delivery is at-least-once; the idempotency key makes retries safe. CoE returns a duplicate receipt when the same key and event digest are received again and rejects reuse of a key for different content.

## Reactive policy boundary
The ingress evaluates each accepted lifecycle event through sessionReactivePolicy.ts and returns a deterministic, metadata-only reaction decision referencing the committed event ID and sequence. Creation makes context available; activity is observed without scheduling work; expiry is classified as a deferred AVMR consolidation candidate. No decision currently wakes Council or AVMR, creates a seat work item, or starts a worker. Repeated activity is associated with the session coalescing key rather than triggering per-turn work.

## Deferred
- Durable AVMR work execution, consolidation, and retention/erasure coordination remain unimplemented.
- No automatic Council wake-up or reactive work item is created from session events.
- No user-specific owner identifier is replicated into CoE.
