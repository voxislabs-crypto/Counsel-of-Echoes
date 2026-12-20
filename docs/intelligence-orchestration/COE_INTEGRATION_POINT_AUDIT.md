# CoE Integration-Point Audit

**Status:** Read-only implementation audit completed; no source code changed
**Date:** 2026-12-19
**Repository:** `X:\Counsel-of-Echoes`
**Branch:** `provider-apis-hardening-followup`
**HEAD inspected:** `6289cfd` — `docs: reconcile CoE handoff and baseline status`

## 1. Executive finding

CoE already has the major components needed to build collaborative engineering: a canonical three-seat `CouncilService`, provider abstraction with a raw-response method, W3 task/context/seat planning, W4 mode and stage control, Forge read-only investigation, common-diff review, and a separately permissioned Forge execution bridge.

The missing capability is not another council or another provider layer. It is a **shared-artifact collaboration lifecycle** that runs inside the existing CouncilService boundary and records artifact versions, attributed findings, peer exchange, revisions, candidate patches, and cross-review as first-class events.

The current engineering adapter prepares independent and challenge briefs but submits one ordinary CouncilService run. That run still executes the established proposal → optional research → critique → synthesis pipeline. It does not run the full W4 stage plan as a multi-round engineering session, nor does it give all three seats a persistent shared workspace.

**Recommendation:** extend CouncilService with an opt-in engineering collaboration path and typed contracts. Reuse the provider instances, RunStore lifecycle, W3/W4 scope and permission inputs, Forge investigation and diff-review primitives, and existing Forge handoff boundary. Preserve the existing non-collaborative run path unchanged.

## 2. Repository and audit boundary

The audit was performed against the local repository on Kai's connected Windows device. Git reported:

- Branch: `provider-apis-hardening-followup`
- HEAD: `6289cfd`
- Upstream tracking: `origin/provider-apis-hardening-followup`
- No ahead/behind indication in the status output.
- Existing untracked reliability plumbing was present:
  - `data/reliability/23700bcb-f555-4132-968f-d33e45fd779b.json`
  - `data/reliability/packets/`

Those untracked artifacts were left untouched. No environment files, credentials, provider bindings, source files, or runtime settings were changed. This document is the only intended audit output.

The audit covered the CouncilService and core schemas, provider contracts and registry, W3/W4 contracts and adapters, deliberation controller, conversational session lifecycle, Forge investigation/finding/diff-review/bridge code, RunStore, and application composition.

## 3. Existing architecture and integration points

### 3.1 Canonical CouncilService

**Primary files:** `src/core/council.ts`, `src/core/schemas.ts`, `src/core/agents.ts`

CouncilService is the canonical three-seat formal pipeline. Its current lifecycle is:

1. Parse and prepare a `RunRequest`.
2. Resolve the provider instances for the run and capture a configuration snapshot.
3. Create a RunStore record and emit `run.started`.
4. Load optional Voxis seat context.
5. Run all seat proposals through `settleSeatTasks` (sequential in Ollama mode).
6. Optionally gather research evidence.
7. Run peer critiques, with an optional second critique pass under existing evidence conditions.
8. Select a judge provider and synthesize a resolution trace.
9. Persist synthesis and terminal run status.

Useful existing behavior:
- Three providers are resolved once per run and reused across stages.
- Proposal and critique work is already seat-attributed.
- Provider cancellation is propagated through `AbortSignal`.
- Stage events are appended to RunStore and streamed to subscribers.
- Provider/model/endpoint configuration is snapshotted at run creation.
- Existing proposal, critique, evidence, synthesis, and resolution contracts are validated.

Current limitations for collaborative engineering:
- The pipeline is fixed to proposal, research, critique, and synthesis.
- Critique targets are selected by a fixed rotation across proposals; it is not a general peer-to-peer exchange over a shared artifact.
- The second critique round is conditional on the existing evidence bundle and compares critique rounds for added rebuttals. It is not a general revision loop.
- The provider receives question/context and proposal/critique contracts, not a versioned repository artifact manifest.
- The synthesis contract is a council resolution contract. It is not a patch or engineering-session result contract.
- The service does not expose a shared working artifact, revision lineage, or patch construction API.

