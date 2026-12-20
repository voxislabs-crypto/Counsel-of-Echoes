# Workstream 3 — Intelligence and Council Capability Expansion

Status: W3.0 contracts and W3.1 deterministic projection/runtime event integration implemented and verified. W3.2 task profiles, capability catalog, and pure seat-plan resolver implemented and verified; runtime model substitution remains gated on verified capability records and explicit integration. W3.3 provenance-aware context packet builder is integrated into conversational completion and chamber input. Repository investigation outputs are now adapted from the existing explicitly authorized Forge investigation path into per-seat provenance-tagged context; existing Voxis Ollama sidecar outputs are adapted per seat without changing the sidecar call path or introducing CRC/MCC coupling. Prior-artifact adapter is now integrated: the chamber receives up to four recent, bounded, completed assistant artifacts from the current conversation (completed deliberation interpretations, completed Forge evidence, and structured assistant recommendations). Each item carries a message-level source reference, first-party provenance, retrieval timestamp, and a historical/non-authoritative purpose. Running, failed, user-authored, and cross-conversation content is excluded; no global artifact search or new persistence surface was added. W3.4 typed advisory input contract, non-voting context adapter, API submission, and optional chamber-form operator input are implemented; advisory provenance is recorded as `advisory.input`, all three seats receive bounded advisory context, and the existing three-seat quorum is unchanged. W3.5 typed engineering handoff packet and conversation event integration implemented and verified; downstream Forge invocation remains governed by existing bridge validation and arming checks. W3.6 deterministic routing/profile/permission release gate expanded to ten fixtures, including lookup clarification, explicit chamber clarification, Forge objective clarification, implicit engineering hold, and explicit research. The gate checks route, profile, engineering-action, and permission matches and reports zero unauthorized convenes, research, or Forge permissions. A runnable `npm run eval:intelligence` command is available. Blind baseline comparisons, model-quality measurements, latency measurements, and live capability-selection evaluation remain pending.
Repository: `X:\\Counsel-of-Echoes`
Inspected branch: `provider-apis-hardening-followup`
Inspected HEAD: `59912a1` (`feat: record competence routing in NEXT_STEPS`)

## Objective

Evolve the existing three-seat deliberation system into a task-aware intelligence orchestration system without replacing the chamber, weakening its authorization boundaries, or coupling it to Voxis's independent dual-regulator councils.

The system must distinguish ordinary contextual conversation from work that needs research, multi-seat deliberation, code/repository analysis, or authorized engineering execution. It must then assemble the appropriate context and select suitable provider/model assignments for each reasoning role.

## Current implementation baseline

### Already present

- Three fixed voting roles: GPT/Strategist, Claude/Analyst, and Grok/Ara (Chaos Gremlin).
- Independently persisted provider/model bindings for each seat. Supported providers are OpenAI, Anthropic, xAI, and Ollama.
- Per-run provider construction from saved bindings when no legacy mode override is requested.
- Credential-free provider/model/endpoint configuration snapshots on runs.
- Provider model discovery and a settings UI for manually assigning models to seats.
- A deterministic, confirm-first conversation router and a competence decision function with outcomes `respond`, `clarify`, `research`, `offer`, and `deliberate`.
- Separate engineering intent heuristics with task types `assessment`, `audit`, `plan`, `implement`, `prototype`, `debug`, and `test`.
- Explicit-lookup research using Wikipedia, Reddit, and Semantic Scholar adapters, normalized into evidence packets.
- A bounded council pipeline with typed proposals, critiques, synthesis, resolution traces, evaluation harness, and run persistence.
- A Voxis localhost context sidecar. It is contextual input/output integration, not a voting seat and not an external research provider.
- A Forge bridge with repository allowlists, action authorization, implementation arming, constrained invocation, and persisted engineering records.

### Important limitations / gaps

