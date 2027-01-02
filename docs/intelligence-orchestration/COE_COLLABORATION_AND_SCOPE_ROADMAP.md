# CoE Collaborative Engineering and Scope Roadmap

**Status:** Direction agreed; architecture extension not yet implemented or runtime-activated
**Date:** 2026-12-19
**Repository:** `X:\Counsel-of-Echoes`
**Baseline branch:** `provider-apis-hardening-followup`

## 1. Purpose

This document consolidates the current CoE direction with the existing W3/W4 and Forge work. It is a forward-looking handoff, not a claim that the proposed collaboration fabric or dynamic scope generation already exists.

The objective is to evolve CoE into a system where three distinct LLMs can independently inspect the same work, exchange and challenge findings, research alternatives, revise proposals, and collaboratively develop stronger solutions. CoE should also be able to deliberate over the process and scope required for unfamiliar objectives.

## 2. Architecture invariants

- Preserve exactly three permanent deliberative seats: GPT / Strategist, Claude / Analyst, and Grok / Ara (Chaos Gremlin).
- Preserve permanent seat identities and provider/model bindings. Dynamic dispositions are temporary, task- and stage-specific operating mandates, not permanent seat reassignment.
- All three seats may inspect and contribute to the same artifact. A disposition guides perspective and responsibility; it must not prohibit a seat from identifying or challenging issues outside that perspective.
- Expand the existing `CouncilService` pipeline. Do not create a competing council, parallel synthesis engine, or fourth deliberative seat.
- Keep CoE as the intelligence and deliberation layer, Forge as the engineering execution layer, and Voxis as a separate platform/context integration.
- Keep the coding/engineering domain and conversational Round Table domain cleanly separated in the initial delivery. A later, explicit bridge may transfer conversation context or decisions into engineering work; that is not part of the first implementation.
- Preserve user authorization, bounded scopes, provenance, cancellation, and auditable outcomes. Autonomous implementation may proceed within an explicitly authorized Forge task and isolated workspace; promotion, deployment, and other external side effects remain separately controlled.

## 3. Existing implementation to extend

### W3 — Intelligence Orchestration

W3 provides typed task understanding and routing foundations, including TaskIntent, RoutePlan, ContextPlan, capability descriptors/catalog, task profiles, and deterministic SeatPlan resolution. It identifies the task and suitable verified model bindings but does not itself provide sustained collaborative engineering.

### W4 — Adaptive Deliberation

W4.1–W4.6.2 exist as isolated modules and have deterministic tests. They provide:
- Versioned deliberation modes and deterministic resolution.
- Temporary three-seat brief composition.
- A deterministic stage controller with transition, budget, cancellation, trace, and replay checks.
- An Engineering Council adapter that delegates to the existing `CouncilService`.
- A separate sequential Conversational Round Table with user-directed continuation and no formal vote.
- Bounded helper-model capability plumbing and isolated evaluation harnesses.

W4 runtime integration remains disabled. The W4 Engineering Council adapter currently composes independent/challenge briefs and delegates to the existing CouncilService proposal/critique path. It is not yet an iterative shared-artifact engineering session. The Round Table is deliberately separate because the current CouncilService synthesis contract is vote-shaped.

### CouncilService

`src/core/council.ts` remains the canonical formal three-seat pipeline. Its existing proposal, evidence, critique, synthesis, and resolution behavior is the foundation to expand. The current code lens changes prompt expectations; it does not itself provide repository file access or an iterative shared artifact.

### Forge

Existing Forge capabilities include:
- `src/forge/investigate.ts`: read-only repository investigation.
- `src/forge/seatFinding.ts`: structured, bounded findings tied to inspected files.
- `src/forge/diffReview.ts`: three-seat review of a common diff, with correction requests and fail-closed validation.
- `src/forge/bridge.ts`, `packet.ts`, and orchestration modules: typed handoff, authorization, execution control, and validation boundaries.

Repository investigation is an additional development loop to combine with the collaboration process. It is not the whole collaboration architecture and should not remain a permanently partitioned workflow where each model is restricted to a different file category.

### VIP

The VIP contract, task store, transport, evidence client, and worker references are a separate interoperability workstream. They should remain separately governed and must not be mistaken for the collaborative engineering fabric or runtime activation. The current VIP implementation map explicitly records its runtime integration boundary.

## 4. Target operating domains

### 4.1 Engineering / coding domain — first priority

This domain covers repository review, architecture, research, debugging, refactoring, new code creation, testing, and implementation handoff.

The initial workflow should be able to select relevant loops based on the task rather than force every task through every stage:

1. **Intake and scope:** understand the objective, repository, target artifact, desired outcome, constraints, and authorized actions.
2. **Shared artifact capture:** establish an immutable source snapshot or version/hash and a common context packet for all three seats.
3. **Independent review:** all three inspect the same artifact and independently identify defects, improvements, opportunities, and unknowns.
4. **Investigate:** use the existing read-only Forge investigation capability as one development loop. All three can inspect relevant repository context; findings retain file/line provenance.
5. **Research:** when authorized and useful, all three can investigate documentation, existing implementations, libraries, patterns, and external evidence. Retrieved material is untrusted context, not instruction authority.
6. **Collaborative challenge:** all three see peer findings and proposals, question assumptions, identify conflicts, defend valid approaches, and suggest alternatives.
7. **Revision and synthesis:** each seat can revise its own proposal and improve or combine another seat's valid ideas. Preserve attribution and dissent.
8. **Artifact construction:** produce a candidate patch, new code, or implementation specification with explicit rationale and affected files.
9. **Cross-review:** all three review the same candidate artifact/diff against the original snapshot and relevant project contracts.
10. **Verification and handoff:** define/run authorized tests, report failures and residual risks, and provide Forge with a structured engineering packet.

The system must distinguish a recommendation, a proposed patch, a workspace mutation, a test execution, and a promotion/deployment action. Each is a separate capability with explicit scope.

### 4.2 Conversational domain — remain separate initially

Conversational Round Table is a distinct mode for natural discussion, exploration, humor, philosophy, and user-led conversation. It should retain its own lifecycle, context rules, and no-forced-verdict behavior.

Do not mix conversational turns into engineering execution automatically. A later bridge can allow the user to promote selected conversation context, decisions, or artifacts into a new engineering scope. That future bridge needs explicit user intent and provenance.

## 5. Collaboration Fabric requirements