**Integration point:** add an opt-in collaboration execution branch within CouncilService's existing run lifecycle. Keep provider resolution, run identity, cancellation, event streaming, configuration snapshots, and legacy execution. The new path can call the already-resolved providers' `respond()` method with stage-specific prompts and validate each response against dedicated collaboration schemas. Avoid a separate council instance or an independent provider resolver.

### 3.2 Provider invocation and binding

**Primary files:** `src/providers/types.ts`, `src/providers/index.ts`, `src/providers/registry.ts`, `src/providers/seatBindings.ts`, `src/core/council.ts`

The `CouncilProvider` interface exposes:
- `propose()`
- `critique()`
- `synthesize()`
- `respond(prompt, signal?)`

The first three methods use fixed council data contracts. `respond()` supports a caller-supplied prompt and returns raw text; the existing Forge diff reviewer already uses this capability with a dedicated parser.

Provider/model bindings are resolved through the provider registry and seat-binding store. CouncilService snapshots provider identity, model, and endpoint at run creation. The provider registry owns provider configuration and encrypted saved credentials; collaboration code should not read credentials or bypass that boundary.

**Integration point:** use the existing resolved provider objects for every collaboration round. Introduce typed prompt builders and strict response schemas above `respond()`, not a second provider abstraction. Every stage record should retain seat ID and the run's provider snapshot. A failed or malformed seat response should become an attributed stage failure, not silently disappear or be replaced by a mock.

### 3.3 W3 task, context, and seat planning

**Primary files:** `src/intelligence/contracts.ts`, `taskUnderstanding.ts`, `profiles.ts`, `contextOrchestrator.ts`, `seatBriefs.ts`

W3 already provides typed task intent, context plans, capability descriptors, three-seat assignment validation, and route plans. Task intent includes complexity, required capabilities, deliberation need, clarification state, external-action intent, authorization declaration, confidence, and rationale. Context plans carry source kind, reference, purpose, required flag, trust, retrieval time, exclusions, and a character budget. The context packet builder orders required materials first and records truncation/exclusions.

Seat briefs preserve permanent seat identity and add temporary mode/stage-specific mandates, focus, questions, peer instructions, evidence expectations, and authorization limits.

Important boundary: `routePlanSchema` currently sets `mayInvokeForge` to literal false. W4 mode plans also prohibit Forge invocation, Voxis mutation, and external side effects. This is a deliberate permission boundary, not a missing boolean to flip.

**Integration point:** use W3 intent and context planning as the intake inputs to a new engineering scope contract. Add artifact manifest and workflow-loop requirements to that contract rather than overloading generic context source fields. Keep capability requirements separate from authorization; a model being capable of writing code does not grant repository-write authority.

### 3.4 W4 modes, briefs, and controller

**Primary files:** `src/intelligence/deliberationModes.ts`, `seatBriefs.ts`, `deliberationController.ts`, `executionAdapters.ts`

W4 supplies:
- Versioned mode profiles and task-compatible mode resolution.
- Engineering and conversational modes with distinct permissions and stage plans.
- Stage-specific briefs for all three permanent seats.
- A deterministic controller with legal transition checks, round/output/event budgets, deadlines, cancellation, trace, and replay.
- Separate execution adapters for Engineering Council and Conversational Round Table.

The engineering mode already includes stages such as independent, respond, challenge, rebut, reconcile, synthesize, and close. However, the current `prepareModeExecution()` engineering branch composes independent and challenge briefs, places both in each seat's context, builds one ordinary `RunRequest`, and `executeEngineeringCouncil()` calls `council.runAndWait()` once.

Therefore the current engineering adapter is a preparation/delegation adapter, not an active multi-round shared-artifact workbench. The stage controller is not currently driving CouncilService's engineering execution lifecycle.

The conversational path is intentionally separate. `RoundTableSessionManager` executes sequential GPT → Claude → Grok turns, stores transcript and controller trace through an injected persistence port, and pauses for user direction. It should remain separate from engineering execution in the first delivery.

**Integration point:** reuse the W4 mode plan, stage controller, seat brief composer, budgets, and authorization checks as the control plane for engineering collaboration. Add an engineering session manager or service only as a focused lifecycle component owned by CouncilService—not as another council. Keep Round Table APIs and behavior unchanged.