1. Provider/model assignments are independently configurable but manually selected and effectively static for a run. There is no task-conditioned seat-plan resolver that selects a profile based on required capabilities.
2. The conversation completer is separate from the three seat bindings. In live mode it selects the first configured provider in a fixed priority order; in Ollama mode it uses a fixed conversation model. It does not currently share the seat-binding resolver.
3. The competence router is primarily deterministic pattern routing. It distinguishes ordinary conversation, lookup, deliberation offers, and explicit deliberation, but does not produce a rich task/capability specification.
4. Engineering routing is a separate heuristic classifier in `forge/orchestration.ts`; it is not a unified task understanding layer with competence routing.
5. Context acquisition is fragmented across conversation history, optional lookup research, Voxis sidecar context, code-lens text supplied by the user, and Forge repository access. There is no single provenance-aware context plan.
6. Research adapters provide online evidence, but the current implementation does not establish universal browser/search/tool capabilities for every seat. Seat roles have fixed source assignments; provider connectivity is not the same as tool capability.
7. The advisory fourth input channel discussed conceptually is not implemented as a typed, first-class input. Voxis context is injected into proposals in the Ollama path; it is not a general guest submission with explicit provenance and non-voting semantics.
8. Forge handoff exists, but it is separate from chamber deliberation. A conversational recommendation is not an implementation packet, and a chamber verdict does not itself execute Forge. Preserve this distinction.

## Target architecture

### A. Task understanding / Intelligence Controller

Introduce a typed `TaskIntent` decision as the shared output of request understanding. It should describe, at minimum:

- intent class: `conversation | factual_lookup | research | decision | creative | architecture | code_review | engineering | memory_review`
- requested outcome and bounded objective
- complexity / consequence tier
- required capabilities (e.g. synthesis, current-web research, code reasoning, long-context analysis, structured output)
- context sources requested and permitted
- whether deliberation is useful, optional, or unnecessary
- whether clarification is required
- whether any external action is being requested
- authorization state, kept separate from inferred intent
- confidence and concise rationale

The controller may recommend a route; it must not grant permissions. Explicit authorization remains a separate policy input. If classification fails, preserve the current safe conversational fallback. Never infer permission to modify files, invoke Forge, access private context, or apply memory decisions from task classification alone.

### B. Capability catalog and Intelligence Adapter

Create a capability catalog independent of model names. Each provider/model candidate should have validated metadata such as:

- provider and model identifiers
- supported task capabilities
- context-window class and output limits, where known
- structured-output reliability / schema support, where known
- tool or web-search support only when actually implemented and verified
- modality support only when actually implemented and verified
- operational state: configured, enabled, tested, available
- cost/latency class only when grounded in configured or measured data

The Intelligence Adapter resolves a `TaskIntent` plus a task profile into a `SeatPlan`. A seat plan assigns a provider/model to each of the three stable reasoning roles, along with a role-specific mandate and required capabilities.

Resolution order:
1. Explicit per-run user selection, if valid and authorized.
2. A task-specific profile selected by policy.
3. Existing saved seat bindings as the default profile.
4. A safe configured fallback, otherwise return a clear configuration error.

The adapter must not silently substitute a weaker model. Every substitution must be recorded with its reason. It must produce an immutable per-run configuration snapshot so later settings changes cannot rewrite the history of a run.

Initial profiles should be few and testable: `general`, `research`, `creative_architecture`, `code_review`, and `engineering_plan`. Do not create a combinatorial model-selection system in the first increment.

### C. Context Orchestrator

Before a task reaches a conversation model or the chamber, build a typed `ContextPlan` describing which context sources are needed:

- current conversation summary and recent turns
- explicit user-provided material
- approved local files or repository scope
- external research evidence
- Voxis context, when configured and appropriate
- prior run/evaluation artifacts, when explicitly relevant

Each context item must retain source identity, retrieval time, trust/provenance, and bounded excerpt/content limits. The orchestrator should distinguish evidence from instructions and treat retrieved content as untrusted data.

Research should be capability- and intent-driven, but remain explicit/authorized under the current policy. Ordinary questions such as a casual preference question should not trigger the council or external research. A substantial website redesign request may require clarification, market/reference research, design architecture, and possibly code work—but those are distinct stages, not one automatic action.

### D. Council chamber contract

Keep the chamber's three voting seats and existing typed proposal/critique/synthesis pipeline.

Add a task profile / seat briefing layer that can vary:
- role mandate
- evidence requirements
- critique focus
- output expectations
- provider/model selection

The three seats remain the voters. A future advisory input channel may accept human or Voxis observations, but it must be typed, provenance-tagged, visible to all seats, and explicitly non-voting. It must not silently alter the vote threshold or become a fourth model participant.

Do not change the current 2-of-3 decision semantics unless a separately reviewed design justifies it.