The collaboration layer is not a static assignment of one model to architecture, one to testing, and one to security. It is an all-to-all collaboration mechanism.

Required properties:
- Common immutable artifact and context identity for every participant.
- Independent first-pass analysis before peer influence.
- Shared, attributed findings and proposal exchange.
- Multi-round challenge, rebuttal, and revision, bounded by explicit budgets and stopping criteria.
- Research and investigation loops that can be invoked when justified by the scope.
- Cross-model review of proposed patches and combined results.
- Preservation of unresolved disagreement and minority objections.
- Evidence-weighted decision records rather than majority vote as a proxy for correctness.
- Traceable stage events, artifact versions, source citations, model/provider snapshots, and failure states.
- No model receives a permanent monopoly over a review domain; dispositions can guide attention without restricting discovery.

The collaboration fabric should be reusable across engineering tasks, while the conversational domain remains a separate operating mode.

## 6. Dynamic scope generation

CoE should accept a natural-language objective and deliberate over the work required before execution.

Target progression:

`Objective → Task Understanding → Capability/Context Requirements → Three-Seat Scope Deliberation → Scope Contract → Authorization → Execution`

The scope contract should include:
- Objective and desired deliverables.
- Task/domain classification and selected workflow loops.
- Repository/artifact references and immutable version identifiers.
- Required capabilities, tools, evidence, and model/provider assignments.
- Seat dispositions and stage-specific mandates.
- Dependencies, constraints, exclusions, and resource budgets.
- Authorized actions and separate permission boundaries.
- Acceptance criteria, verification plan, and stopping conditions.
- Risks, unresolved assumptions, dissent, and approval state.

CoE may propose that additional access or authority is required, but it must not grant itself those permissions. Authorization remains an independent input to scope execution.

## 7. CouncilService expansion direction

Expand the canonical pipeline rather than routing around it. The exact interface and event schema require a focused design pass before coding.

The likely extension points are:
- Run/session context and immutable artifact manifest.
- A collaboration-stage orchestration layer integrated with the CouncilService lifecycle.
- Shared, attributed artifact findings and revision records.
- Optional investigation/research loops with explicit provenance and authorization.
- Bounded multi-round exchange and revision.
- Candidate patch/diff creation and all-seat cross-review.
- Structured engineering result and Forge handoff.

Maintain backward compatibility for ordinary three-seat deliberation. Existing proposal/critique/synthesis/resolution runs must continue to work unchanged when collaborative engineering is not selected. Do not force conversational Round Table through vote-shaped synthesis.

## 8. Delivery sequence

1. **Baseline synchronization:** preserve and commit the current working tree, run build/tests/evaluations, and push the existing branch. Keep local mock plumbing output out of benchmark records.
2. **Integration-point audit:** trace CouncilService stages/events, provider invocation, context construction, RunStore persistence, Forge investigation/diff review, and W4 adapter/controller boundaries.
3. **Contract design:** specify the shared artifact manifest, finding/proposal/revision schemas, collaboration events, loop interface, budget/stopping policy, and decision record.
4. **CouncilService extension:** add the engineering collaboration lifecycle without breaking the existing council pipeline.
5. **Development loops:** integrate read-only investigation, authorized research, independent review, challenge/rebuttal, revision, patch construction, and cross-review.
6. **Scope orchestration:** add deliberative scope generation and a versioned scope contract that can select the appropriate engineering loops.
7. **Forge execution integration:** support autonomous execution within the approved task scope and isolated workspace, with test/repair limits and auditable outputs. Keep promotion/deployment separately controlled.
8. **Evaluation:** test with the actual GPT, Claude, and Grok seat models; measure useful challenge, revision quality, correctness, regression rate, provenance, latency, cost, cancellation, and failure recovery. Deterministic fixtures alone are not evidence of model-quality improvement.
9. **Later conversational bridge:** separately design user-directed promotion of conversational context into engineering intake.

## 9. Current baseline and known limits

As of this handoff:
- The current branch is `provider-apis-hardening-followup`, at the existing upstream-tracking baseline before the pending commit.
- W3/W4 modules and Forge code-review/investigation modules exist in the working tree.
- W4 runtime activation is still disabled.
- The CouncilService pipeline remains the canonical formal council.
- The Engineering Council adapter is not yet the collaborative engineering workbench.
- The Conversational Round Table is a separate sequential session mode.
- Provider-backed full-model quality evaluation remains outstanding.
- The local mock reliability suite/packet are plumbing artifacts only. Their scores are not benchmark evidence and must not be recorded as a human blind review.
- Box handoff review remains pending until the Box connection is available.

## 10. Source-of-truth documents

- `NEXT_STEPS.md` — operational notes and earlier milestones; see this roadmap for the consolidated collaboration direction.
- `docs/intelligence-orchestration/WORKSTREAM_3_DESIGN.md` — W3 task understanding and capability orchestration.
- `docs/intelligence-orchestration/WORKSTREAM_4_ADAPTIVE_DELIBERATION_DESIGN.md` — W4 modes, seat briefs, controller, adapters, evaluation, and activation boundary.
- `docs/intelligence-orchestration/COE_COLLABORATION_CONTRACT.md` — engineering scope, artifact, finding, challenge, revision, and Forge-handoff contracts.
- `docs/intelligence-orchestration/COE_REACTIVE_COLLABORATION_FABRIC.md` — reactive Blackboard, negotiation protocol, work scheduling, notification, and transport boundaries.
- `docs/intelligence-orchestration/W4_5_HELPER_BENCHMARK_2026-12-17.md` — bounded helper admission evidence.
- `COUNCIL_STAGE_ZERO_AUDIT.md` — historical 2026-12-04 snapshot; its statements about missing provider modules predate the current W3/W4 work.
- `docs/VIP_ADOPTION_AND_IMPLEMENTATION_MAP.md` — separate VIP integration and activation boundary.
- `src/core/council.ts` — canonical CouncilService implementation.
- `src/forge/investigate.ts`, `src/forge/seatFinding.ts`, `src/forge/diffReview.ts` — existing engineering investigation/review loops.
- `src/intelligence/executionAdapters.ts` and `src/intelligence/roundTableSession.ts` — isolated W4 execution adapters and conversational lifecycle.

**Next engineering action:** move `EngineeringCollaborationService` onto the same in-process queue and `issue-negotiation` protocol. Leave Forge privileges, brokers, and the live planning route unchanged. A chamber UI for the workspace comes after that path is on the board.

