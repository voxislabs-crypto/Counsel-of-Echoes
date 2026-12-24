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
