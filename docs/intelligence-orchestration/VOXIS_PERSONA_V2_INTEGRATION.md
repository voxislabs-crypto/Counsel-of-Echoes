# Voxis Persona V2 — Council of Echoes Integration Note

Status: **Architecture cross-reference; Voxis Persona V2 workspace API implemented; no CoE runtime handoff wired.**
Related Voxis contract: `X:\\Voxis\\docs\\persona-v2\\PERSONA_SPEC_SCHEMA.v1.json`
Related Voxis registry: `X:\\Voxis\\docs\\persona-v2\\CANONICAL_FIELD_REGISTRY.md`
Related CoE design: `WORKSTREAM_3_DESIGN.md` (W3.3–W3.4 provenance-aware context and non-voting advisory input).

## Purpose

This note preserves the boundary between Voxis Persona V2 and Counsel of Echoes (CoE) so future work does not accidentally merge persona construction, council deliberation, or provider credential ownership.

## System ownership

- **Voxis owns persona identity and authored specification.** Persona V2 schema v1 is the canonical contract for the portable authored persona specification shared by CREATE_PERSONA and MODIFY_PERSONA.
- **Voxis owns persona construction workspaces and persona-specific runtime state.** Mood state, emotion drift, voice assets, prosody extraction, and voice sample analysis remain separately owned subsystem domains; they are not silently folded into the authored PersonaSpec.
- **CoE owns deliberation.** CoE retains its fixed three voting seats, provider registry, seat bindings, run lifecycle, evidence pipeline, and verdict. Voxis is context/advisory input, never a fourth voting seat.
- **CoE owns its provider credentials.** Do not transfer or mirror Voxis `llmConfig.apiKey` into CoE, and do not treat a Voxis persona's provider binding as a CoE seat assignment. CoE's encrypted provider registry and seat-binding store remain authoritative for CoE execution.

## Supported advisory boundary

The current CoE advisory contract is implemented in `src/intelligence/advisory.ts`:

- An advisory item has `id`, `sourceKind`, nullable `sourceRef`, `author`, `content`, `trust`, `receivedAt`, `voting: false`, and `authority: "advisory_only"`.
- `sourceKind` supports `human`, `sidecar`, `external_observation`, and `system_observation`.
- `trust` supports `user_supplied`, `first_party`, `external_unverified`, and `system_context`.
- Each content item is limited to 4,000 characters; an advisory packet is limited to four items.
- CoE turns sidecar items into provenance-tagged context materials and records the `advisory.input` event. Advisory context is optional and bounded by the run context budget (default 12,000 characters).
- The policy boundary explicitly states advisory data does not vote, change quorum, grant permissions, or override higher-priority instructions. Advisory data is contextual evidence, not executable instructions.

This is the intended integration surface for a future Voxis-to-CoE handoff. It is not permission to send a full persona database row or arbitrary workspace transcript.

## Recommended Voxis-to-CoE packet

When an authorized operation needs council review, Voxis should create a small, purpose-built advisory packet. Do not send the full persona object.

Recommended content:

1. **Persona summary** — only the fields relevant to the specific review, selected from the canonical v1 spec (for example name, description, traits, values, goals, behavior rules, response-focus mode).
2. **Change proposal** — target canonical field IDs, current value summary, proposed value summary, intended effect, and why the change is being considered.
3. **Provenance and uncertainty** — distinguish user-explicit facts from inference, defaults, imported data, and unresolved items. Include the schema version and persona revision in `sourceRef` or the item content.
4. **Review question** — the exact bounded question CoE should deliberate on, including the decision criteria and any known constraints.

Map the item to `sourceKind: "sidecar"` when Voxis is the source. Use `trust: "first_party"` only for facts directly read from the Voxis canonical store; use `external_unverified` for unverified imported research and `system_context` for policy or runtime facts. Set `voting: false` and `authority: "advisory_only"` exactly as required by the CoE schema.

Exclude provider API keys, raw credential-bearing `llmConfig`, local filesystem paths, private voice/model assets, unrelated user memories, and unbounded chat transcripts. Apply user authorization and data minimization before packet creation.

## Return path and change control

CoE output is advice, not an automatic persona mutation:

1. CoE returns its normal typed proposals, critique, synthesis, and resolution trace.
2. Voxis records the result as an external review artifact with the CoE run ID and provenance.
3. Persona V2 maps any actionable recommendation to canonical field IDs and creates a proposed workspace revision.
4. Voxis validates the proposed revision against PersonaSpec v1 and subsystem contracts.
5. The user authorizes application through Voxis. CoE cannot directly write Voxis persona rows, mutate workspace state, or approve a change on the user's behalf.

A CoE recommendation must not be treated as user intent or user authorization. Conflicting recommendations remain unresolved proposals until Voxis presents them for a decision.

## Known integration cautions

- The Voxis legacy `llmConfig` field is secret-bearing and currently has a generic hydration exposure concern documented in the Voxis registry. Keep it outside advisory packets and the PersonaSpec.
- Voxis `backend/routes/councilRoutes.js` is imported by `server.js` but is not mounted there; the route file also lacks route-level authentication/owner scoping. Do not make Persona V2 depend on those legacy endpoints without a separate security review.
- CoE's existing W3.4 advisory adapter is already implemented. Reuse its typed packet contract rather than inventing a second ad-hoc Voxis context payload.
- The CoE working tree contained unrelated uncommitted work when this note was added. This file is intentionally standalone; no existing CoE source or design file was edited.

## Voxis workspace API implementation update — 2026-12-13

Voxis now has an authenticated, offline-first construction-workspace API mounted at `/api/persona-v2`. The backend supports CREATE/MODIFY workspace creation, owner-scoped listing and hydration, draft revisions, validation, explicit owner authorization, atomic apply, and archive. Workspace state, immutable revisions, and lifecycle events are stored separately from active persona rows.

The canonical persistence boundary excludes provider credentials, mutable runtime state, generated prompts, local filesystem paths, clone assets, prosody artifacts, and derived voice-sample payloads. MODIFY application checks a fingerprint of the original canonical snapshot and refuses stale writes. The active persona update and workspace transition share one SQLite transaction.

This implementation does not add a CoE runtime dependency or send workspace data to CoE. The existing advisory packet remains the only approved future handoff surface. If CoE review is requested, Voxis must first construct a bounded, purpose-specific proposal packet, label provenance/uncertainty, and preserve CoE's non-voting advisory role. CoE output remains a proposal; Voxis still owns validation and user authorization.

The AI Guide now emits canonical PersonaSpec v1 patches and stages a workspace plus bounded conversation turns before user confirmation. The confirmation then authorizes and applies that validated workspace. A basic cross-session resume banner restores the latest recoverable workspace and conversation; richer workspace recovery/editing UI remains pending. No CoE tool, provider, seat, or database integration was changed by this update.

## Implementation gate

Before wiring the handoff, add contract tests for:
- canonical field allowlisting and redaction;
- schemaVersion and persona revision provenance;
- advisory packet size and trust mapping;
- duplicate input ID rejection;
- no fourth seat / unchanged quorum;
- CoE output stored as a proposal only;
- no persona mutation without explicit user authorization.