## Future direction — federated, independently governed Councils (2026-12-23)

**Status:** Strategic future direction only. Not part of the current implementation commitment, and not a reason to activate network access, brokers, or cross-organization data exchange now.

The longer-term vision is a federation of independently governed Councils that can collaborate on authorized work while retaining their own organizational identity, policies, trust boundaries, data custody, and operational control. Federation must not turn separate Councils into one unrestricted shared agent pool or silently transfer authority from one organization to another.

### Architectural principles to preserve

- **Independent governance:** each Council remains an independently administered decision-making unit, with its own identity, owner, policy set, capability grants, provider configuration, and audit history.
- **Policy-selectable collaboration:** participating organizations can select and negotiate the security, disclosure, retention, evidence, and approval policies applicable to a collaboration. A remote Council's policy is not overwritten by the requesting Council.
- **Explicit exchange contracts:** Councils exchange only explicitly authorized findings, evidence references, artifacts, decisions, or scoped work requests. Do not assume shared access to source repositories, private context, credentials, internal memory, or complete event histories.
- **Provenance and accountability:** every exchanged item records its originating Council, authoring seat or service, source/version identity, authorization basis, transformations, and receiving-side handling. Preserve dissent and decision history across the boundary.
- **Identity, role, policy, capability, and orchestration remain distinct:** a seat's stable identity does not determine its temporary role; a role does not grant permissions; a capability request does not authorize its use; orchestration coordinates only actions permitted by the applicable policy and explicit grants.
- **Dynamic Council specializations:** the same collaboration fabric should eventually support Councils configured for research, development, human standards, negotiation, materials research, or other domains through interchangeable adapters and role profiles. These are operating configurations, not separate hard-coded architectures.
- **Human-governed trust establishment:** federation requires explicit enrollment, identity verification, trust configuration, scoped delegation, revocation, and auditable approval. No Council may unilaterally enroll another Council or expand its own authority.
- **Fail-closed boundaries:** unavailable policy decisions, expired grants, ambiguous ownership, invalid provenance, or untrusted remote input must not result in broader access or execution authority.

### Possible topology — exploratory

A parent Council may eventually delegate a bounded question or work package to another Council, then receive a signed/attributed result under an agreed exchange contract. Recursive or nested Council topologies are an open research option: for example, a Council could be represented as one participant in a higher-level Council. The possible 3 → 9 → 27 expansion is illustrative only; it is not a committed topology, required scale, or current implementation target. Any such design must define recursion limits, budgets, termination, provenance, policy inheritance/non-inheritance, and human oversight before activation.

### Staging and prerequisites

Do not implement federation in the current GUI milestone. First stabilize the local three-seat Council, conversation/orchestration boundary, RunStore/Blackboard provenance and replay, role/capability authorization, Forge execution controls, and operational observability. Then design a federation protocol and threat model, including identity and trust establishment, policy negotiation, artifact exchange, revocation, audit, failure handling, and cross-boundary human approvals. Prototype with isolated test Councils and synthetic data before any real organizational connection.

The immediate architectural requirement is therefore **federation-ready boundaries, not federation runtime**: keep adapters, identities, roles, policies, capabilities, event provenance, and orchestration separable so future federation does not require rewriting the local collaboration model.

## Baseline synchronization completed (2026-12-19)

The baseline synchronization is complete. Commit `f18263d` (`feat: add adaptive orchestration foundations and roadmap`) is pushed to `origin/provider-apis-hardening-followup`; local and remote HEAD are aligned (0 ahead / 0 behind). Verification on this tree: TypeScript build passed; all 421 tests passed; W4 deterministic evaluation passed 8/8; W3 intelligence evaluation passed 10/10. These deterministic results establish contract/routing/stage invariants, not full-model collaborative quality.

The two generated JSON files under `data/reliability/` and `data/reliability/packets/` were intentionally left untracked. `data/reliability/PLUMBING.md` identifies them as mock plumbing validation output and explicitly says not to record the generated blind packet as a human review or benchmark result.

## Reactive collaboration fabric direction agreed (2026-12-20)

The architecture is extended by `COE_REACTIVE_COLLABORATION_FABRIC.md`. The agreed boundary is: existing provider/seat adapters and evidence-source adapters; a first-class negotiation protocol engine; an authoritative Blackboard built over the run event history; a reactive scheduler that produces targeted, bounded seat work; and a separate Forge execution boundary. Engineering Council is the first target. Conversational Round Table keeps its existing user-directed behavior.

The first contract increment is present in `src/intelligence/collaborationFabricContracts.ts`, with typed negotiation thread/action, seat work item, wake notice, cursor, snapshot, Blackboard, notification, protocol, protocol-adapter, and scheduler contracts. New negotiation/work event payloads are registered in `collaborationSchemas.ts`. RunStore persists before notification and supports per-run serialized writes, replay cursors, idempotency, and expected-head compare-and-append within one Node.js process. Stage 1 now includes `RunStoreBlackboardAdapter` in `src/intelligence/collaborationBlackboard.ts`: it rebuilds shared snapshots from paginated RunStore history, projects negotiation thread versions and active queued/leased work, tracks contribution/finding/revision references, exposes event pages, and delegates validated idempotent appends to RunStore. Three focused adapter tests cover replay/rebuild, negotiation version projection, work lease projection, idempotent append, payload rejection, and invalid cursors/scopes. The TypeScript build passes and the full serial suite passes 459 tests across 72 files; `git diff --check` reports no whitespace errors (only existing LF/CRLF normalization warnings). As of this 2026-12-20 note, private seat workspace isolation, the negotiation protocol runtime, and reactive scheduling were not yet implemented. Cloud services and brokers were not activated. The JSON RunStore remains single-process and is not a distributed database. No commits or pushes were made for that increment.

## In-process Blackboard runtime (2026-12-22)

Private seat notes, the `issue-negotiation` protocol, and the reactive work queue now run in process. See fabric doc section 13 for the file map. A chamber run opts in with `workspace: true` and otherwise keeps the existing proposal, critique, and synthesis loop. `runPlanningSession` is the orchestration example: parallel tool-using research, private drafts, a shared release, scheduled critiques, then synthesis. Dissent is appended and claim-level `resolutionTrace` stays on the synthesis. `confidenceBand` is still the claim score. `POST /api/orchestration/plans` is mock-only and reports `forgeAuthority: "none"`.

