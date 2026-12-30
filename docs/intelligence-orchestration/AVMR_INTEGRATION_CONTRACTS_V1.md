# AVMR Integration Contracts v1

## Scope and boundary

This document closes the pre-AVMR integration-contract milestone. It defines how AVMR will consume Voxis and CoE context without moving ownership of conversation, persona identity, Council deliberation, or canonical memory into the wrong subsystem.

This is an interface contract, not an AVMR implementation. No vector store, embedding model, memory writer, emotional inference, reflection worker, or autonomous retrieval path is introduced here.

## System authority

- Voxis remains authoritative for user-facing conversation, persona runtime, accepted turns, and session lifecycle.
- CoE remains authoritative for collaborative deliberation, Council run history, governed work orchestration, and its received session-event mirror.
- AVMR will own memory-domain indexing, retrieval, association, provenance, and consolidation decisions. It must not become the authority for raw conversation/session identity.
- Persona governance remains the authority for immutable core identity and permitted shaped-belief/interaction layers. Retrieved memories may inform behavior but cannot silently rewrite identity.

## Domain model

AVMR exposes six logical retrieval domains. They share a common envelope and provenance model, but retain domain-specific schemas and access policies.

| Domain | Purpose | Authority / write source |
|---|---|---|
| persona_identity | Stable persona identity, core attributes, governed belief/behavior layers | Voxis persona registry and approved governance changes |
| user_context | User-provided facts and durable preferences | Voxis-approved user context; source and consent metadata required |
| long_term_memory | Consolidated, durable experience records | AVMR consolidation pipeline, with source references |
| short_term_memory | Current session and recent interaction context | Voxis session/turn stream; expires under explicit retention policy |
| emotional_vectors | Observed/inferred affective state with confidence and time scope | Separate emotional interpretation subsystem; never treated as ground truth |
| contextual_memory | Associations among events, situations, entities, and prior memories | AVMR association pipeline, with traceable source edges |

## Common memory record envelope

Every stored record must carry:
- recordId, schemaVersion, domain, and recordType.
- sourceSystem, sourceRecordIds, and source event/turn references where available.
- createdAt, observedAt, and optional validFrom / validUntil.
- confidence plus confidenceBasis (observed, user_asserted, inferred, or derived).
- provenance sufficient to reconstruct why the record exists and which transformation produced it.
- sensitivityClass, retentionClass, and an explicit access policy.
- personaId and optional session/conversation reference; do not copy owner identifiers into CoE session metadata.

Records must distinguish observation, interpretation, belief, and inference. These are not interchangeable. Contradictory records should coexist with timestamps and provenance until an explicit reconciliation policy resolves them; ingestion must not silently overwrite history.

## Retrieval contract

A retrieval request must specify:
- requesting persona and authorized domains;
- current task/interaction context and source references;
- temporal window and recency preference;
- requested result count and token/size budget;
- minimum confidence and sensitivity/access constraints;
- whether results are advisory or eligible to influence a response.

A retrieval result must return ranked records with:
- relevance score and component explanation;
- confidence and confidence basis;
- provenance/source references;
- temporal validity and recency;
- domain and access decision;
- any conflicts, uncertainty, or missing context.

A vector similarity score alone is not a sufficient relevance decision. Domain policy, temporal fit, provenance, confidence, and persona access constraints must participate in ranking or filtering.

## Session-reactivity policy v1

The CoE session lifecycle mirror provides metadata-only signals. The deterministic policy in sessionReactivePolicy.ts classifies them as follows:

- conversation.session.created: context boundary becomes available; no autonomous work.
- conversation.session.activity: activity is observed; no per-turn Council wake-up or consolidation.
- conversation.session.expired: candidate boundary for deferred AVMR consolidation; no worker is started and no Council seat is awakened.

All decisions carry source event identity and sequence, use the session ID as a coalescing key, and exclude transcripts, prompts, user text, and memory payloads. The current policy is intentionally non-executing: the later AVMR implementation must define retention, consent, conflict handling, and consolidation contracts before activating work.

## Council interaction boundary

Council must not be awakened for ordinary session activity. If a future AVMR operation genuinely requires deliberation, it must create an explicit, auditable CoE work request with:
- a narrow objective and declared domain;
- references to approved memory records or event IDs, not raw transcripts by default;
- an idempotency/deduplication key;
- a bounded execution policy and expiry;
- an expected output contract;
- a clear return path to AVMR for human/governance review.

The session bridge itself does not create Council runs, seat work items, or provider calls.

## Required invariants

1. No implicit persona-core mutation from retrieval or reflection.
2. No inferred emotional state is stored as an observed fact.
3. Every memory write is provenance-linked and replay/audit capable.
4. Session activity does not trigger unbounded per-turn work.
5. Expiry is a candidate consolidation boundary, not automatic permission to retain content.
6. Retention and erasure policy must be resolved before persistent user-memory ingestion is enabled.
7. AVMR failure cannot block Voxis conversation or CoE Council operation.
8. Retrieval results are advisory unless an explicit consumer policy authorizes stronger influence.

## Deferred to AVMR implementation

- Concrete database/vector index and embedding strategy.
- Domain-specific schemas beyond the common envelope.
- Memory ingestion adapters and event-to-record transformations.
- Emotional-vector extraction and calibration.
- Consolidation/reflection workers and their approval gates.
- Retention, deletion, consent, and conflict-resolution implementation.
- Retrieval ranking, evaluation corpus, and regression thresholds.


## AVMR architecture continuation and CoE workload sequencing (2026-12-30)

The detailed AVMR architecture direction is maintained in the Voxis repository:

`X:\Voxis\docs\architecture\AVMR_PROTOCOL_DRIVEN_COGNITIVE_EXECUTION_ADDENDUM_V1.md`

That addendum is the canonical record for the protocol-driven AVMR design, deferred-first and concurrent-later execution modes, appraisal, dynamic memory lifecycle, curiosity/knowledge gaps, adaptive associative structure, consolidation versus maintenance, Shadow Work/Mirror/Council integration, persona interpretive agency, and the current implementation status. Do not recreate these foundations in CoE.

### CoE's future role

The user has selected completion of CoE as the immediate development focus, with the intention of later delegating bounded Voxis cognitive/AVMR workloads to CoE's orchestration infrastructure to reduce duplicated engineering effort.

This does not transfer domain authority:
- Voxis remains authoritative for persona runtime, identity, canonical turns, user-facing behavior, and applied persona state.
- AVMR remains the owner of Voxis memory-domain records and derived memory lifecycle.
- CoE remains authoritative for Council deliberation, CoE RunStore history, and its own governed orchestration/task execution.
- CoE may coordinate or execute explicitly authorized AVMR-related jobs through versioned task contracts, but must return results through the owning Voxis/AVMR validation and governance path.
- CoE must not become a shadow owner of persona memories or silently apply model/Council conclusions to persona identity or behavior.

Any future delegation must define task scope, input evidence references, output schema, provenance, authorization, resource budget, idempotency, cancellation, retry/recovery, and result acceptance. Existing VIP and session lifecycle integration are precedents to reuse; do not rebuild their protocol fundamentals.

### Sequencing guardrail

The immediate objective is to finish a usable CoE milestone with explicit acceptance criteria. AVMR remains preserved and parked, not abandoned. Once CoE is operational, choose one bounded Voxis workload as a delegation pilot, validate it end-to-end, and only then expand the handoff.

Do not let CoE completion become an indefinite prerequisite for every Voxis task. Keep a visible parked-work list and protect the current CoE completion target from unrelated architectural expansion.