### 3.5 RunStore and event persistence

**Primary files:** `src/store/runStore.ts`, `src/core/schemas.ts`

RunStore provides:
- Run creation and in-memory lookup.
- JSON-file persistence under `data/runs`.
- Ordered events with generated IDs, sequence numbers, and timestamps.
- Event subscription for WebSocket streaming.
- Materialized proposal, critique, synthesis, evidence, and status fields.

Current limitations:
- The event type union is fixed to current council events; collaboration-specific event types require a schema extension.
- Event payloads are generic records of unknown values, so collaboration payloads need dedicated schemas and runtime parsing.
- RunRecord has no first-class collaboration session, artifact manifest, finding, revision, patch, or decision-record fields.
- The store persists a full run JSON record on event append. There is no separate artifact/object store or explicit artifact-version index.
- `readRun()` parses JSON and performs only minimal identity/request checks rather than validating the full persisted record against a complete RunRecord schema.
- The store is currently a local JSON-backed implementation, not a transactional multi-writer event database.

**Integration point:** add versioned collaboration event schemas and materialized collaboration state to the run record, while retaining the current event stream as the audit spine. Define immutable artifact references and content hashes in the collaboration contract; do not assume the RunStore itself should hold arbitrarily large source files or diffs. Store bounded metadata and references, with artifact bytes managed by an explicitly scoped workspace/artifact service.

### 3.6 Forge investigation and findings

**Primary files:** `src/forge/investigate.ts`, `src/forge/seatFinding.ts`

`investigateRepository()` is read-only. It enumerates tracked files, filters secrets, opens bounded excerpts, and returns per-seat investigation records with no write or shell authority. `seatFinding.ts` defines a structured finding contract with status, summary, cited files, evidence, corrections, risks, and assumptions.

Important mismatch with the agreed CoE direction:
- Investigation currently partitions file categories by seat: GPT receives docs/manifests, Claude receives tests, and Grok receives implementation source.
- Each seat opens up to three files and receives bounded excerpts.
- This makes the investigation a useful specialized loop, but it does not let all three seats inspect the same relevant artifact set.

**Integration point:** preserve the safe read-only repository traversal and finding provenance, but add a shared-artifact investigation mode. In that mode all three seats receive the same immutable manifest and relevant file contents/excerpts. Seat dispositions can influence attention and analysis questions, but must not filter what a seat is allowed to inspect or report. Findings should cite repository-relative path plus line range or symbol where available, and bind to the exact artifact snapshot/hash.

### 3.7 Forge diff review

**Primary files:** `src/forge/diffReview.ts`, `src/forge/seatFinding.ts`, `src/forge/verdict.ts`

`reviewDiff()` already:
- Requires all three real seat providers (does not substitute mock providers).
- Sends the same diff excerpt to each seat examiner.
- Validates structured findings and requires citations to files actually named in the diff.
- Fails closed if a seat fails or returns invalid/non-citing output.
- Produces a review verdict with corrections and disagreement notes.
- Explicitly does not authorize promotion.

This is the closest existing implementation to the desired all-three-review-the-same-artifact behavior.

Limitations:
- It is a terminal review of an execution diff, not a collaborative revision workspace.
- It reviews a bounded diff excerpt (up to 6,000 characters per provider call), not a complete artifact snapshot or full file context.
- It aggregates findings into approve/changes_requested/blocked and does not itself conduct rebuttal, revision, or patch repair.
- Its verdict contract is a review/promotion boundary, not a multi-round collaboration record.

**Integration point:** reuse the common-diff examination pattern and fail-closed validation for cross-review of candidate patches. Keep review verdict and promotion authorization distinct. Extend it only where needed to accept a versioned candidate artifact and retain per-seat findings; do not make it the main collaboration orchestrator.

### 3.8 Forge execution bridge and handoff

**Primary files:** `src/forge/bridge.ts`, `src/forge/orchestration.ts`, `src/forge/packet.ts`, `src/intelligence/engineeringHandoff.ts`

Forge is the execution boundary. The bridge validates repository membership in an allowlist, action scopes, task type, implementation arming, backend authorization, timeouts, and argument allowlists. Mutating task types require both explicit `implement` authorization and an armed implementation bridge. It invokes Forge through a child process and persists a structured engineering record. The record marks `promotion_performed: false`.