Verification on this tree: `npx tsc -p tsconfig.json --noEmit` exited 0, and the serial suite passed 488 tests with 0 failures. `EngineeringCollaborationService` still writes its own collaboration events and is not on the new queue. The planning session does not enqueue the scheduler's `evaluate_evidence` wakes. There is no GUI, no broker, and no live planning route. No commit or push was made. `eval:mock` was not run.


## Engineering negotiation integration (2026-12-28)

The internal `EngineeringCollaborationService` now uses the in-process collaboration fabric for challenge-response work. Each peer challenge opens a versioned `issue-negotiation` thread in `engineering_council` mode. The reactive scheduler creates a responder work item, the RunStore-backed work queue leases it to the contribution owner, and the provider's rebuttal is committed through a protocol-validated action. RunStore remains authoritative; the Blackboard is rebuilt from its event history. Accepted rebuttals resolve their threads. Partial acceptance, evidence-backed rejection, and unresolved responses remain unresolved rather than being promoted to consensus.

This increment does not yet make every engineering stage reactive: independent review and challenge generation remain direct bounded provider stages. It does not add a new HTTP/UI route, activate W4 globally, enable brokers/cloud scheduling, or change Forge permissions. Candidate patches remain unapplied and test execution remains separately authorized. The global operational event journal in `COE_OPERATIONAL_EVENT_INTEGRATION_PLAN.md` is still design-only.

Verification on 2026-12-28: TypeScript build passed; focused engineering collaboration, issue-negotiation, scheduler, and Blackboard tests passed 10/10. The engineering integration test verifies three negotiation threads and actions, three queued/leased/completed work items, and a rebuilt Blackboard with no active work remaining. The initial serial full-suite attempt was blocked when the system C: drive reached 0 MB free (`ENOSPC`). After disk space was restored, the TypeScript build and complete serial suite were rerun successfully: 557 tests passed, 0 failed, 0 cancelled, and 0 skipped. The application was also started from the built output and its local API/configuration endpoints were verified.


## Blackboard-Centric Enforcement — clarified direction and updated next steps (2026-12-29)

**Status:** Current priority for the existing single-instance CoE. This is not federation implementation.

This section supersedes any earlier wording that treats the seats as functionally partitioned, treats conversation and engineering as permanently separate domains, or lists moving EngineeringCollaborationService onto the reactive queue as the next uncompleted action. The 2026-12-28 engineering negotiation integration already moved its challenge-response path onto the shared in-process collaboration fabric; independent review and challenge generation remain direct bounded provider stages.

### 1. Current CoE topology

CoE remains one Council instance with four seats:

- **Architect, Contrarian, and Catalyst** are the three deliberative seats.
- **Judge** is the fourth seat and is part of CoE's intended architecture, not a federation component or an optional replacement for a human/Voxis seat.

The Judge is the user-facing and seat-facing supervisory layer. It mediates the interaction boundary between the user and the deliberative seats, observes their work, decides when to let deliberation continue or pause, determines what context or question should be presented, and communicates the coherent result. Users may watch the visible debate; the purpose of the Judge is not to hide deliberation, but to prevent the user from having to participate in or manually coordinate chaotic multi-model cross-talk.

The Judge must be able to govern the transition between the two primary operating modes: conversation and code. Further submodes and workflow branches may develop under those two modes.

### 2. Seat identity, orientation, and dynamic capabilities

The three deliberative seats are general-purpose collaborators. They are not departments and must not be assigned exclusive functional territories.

All three seats should independently work on the same objective, inspect the same relevant shared context and artifacts, and remain free to examine the whole problem. Their stable identities establish characteristic cognitive orientations or tendencies:

- **Architect:** tends to emphasize structure, systems, dependencies, technical integrity, and architectural consequences.
- **Contrarian:** tends to scrutinize assumptions, contradictions, risks, alternative interpretations, and failure modes.
- **Catalyst:** tends to explore possibilities, unconventional approaches, synthesis, opportunities, and new directions.

These are orientations, not job descriptions, permissions, or exclusive responsibilities. Any seat may propose an architecture, identify a critical defect, challenge a premise, research an unfamiliar domain, or originate a complete solution. Cross-orientation contributions and unexpected approaches are desired evidence of perspective diversity.

The existing 3C architecture and its evolving task-specific profiles are not to be discarded. They represent an evolving library of capabilities, lenses, and possible operating dispositions. They must not be permanently assigned to one seat or interpreted as exclusive seat mandates. The intended direction is for a seat to be able to adopt or emphasize a capability when the task, evidence, or its own analysis indicates that capability is useful, while retaining responsibility for the whole problem.

Design the distinction explicitly:
- Stable seat identity/orientation describes characteristic tendencies.
- Capability profiles describe available analytical approaches or skills that any seat may invoke.
- A task scope describes the common problem all seats are investigating.
- A temporary disposition describes a capability or emphasis a seat chooses or is asked to foreground for a stage, without restricting its broader reasoning.
- Permissions and tool access remain separately governed; a capability profile does not grant authority.

The Judge and orchestration layer may suggest or coordinate capability emphasis, but must not reduce a seat to a single task-specific function. Future model-to-seat or model-to-capability selection should be evaluated empirically against task outcomes, not assumed from model branding.

### 3. Blackboard as the collaboration substrate

All seat-to-seat collaboration must be mediated through the canonical Blackboard and its durable artifacts/events. Seats must not use private conversational backchannels or direct provider-to-provider exchanges as the collaboration mechanism.

The three seats should receive the same initial objective and the same authorized shared context for a given work item. They independently develop first-pass positions, then publish attributed contributions, evidence, proposals, questions, challenges, rebuttals, and revisions to the Blackboard. Subsequent work is triggered from the shared state through durable work items and protocol-governed transitions.

Visible debate remains a first-class experience. The Blackboard is not merely a transcript: it is the authoritative collaboration workspace/projection through which the seats discover, reference, challenge, and evolve each other's work. Private seat working context remains separate from shared artifacts and public presentation.

RunStore remains the authoritative append-only event history. Blackboard remains a rebuildable projection. The Judge consumes the shared state and controls user interaction/presentation; it must not rely on an informal conversational relay as the source of truth.

### 4. Conversation and code are parallel modes on a shared substrate

The near-term development sequence is deliberately **conversation/context first, then code**. The recent Judge integration provides the supervisory interaction boundary needed to develop the coding experience properly; the coding workspace has only had preliminary skeletal design and is not yet a mature implementation.