### E. Forge handoff

Keep Forge as a separately authorized execution subsystem.

A task may produce:
- a conversational answer,
- a research/evidence report,
- a council verdict,
- a typed implementation packet,
- or an explicitly authorized Forge request.

These are different artifacts with different permissions. The Intelligence Controller may identify an engineering need and prepare a proposed handoff, but it cannot arm Forge or grant `implement` / `cloud` authorization. Preserve repository allowlists, implementation arming, explicit user invocation, and the rule that a verdict is not execution approval.

## Proposed implementation sequence

### W3.0 — Baseline and contracts
- Preserve the current local branch and untracked artifacts.
- Record current behavior with tests before refactoring.
- Define `TaskIntent`, `ContextPlan`, `CapabilityDescriptor`, `SeatPlan`, and `RoutePlan` schemas.
- Map existing competence, research, seat-binding, and Forge decisions into these contracts without changing behavior.

### W3.1 — Unified task understanding
- Introduce one orchestration entry point that composes the existing competence and engineering decisions.
- Keep deterministic policy gates authoritative.
- Add explicit cases for ordinary conversation, lookup, complex decision, creative/website architecture, code review, and explicit engineering requests.
- Add ambiguity/clarification and failed-closed tests.

### W3.2 — Capability catalog and adapter
- Build a registry from configured provider/model metadata.
- Add task profiles and deterministic seat-plan resolution.
- Keep current saved seat bindings as the default profile.
- Record selected profile, candidate set, capability rationale, and final assignments in the run snapshot.
- Add tests proving unavailable or unsupported capabilities cannot be claimed.

### W3.3 — Context orchestration
- Unify conversation, user-supplied, repository, external research, and Voxis context planning.
- Preserve source provenance and context limits.
- Keep research disabled unless the task policy and authorization allow it.
- Add tests for context omission, source failure, untrusted retrieved content, and bounded payloads.

### W3.4 — Advisory input and richer council briefs
- Add the non-voting advisory input contract.
- Pass role-specific briefs and task-specific evidence requirements into the existing three seats.
- Preserve the existing proposal, critique, synthesis, trace, and quorum contracts.
- Add replayable traces for the selected profile and advisory input provenance.

### W3.5 — Forge handoff quality
- Improve the typed handoff packet and mapping from architecture/code tasks to Forge task types.
- Keep read-only audit/assessment/plan distinct from mutating implement/prototype/debug.
- Require explicit user authorization for mutating actions and retain existing Forge safeguards.
- Test that ordinary conversation, council verdicts, and recommendations cannot invoke Forge accidentally.

### W3.6 — Evaluation and release gate
- Add blind comparisons against the current router and current seat assignments.
- Evaluate routing precision, unnecessary deliberation rate, missed deliberation rate, task completion quality, capability mismatch, latency, and failure recovery.
- Require regression results before enabling task-conditioned routing by default.
- Only after this workstream is accepted should the paused Voxis Rick shadow evaluation be reconsidered.

## Non-goals and boundaries

- Do not merge Counsel of Echoes with Voxis's Cognitive Regulation Council or Memory Consolidation Council.
- Do not add Voxis as a fourth voting seat.
- Do not replace the existing three-seat chamber.
- Do not allow the controller to execute code, mutate memory, or invoke Forge without explicit authorization.
- Do not claim web search, browser tools, multimodal input, or model capabilities that are not implemented and verified.
- Do not enable Rick's shadow collection as part of this workstream.

## Acceptance criteria

1. A casual contextual question stays in ordinary conversation without unnecessary research or council invocation.
2. A task requiring current evidence produces a provenance-tagged research plan and evidence bundle.
3. A creative/architecture task selects an appropriate task profile and seat plan without automatically executing code.
4. A code-review task requests or accesses only explicitly authorized repository context and produces a review artifact.
5. An engineering task can prepare a typed Forge handoff; mutating execution remains separately authorized and guarded.
6. Every run records its task intent, context plan, selected profile, seat assignments, substitutions, and authorization decisions without storing secrets.
7. The three-seat voting contract and existing run history remain backward compatible.
8. Regression evaluation demonstrates improvement over the current baseline without materially increasing unnecessary council use or unsafe action routing.
9. Voxis dual-regulator shadow work remains paused until the user explicitly reauthorizes it after the Council capability work is accepted.