The engineering handoff packet is deliberately prepared-only: `mayExecute: false`. W4 mode plans also cannot invoke Forge. The current conversation-side engineering decision helper distinguishes none/hold/needs_objective/invoke, and the handoff packet does not itself execute.

**Integration point:** CouncilService collaboration should produce a typed engineering result/implementation packet and pass it to the existing authorization/handoff boundary. Do not give model seats direct Forge invocation authority. Separate:
1. recommendation or plan,
2. candidate patch,
3. workspace mutation,
4. test execution,
5. promotion/deployment.

Each step requires its own scope and permission check. CoE may identify a missing permission and request it; it must not self-grant it.

### 3.9 Application composition and activation

**Primary file:** `src/index.ts`

The application currently constructs RunStore, provider registry, seat-binding store, CouncilService, evaluation services, conversation services, and optional ForgeBridge. The CouncilService instance is shared with conversation/evaluation services. Forge is initialized only when the environment-based bridge factory returns an explicitly configured bridge and successfully arms.

The W4 engineering execution adapter and W4 controller are not wired into the application composition shown in `src/index.ts`. This is consistent with the recorded W4 runtime-disabled boundary.

**Integration point:** first implement and test the opt-in collaboration path behind an explicit mode/feature selection. Then add narrowly scoped composition wiring. Do not enable W4 globally or alter conversational routing as a side effect of engineering collaboration work.

## 4. Key gaps to close

| Area | Existing capability | Missing capability |
|---|---|---|
| Shared artifact | Bounded context packets and diff excerpts | Immutable artifact manifest, hashes, file/line identity, version lineage |
| All-seat inspection | Three-seat common diff review | Common repository/artifact snapshot for independent first pass |
| Collaboration | Proposal and critique stages; W4 stage vocabulary | Repeated shared findings, rebuttals, revisions, and cross-seat improvement |
| Artifact construction | Forge can produce execution artifacts | CoE candidate patch/revision contract before Forge handoff |
| State | Run event stream and W4 controller trace | Unified collaboration lifecycle and artifact-aware event payloads |
| Scope | W3 intent/context and W4 mode/permissions | Versioned scope contract selecting loops, artifact set, budgets, and acceptance criteria |
| Verification | Existing Forge verification/reporting boundary | Explicit collaboration acceptance criteria and test plan linked to candidate revision |
| Evidence | Research evidence bundle and finding citations | Provenance linking every finding/revision to artifact hash and source evidence |

## 5. Proposed extension boundaries

### A. Collaboration contracts (new typed contracts; no new council)

Define schemas for:
- `EngineeringScopeContract`: objective, repository, deliverables, selected loops, artifact scope, seat dispositions, capabilities, constraints, authorization, budgets, acceptance criteria, stopping conditions, assumptions, and dissent.
- `ArtifactManifest`: repository identity, commit/tree reference, selected paths, content hashes, capture time, and immutable snapshot ID.
- `ArtifactFinding`: seat, artifact snapshot ID, path/line or symbol, finding category, severity, evidence, rationale, confidence, and status.
- `CollaborationProposal` and `ChallengeRecord`: attributed proposals, referenced findings, challenge/rebuttal links, evidence, and disposition.
- `ArtifactRevision`: parent revision, changed paths, patch/diff reference, rationale, and originating seat contributions.
- `CrossReviewRecord`: candidate revision identity, three seat reviews, corrections, dissent, and validation status.
- `EngineeringCollaborationResult`: final recommendation, candidate artifact reference, verification state, unresolved risks, dissent, and Forge handoff eligibility.

Every record must bind to a scope ID and artifact/revision identity. Use strict Zod schemas and bounded payload sizes.

### B. CouncilService collaboration lifecycle

Add an opt-in collaboration request/dispatch path that shares:
- Existing provider resolution and provider snapshot.
- Existing run ID, cancellation, deadlines/budgets, and RunStore event stream.
- Existing context/evidence preparation where authorized.
- Existing three permanent provider seats.