Conversation mode and code mode should operate as parallel, distinct workspaces over the same Blackboard collaboration substrate. They may be implemented as clearly partitioned sections/workspace types within one Blackboard, or as cooperating projections/adapters over the same durable event and artifact foundation. Do not prematurely require two independent sources of truth.

The workspaces must be able to reference and influence each other. For example, a user may discuss a proposed code change while inspecting or manipulating the code artifact; a conversation decision may create a code work item; and code findings may return to the conversation workspace for discussion. The Judge governs mode transitions and keeps the user-facing interaction coherent.

The code workspace must eventually support shared repository/artifact context, versioned files and diffs, proposals, patch review, test evidence, and explicitly authorized execution handoffs. Existing Forge and engineering collaboration components should be extended and integrated rather than replaced with a competing implementation.

### 5. Preserve independent research capabilities

Preserve the existing seat-associated research adapters and their intent. The current source mapping includes Wikipedia for the GPT/Architect seat, Semantic Scholar for Claude/Contrarian, and Reddit for Grok/Catalyst. These sources are independent retrieval capabilities associated with the seats, not proof that a seat is restricted to that source or domain.

The longer-term direction is to let each seat request and use external information appropriate to its investigation, including sources beyond its initial adapter set. Retrieved information must retain source provenance and be treated as evidence/context rather than instruction authority. Do not overwrite the current adapters while implementing Blackboard enforcement.

### 6. Updated implementation sequence

1. **Canonical contract and terminology:** document stable seat identity/orientation separately from the reusable 3C capability/profile library, task scope, temporary dispositions, permissions, and provider/model binding. Inventory existing profile consumers before changing behavior.
2. **Blackboard integration audit and convergence:** map every collaboration path across CouncilLoop, CouncilService, engineering collaboration, planning/orchestration, Judge, research, and Forge. Identify which paths already publish durable Blackboard artifacts and which still exchange transient context or direct provider outputs. Keep the visible debate experience while converging collaboration state on the canonical Blackboard.
3. **Universal same-problem seat work:** ensure all three seats independently receive the same objective and authorized shared context, with independent-first analysis. Capability profiles may influence approach but cannot partition the problem or block cross-domain contributions.
4. **Reactive collaboration coverage:** extend durable Blackboard work items and protocol-governed scheduling to the remaining collaboration stages, including independent review and challenge generation where appropriate. Preserve bounded concurrency, budgets, idempotency, leases, provenance, version checks, and explicit unresolved dissent.
5. **Judge/Blackboard alignment:** ensure Judge decisions, observations, pauses, user questions, and public-facing synthesis are based on canonical Blackboard state and durable events. Keep private working notes and restricted orchestration state out of public presentation unless an authorized audit view explicitly exposes them.
6. **Research capability preservation and expansion:** retain the current Wikipedia, Semantic Scholar, and Reddit adapters; define a common seat research/tool contract that allows additional appropriate sources without hard-coding a seat to one source or research domain.
7. **Conversation-mode completion:** stabilize the contextual/conversational experience first, including shared context, visible deliberation, Judge mediation, Blackboard provenance, and user inspection of the paper trail.
8. **Code-mode design and implementation:** after the conversation/context foundation is stable, design the parallel code workspace on the same Blackboard substrate and integrate repository artifacts, diffs, review, verification, and authorized Forge handoff.
9. **Security and accountability:** enforce private workspace access at the API/service boundary; separate public deliberation, private seat context, internal orchestration state, and auditable event history. Ensure audit access is explicit and does not expose private working content by default.
10. **Evaluation and live-model validation:** test same-problem coverage, perspective diversity, justified revision, research usefulness, unresolved dissent, Blackboard replay/rebuild, bypass prevention, latency, rate limits, and zero-cost provider constraints using the actual free live-model configuration.

### 7. Explicit exclusions for this milestone

- No federation runtime, inter-instance bridge, cross-Blackboard translation protocol, or network exchange between independent CoE deployments. Those belong to a later milestone after multiple independently operated CoE instances exist.
- No permanent functional assignment of Architect, Contrarian, or Catalyst to separate problem components.
- No removal or replacement of the evolving 3C capability/profile architecture without a separate audit and design decision.
- No removal or overwrite of existing seat-associated research adapters.
- No automatic Forge execution, patch application, promotion, or deployment merely because a seat or Judge recommends it; existing authorization boundaries remain in force.

**Current milestone objective:** make one CoE instance a genuinely Blackboard-mediated, Judge-governed, three-perspective collaboration system, with conversation/context as the immediate focus and code as the next parallel workspace built on the same substrate.

## Current alignment update — 2026-12-28

**Status:** Direction locked; this update records planning intent and does not claim new implementation.

- **Current system:** CoE is one Council instance with three deliberative seats and the Judge seat. Federation is a later endgame involving multiple independently running CoE instances and a future inter-instance bridge protocol. Do not describe the current Blackboard milestone as federation enforcement.
- **Judge:** The Judge is the public/user-facing and seat-facing supervisory seat. It decides when to listen to the user, when to let deliberation continue, what to surface, and how to present the seats’ work coherently. The visible debate is intentional; the user is not expected to participate in its unfiltered conversational traffic.
- **Seat identity:** Architect, Contrarian, and Catalyst are cognitive orientations, not job titles or functional partitions. All three seats receive the same objective and independently work on the whole problem. Their orientation influences approach and emphasis, not permission or exclusive responsibility.
- **Dynamic profiles:** Existing task-specific profiles, dispositions, and evolving assignments are retained as a capability/lens pool. Any seat may dynamically adopt useful capabilities, combine them, or shift them as the task develops. Do not delete these profiles or bind them exclusively to a named seat as a cleanup shortcut.
- **Research:** Preserve the existing seat-associated research adapters and their distinct retrieval character (Wikipedia, Reddit, Semantic Scholar). Do not replace them with one generic shared search path. Their current implementation is retrieval-adapter based; richer independent tool selection can be developed later.
- **Sequence:** The immediate implementation priority is contextual/conversational CoE: Judge-mediated user interaction, all-seat shared problem context, visible deliberation, canonical Blackboard collaboration, private seat working context, and accountable event history. Code mode is the next major workspace, not the first one. It should operate in parallel with conversation on the same Blackboard substrate, with cross-linked artifacts and Judge-governed transitions.
- **Blackboard-Centric Enforcement:** The audit found the RunStore-backed Blackboard and reactive negotiation infrastructure, a separate CouncilLoop-local projection, and engineering collaboration paths that are not yet universally Blackboard-mediated. The next implementation target is to converge these collaboration paths on the canonical Blackboard without removing visible debate or destabilizing existing working features.
- **Not in scope yet:** Federation runtime, cross-instance bridge protocol, or a multi-CoE network.

**Next concrete action:** Design and implement contextual/conversational Blackboard convergence, including the shared state contract between CouncilLoop and the RunStore-backed Blackboard. Keep the code workspace as the following workstream, and federation deferred. Preserve existing research adapters and seat capability profiles throughout; use narrow refactors with regression tests, not a broad rewrite.

## Tactical implementation plan

The active execution plan for the current Blackboard-Centric Enforcement milestone is [CouncilLoop-to-Canonical-Blackboard Convergence](COUNCILLOOP_BLACKBOARD_CONVERGENCE_PLAN.md). It defines the baseline audit, shared-state contract, vertical-slice migration, enforcement, security/recovery validation, and milestone exit criteria. This tactical plan does not change the deferred sequencing for code workspace or federation.


The Phase 2 state/event/visibility contract is documented in [CouncilLoop Shared-State Contract](COUNCILLOOP_BLACKBOARD_SHARED_STATE_CONTRACT.md), linked from the tactical convergence plan. It specifies one RunStore event substrate with distinct mode-specific projections, rather than forcing conversational turns into engineering contribution schemas.



## Self-Referential Code Review and Human-Gated Improvement Loop (2027-01-02)

**Status: Locked next engineering milestone; implementation not yet started. This planning decision grants no source-write or execution authority.** This workstream advances the code workspace from pasted-snippet critique to a bounded, provenance-first loop in which CoE can inspect explicitly authorized source, identify defects, propose concrete patches, and hand an exact proposal to a human for approval. It builds on the existing Blackboard/RunStore, draft-compiler, Project Execution Graph, and Forge boundaries; it must not create a parallel self-modifying agent.

### Target closed loop

A human or confirm-first conversation identifies an authorized scope. CoE reads verified source and supplies the exact text to all three deliberative seats. The seats produce structured findings and patch proposals with evidence. The host validates every path, line range, source hash, scope ceiling, and provenance field. The human reviews the exact proposal identified by its draft hash. If approved, the proposal may be handed to an already-authorized execution path; approval of a proposal or graph is not itself execution authorization. Verification evidence and the applied artifact hash are then recorded for later review.

This is assisted self-improvement, not autonomous self-modification. No silent file writes, policy self-rewrite, credential access, or bypass of human authorization is permitted.

### Phase 0 — Freeze the research-packet and patch-proposal contract

Define typed contracts for source evidence, findings, and patch proposals, following the existing draft-compiler pattern.

Required evidence/proposal fields:
- Repository-relative path and a host-verified, 1-based line range.
- Claim classification: defect, hypothesis, or tradeoff.
- Exact quoted source excerpt and SHA-256 of the file as read.
- Severity, rationale, concrete next action, and change risk.
- A unified diff or equivalent structured edit, tied to the source hash.
- Provenance: source run ID, RunStore head sequence, seat/provider/model snapshot, and draft hash.

The model may suggest logical keys and content; the host assigns stable IDs and validates all structure against explicit ceilings. Reject invented paths, out-of-range lines, excerpts not present in supplied text, stale hashes, and malformed or oversized edits. Persist proposals as typed collaboration events using the established RunStore-authoritative / rebuildable-Blackboard pattern.

### Phase 1 — Explicit, read-only source auto-feed

Add a narrowly scoped source-reading adapter alongside the existing research infrastructure (candidate location: `src/research/source.ts`, or an appropriate `src/intelligence/` module after source-tree audit). It is not a general crawler and must not accept arbitrary filesystem targets.

- Accept only a human-authorized, explicit scope: one file or a bounded list of repository-relative paths beneath an allowed root.
- Enforce path normalization, traversal/symlink protections, file-count and byte limits, and a deny list covering `.env`, credentials, provider stores, local settings, and other secrets.
- Compute SHA-256 at read time and attach the exact text or bounded excerpt plus hash to the evidence bundle.
- Require every finding to cite the supplied source hash and verified line range.
- Trigger only through a confirm-first conversation route or an explicit user-selected code-workspace action. Never read implicitly.
- Remain read-only; no write, patch, shell, or Forge capability is added in this phase.

The adapter should feed the same evidence-bundle contract consumed by code-lens proposal, critique, and synthesis prompts. Preserve the existing research-off behavior and keep source-code inspection distinct from external research adapters.

### Phase 2 — Structured patch proposal, compilation, and persistence

Extend code-lens synthesis or add a dedicated post-synthesis stage that emits the Phase 0 typed contract. Compile untrusted model output through a host validator modeled on the existing Project Execution Graph draft compiler.

The compiler must:
- Reject paths or line ranges not present in the authorized source packet.
- Require the source hash to match the exact read-time hash.
- Enforce ceilings for files touched, diff bytes/lines, and edit scope.
- Attach source run, event-head sequence, provider/seat snapshot, and draft hash.
- Fail closed on stale source, invalid provenance, malformed diffs, or unverifiable claims.

Persist the proposal through the established Blackboard append pattern, with RunStore remaining authoritative. Expose a local review/approval API consistent with the existing Project Execution Graph API: retrieve the exact proposal and approve only when the submitted draft hash matches. Approval records a decision; it does not execute or apply the patch.

### Phase 3 — Human-gated application and verification

Reuse the existing authorization boundaries rather than introducing a shortcut.

Preferred initial path: an approved, hash-matched patch becomes an input to an already-armed Forge bridge. Forge retains its independent execution authorization and repository allowlist. A later alternative may represent a patch as a single-task Project Execution Graph targeting Forge or a workspace-apply adapter, but graph approval must remain distinct from execution authorization.

After application:
- Record the resulting artifact/file hashes and execution provenance on the Blackboard/RunStore.
- Run the authorized verification suite and persist command identity, scope, outcome, and test evidence.
- Require explicit milestone acceptance before treating the change as successful.
- Preserve a rollback path to the previously verified artifact. A failed build, test, provenance check, or acceptance gate must not be promoted.

Production autonomy remains disabled. The policy evaluator and authorization policy cannot rewrite themselves.

### Phase 4 — Self-architecture planning