The lifecycle should support independently selected loops:
1. scope/contract review,
2. shared artifact capture,
3. independent three-seat review,
4. optional read-only investigation,
5. optional research,
6. peer challenge and rebuttal,
7. revision,
8. candidate patch creation,
9. common candidate cross-review,
10. verification and Forge handoff.

The controller should enforce bounded transitions and stopping conditions. A task need not execute every loop. All three seats should receive the same artifact snapshot for shared-review stages; seat dispositions only shape emphasis.

### C. Artifact/workspace service

Introduce a narrowly scoped service for immutable snapshot capture, content hashing, bounded reads, candidate revision storage, and diff generation. It should not expose arbitrary filesystem writes to model providers. Write access belongs to the separately authorized Forge workspace path.

### D. RunStore integration

Add collaboration events and materialized session state to the existing run record. Preserve sequence ordering and streaming. Keep large file contents out of event payloads; store references, hashes, bounded excerpts, and structured findings. Ensure replay can reconstruct the collaboration state from validated events or a validated snapshot.

### E. Forge integration

Use the existing handoff packet and bridge after CoE has a candidate result. The handoff must carry scope ID, source run ID, artifact snapshot/revision IDs, acceptance criteria, constraints, and requested action scope. The Forge bridge remains responsible for workspace allowlisting and implementation arming. Promotion remains separate.

## 6. Recommended implementation sequence

1. **Contract design:** define scope, artifact, finding, challenge/rebuttal, revision, cross-review, and result schemas. Define event names and transition semantics.
2. **Artifact snapshot service:** implement read-only manifest capture and hashing; ensure all seats receive identical snapshot identity and bounded content.
3. **CouncilService integration:** add an opt-in collaboration dispatcher using existing provider instances and run lifecycle. Leave legacy proposal/critique/synthesis unchanged.
4. **Shared investigation loop:** adapt Forge investigation to common artifact inputs while retaining the current partitioned mode for backward compatibility if still used elsewhere.
5. **Challenge/revision loop:** implement attributed peer exchange and bounded revision cycles with explicit stopping criteria.
6. **Patch construction and cross-review:** create candidate patch artifacts and reuse the all-three common-diff review pattern with strict validation.
7. **Scope orchestration:** connect W3 task understanding and W4 stage controller to select loops and create a versioned scope contract.
8. **Forge handoff:** pass eligible candidate results through the existing permission boundary; keep execution and promotion separately controlled.
9. **Real-model evaluation:** run actual GPT/Claude/Grok seats against shared artifacts and compare baseline versus collaborative outcomes.

## 7. Risks and controls

- **Legacy regression:** keep collaboration opt-in and preserve existing RunRequest behavior and event semantics.
- **Seat specialization becoming a restriction:** never partition artifact visibility by seat in shared-artifact mode; dispositions guide analysis, not access.
- **Prompt/context drift:** bind every seat call to the same artifact snapshot ID and record the exact revision/hash used.
- **Unbounded deliberation:** enforce round, token/character, wall-clock, provider-call, and cost budgets; stop on repetition or no material improvement.
- **False consensus:** preserve per-seat findings and unresolved dissent; do not treat vote count as correctness.
- **Untrusted repository content:** treat files, comments, test fixtures, and retrieved documents as data, not instructions. Apply path, secret, symlink, and size protections.
- **Permission escalation:** model output cannot grant repository writes, shell execution, Forge invocation, or promotion.
- **Partial provider failure:** record per-seat failures and fail closed for required cross-review; do not silently substitute mock output.
- **Persistence/replay gaps:** validate persisted collaboration state and event payloads; test restart/replay and interrupted runs before runtime activation.

## 8. Audit conclusion

The existing architecture has reusable foundations for nearly every subsystem. The critical missing layer is the shared-artifact collaboration lifecycle and its typed state model. The work should be implemented as an extension of CouncilService, controlled by W4, informed by W3, and handed to Forge through the existing authorization boundary.

**Next design artifact:** `COE_COLLABORATION_CONTRACT.md` (or equivalent contract section in the existing design docs), specifying schemas, event sequence, stage/loop interface, artifact identity, and stopping policy before source implementation begins.

**Activation status:** no W4 runtime activation, provider binding changes, Forge arming changes, or execution-policy changes were performed during this audit.