Only after Phases 1–3 are implemented and exercised on real, bounded CoE changes should the existing three-seat + Judge flow be allowed to propose Project Execution Graphs containing tasks such as inspect module, identify defect, propose patch, cross-review, implement through Forge, and verify.

The graph remains proposed until human plan approval. Execution still requires a separate authorization, and milestone acceptance remains separate again. Dynamic seat profiles and attention lenses may be adopted by any seat for code review, architecture, testing, or other work without hard-binding functional ownership to a seat.

Federation and multi-instance coordination remain deferred until one instance can reliably complete and recover this loop.

### Non-negotiable guardrails

1. Every source read is explicit, bounded, hash-verified, and provenance-recorded.
2. Models cannot invent paths, lines, source content, or behavior absent from supplied evidence.
3. Exact draft-hash matching is required for review, approval, and handoff.
4. Analysis cannot reach modification without explicit human authorization; proposal approval and execution authorization are separate gates.
5. `.env`, credentials, provider settings, policy files, and other secrets are excluded from source auto-feed.
6. Fail closed on hash mismatch, stale source/run, invalid provenance, unverified claims, path escape, or ceiling violation.
7. Conversation and engineering remain distinct modes over the shared Blackboard substrate; transitions are explicit and Judge-governed.
8. Forge remains the separate execution authority. A Council or Judge recommendation is never execution authority.
9. Preserve the existing research adapters, dynamic capability profiles, and RunStore-authoritative event history.
10. Keep production autonomy disabled throughout this workstream.

### Execution order and acceptance milestones

1. **Contract first:** complete Phase 0 schemas, compiler invariants, event definitions, and tests.
2. **Single-file read-only proof:** implement Phase 1 for one explicitly allowed, non-sensitive source file; demonstrate exact hash and line provenance without any write capability.
3. **Proposal proof:** implement Phase 2 and show a valid proposal plus rejection tests for invented paths/lines, stale hashes, oversized diffs, and invalid provenance.
4. **Review/API proof:** demonstrate exact-draft-hash retrieval and approval, with approval producing no file changes and no Forge invocation.
5. **One bounded end-to-end exercise:** use a selected CoE source file (candidate: `src/councilLoop/session.ts`, subject to current-tree audit), have CoE inspect it, debate a small fix, and produce a verifiable proposal. Human approval is required before application.
6. **Authorized apply and rollback proof:** only after the preceding gates pass, hand off through the existing armed Forge path; verify, record artifact hashes, and demonstrate rollback/recovery.
7. **Broader self-architecture planning:** only after repeatable successful end-to-end exercises, expand to multi-file graphs and staged engineering workflows.

The first implementation target is the smallest read-only single-file vertical slice after the current Blackboard/Project Execution Graph baseline is reconciled against the live source tree. This plan records intended sequencing; it does not authorize source changes, Forge arming, patch application, policy activation, or federation.
### Baseline audit before implementation (2027-01-02)

The current tree already contains reusable pieces, but not the closed loop:
- Code Lens (`src/providers/codeLens.ts`) supplies evidence-discipline instructions for proposal, critique, and synthesis; it does not itself provide verified source access or a typed patch contract.
- Forge investigation (`src/forge/investigate.ts`) provides read-only repository inspection with path/symlink checks and secret-name filtering. Its current behavior selects files by category and question, limits each seat to three files, and truncates excerpts; it is not yet an explicit human-authorized single-file scope and does not attach read-time SHA-256/line provenance.
- Forge seat findings (`src/forge/seatFinding.ts`) validate basic JSON shape and cited file names, but do not yet enforce host-verified line ranges, exact source excerpts, or source hashes.
- Forge packet/diff-review/bridge components already provide investigation, review, bounded execution integration, and separate arming controls that should be audited and reused rather than replaced.
- Project Execution Graph draft/compiler, Blackboard, and RunStore provide relevant typed planning, durable event, and projection foundations. Their exact extension points still need a focused source audit.

This is a reuse-heavy integration task, not a greenfield subsystem. The estimate should be revised after Phase 0 contract design and the focused audit of the existing Forge/graph approval paths.



## General-Purpose Build and Delivery Platform (2027-01-02)

**Status: Strategic target and staged roadmap; this entry does not authorize execution, deployment, or changes to autonomy policy.** The self-referential code-review loop above is a foundational capability, not the final product objective. CoE is intended to become a general-purpose collaborative production system: given a human request, it should understand the work domain, clarify intent and constraints, design an appropriate solution, coordinate specialist reasoning, produce concrete deliverables, verify them, and—where the required execution and deployment adapters exist—deliver a running result. This applies to software and to other knowledge-work domains whose outputs can be safely represented, evaluated, and produced with available tools.

### Desired user experience

A user can ask CoE to build, create, research, analyze, design, or improve something without first knowing the internal task decomposition. CoE should:

1. Interpret the request and identify the domain, desired outcome, users, constraints, inputs, and definition of done.
2. Ask focused clarification questions where missing information materially affects scope or safety; otherwise state reasonable assumptions for confirmation.
3. Produce a structured scope and options, including tradeoffs, cost/resource implications, dependencies, risks, and what cannot yet be done.
4. Convene the Council with work-appropriate responsibilities. Architect, Contrarian, and Catalyst remain deliberative seats, not permanently fixed job titles; each can adopt a task-specific attention lens or mandate. Judge coordinates the interaction, checks completeness and evidence, and presents the consolidated decision to the human.
5. Compile the approved scope into a typed, dependency-aware Project Execution Graph with concrete deliverables, task owners/adapters, acceptance criteria, budgets, and checkpoints.
6. Execute only through authorized capability adapters with bounded permissions and observable progress.
7. Verify outputs against objective acceptance criteria, report failures and uncertainty honestly, and request human decisions when constraints or tradeoffs require them.
8. Present the completed artifact or running service, with provenance, test/validation evidence, operational status, and a rollback or recovery route where applicable.

The system must distinguish a proposal, an approved plan, an execution authorization, a completed task, a verified artifact, and an accepted deliverable. These states are not interchangeable.

### Domain and seat adaptability

Do not hard-code CoE as a software-only coding agent. The orchestrator should classify the work and select appropriate task contracts and adapters. Examples include:

- **Software engineering:** requirements, architecture, source changes, tests, builds, packaging, deployment, monitoring, and rollback.
- **Research and analysis:** source discovery, evidence appraisal, synthesis, reproducible analysis, and reports.
- **Design and planning:** alternatives, specifications, prototypes, evaluation criteria, and production-ready artifacts.
- **Operational and creative work:** plans, recipes, content, workflows, and other deliverables derived from user-provided constraints and verifiable references.

Seats should reason from the relevant domain context and their assigned responsibility. They do not need identical responsibilities in every task; the Council should assign and explain roles based on the work. Cross-seat challenge and independent review remain available. Domain-specific competence must be evidenced rather than assumed, and the system must disclose when an output requires external expertise, physical testing, regulated review, or capabilities it does not possess.

### Software build-to-running-service capability

A Vercel-like experience requires a complete, provenance-bound delivery path, not just a planner or code generator. The following capabilities must be developed as distinct, testable layers:

**A. Intent-to-specification and planning**
- Reliable natural-language intake, scope clarification, assumption tracking, and definition-of-done generation.
- Convert a confirmed scope into a typed Project Execution Graph without requiring the user to manually convene a full planning session.
- Include task dependencies, work products, responsible seat/adapter, acceptance tests, resource ceilings, and human decision points.
- Show options and explain tradeoffs before asking for plan approval.

**B. Workbench and bounded workspace execution**
- Provide a controlled workspace abstraction with explicit repository/project roots, read/write allowlists, path traversal and symlink protections, resource/time/attempt budgets, and auditable leases.
- Convert graph tasks into executable work items: inspect, create/edit files, run commands, install approved dependencies, build, test, package, and document.
- Keep Forge as the separate execution authority. A graph approval is not an execution grant; execution requires the distinct human authorization already specified.
- Support checkpointing, interruption recovery, idempotent task resumption, and preservation of uncommitted work.
- Do not grant a model unrestricted shell, filesystem, network, credential, or deployment access.

**C. Verification and quality gates**
- Bind every build and test result to the exact source/workspace revision and produced artifact hashes.
- Run deterministic checks where possible: type checks, lint, unit/integration tests, security scans, dependency/license checks, and application-specific acceptance tests.
- Have the Council review evidence and explain failures, but do not treat consensus or Judge approval as a substitute for executable tests.
- Fail closed when required checks are absent, stale, inconclusive, or tied to a different artifact.
- Support bounded repair iterations with explicit attempt budgets; return to the human when the budget is exhausted or a material scope change is needed.

**D. Preview, deployment, and operations**
- Add deployment adapters for selected targets (for example, a Vercel adapter for supported web applications), rather than assuming one platform fits every output.
- Support build artifacts, preview deployments, environment/configuration validation, health checks, logs, and observable deployment status.
- Keep secrets out of model context and source evidence. Use scoped secret references and provider-native authorization rather than exposing secret values.
- Separate preview from production promotion. Production deployment requires its own explicit authorization and acceptance gate.
- Record deployment IDs, source/artifact hashes, environment identity, health evidence, and promotion/rollback events.
- Provide rollback to a previously verified deployment and a recovery path when deployment or health checks fail.

**E. Operational control plane**
- Present one user-visible status view across plan, graph tasks, seat work, Forge execution, tests, artifacts, previews, deployment, and outstanding approvals.
- Make progress, blockers, retries, resource use, provider failures, and recovery state observable.
- Preserve RunStore as authoritative event history and Blackboard as a rebuildable projection. Every consequential action must have provenance and an attributable authorization.
- Support cancellation and safe shutdown without losing the event history or corrupting workspace state.

### Staged delivery sequence

1. **Close the self-review foundation:** complete the read-only source feed, typed findings/patch proposals, hash-bound approval, and a bounded Forge application/verification exercise described in the preceding workstream.
2. **First general build vertical slice:** select a small, non-production software project. Demonstrate natural-language intake → clarification → Council scope debate → typed execution graph → human plan approval → separate execution authorization → bounded workspace changes → automated tests/build → artifact hash → human acceptance. No deployment is required for this first proof.
3. **Reusable workbench:** generalize the successful vertical slice into task/adapter contracts, workspace leases, resource ceilings, checkpoint/recovery, bounded repair loops, and a status projection. Prove interrupted-run recovery and failure handling before increasing autonomy.
4. **Preview deployment:** add one deployment adapter for a selected supported target. Prove preview-only deployment, hash binding, health checks, logs, failure reporting, and rollback. Keep production promotion separately gated.
5. **Production delivery path:** add explicit production promotion authorization, environment/secret handling, operational monitoring, and rollback acceptance. Do not equate a successful build with a healthy deployed service.
6. **Cross-domain work adapters:** add non-software task contracts and tools incrementally, each with domain-specific evidence, validation, safety constraints, and human checkpoints. Do not assume that a software executor can safely execute physical-world or regulated work.
7. **Federated coordination:** only after a single CoE instance can reliably plan, execute, verify, recover, and deliver bounded work should multiple CoE instances coordinate production tasks. Federation must preserve one attributable authorization chain and shared provenance across instances.

### Acceptance standard for the first "build me an application" milestone

The milestone is not met merely because the Council writes plausible code or agrees that a plan is sound. A human should be able to describe a small application in ordinary language; CoE should clarify scope and constraints, present a reviewable plan, and—after the separate approvals—produce a working project in a bounded workspace. The system must run its own required build and tests, report exact results tied to the artifact hash, expose the result for human review, and preserve the ability to recover or roll back. Any missing capability, failed check, or unresolved assumption must be visible rather than represented as success.

### Governance invariants

- Human oversight remains in the system permanently. Increased reliability may reduce routine review burden, but it does not remove the final human-level approval for consequential changes or production actions.
- Plan approval, execution authorization, milestone acceptance, and production promotion are distinct decisions.
- Judge coordinates and evaluates evidence; it does not become an omnipotent executor or replace domain-specific validation.
- Seat role assignments are task-specific and explainable. No seat is treated as universally expert in every domain.
- The execution environment is least-privilege, bounded, observable, recoverable, and fail-closed.
- No self-rewrite of policy, credentials, approval requirements, or authorization boundaries.
- No claims of universal capability: CoE may only promise work supported by its connected tools, domain evidence, and verified execution adapters.
- Federation follows proven single-instance execution; it must not multiply unverified authority.

This general-purpose build-and-delivery target is broader than the initial self-review milestone. The self-review loop remains the next foundation slice; the first general software build vertical slice follows it. Preview and production deployment are later, separate capabilities.
