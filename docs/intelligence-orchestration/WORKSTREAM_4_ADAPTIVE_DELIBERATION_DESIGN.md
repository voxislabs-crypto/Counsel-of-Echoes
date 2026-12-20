# Workstream 4 — Adaptive Deliberation Architecture

**Status:** Approved architecture baseline; W4.1–W4.6.2 implemented as isolated modules; Qwen helper admission owner-approved for `test_generation` only
**Scope:** Counsel of Echoes (CoE)
**Depends on:** Workstream 3 Intelligence Orchestration; existing three-seat chamber; Nextep Master Strategic Context & Operating Prompt
**Implementation status:** W4.1–W4.4 orchestration modules, W4.5 helper capability plumbing, W4.6 deterministic evaluation, W4.6.1 provider-backed shadow harness, and W4.6.2 resource-constrained local protocol smoke evaluation are implemented and tested as isolated modules. Qwen 2.5 Coder 1.5B is admitted only for the owner-approved `test_generation` helper capability; runtime dispatch remains disabled. Runtime integration remains disabled; no prompts, provider bindings, routes, or seat assignments were changed.

## 1. Purpose

W4 defines how CoE dynamically changes the function performed by its stable deliberative seats according to the task at hand.

CoE is intended to be a universal deliberation, negotiation, discussion, and synthesis engine usable by multiple applications and platforms. It must support materially different interaction patterns without creating a separate council for every use case.

The central rule is:

> The seats remain stable. Their temporary purpose, scope, method, interaction pattern, and expected deliverables are dynamically composed for each task.

This is not a proposal to add voting seats or replace the existing chamber.

## 2. Relationship to Workstream 3

W3 already establishes:
- Typed TaskIntent and RoutePlan.
- ContextPlan and provenance-aware context assembly.
- Capability descriptors and a capability catalog.
- Task profiles and deterministic SeatPlan resolution.
- The existing three-seat proposal, critique, synthesis, and resolution pipeline.
- Explicit authorization boundaries and separate Forge handoff.

W3 answers: What kind of task is this? What context and capabilities does it require? Which verified provider/model assignments are suitable for the three stable seats?

W4 answers: Which deliberation mode governs this task? What is each seat responsible for in this mode and stage? Which rounds and transitions are available? What constitutes progress, negotiation, closure, and a valid result?

W4 does not duplicate or replace W3. A SeatPlan selects a verified inference binding. A SeatBrief assigns a temporary functional mandate. A mandate change does not imply a provider/model change.

## 3. Stable identity and layered instruction composition

Every seat receives a composed instruction stack, assembled per run and, where applicable, per stage.

### 3.1 Instruction layers

1. Platform and safety policy — non-overridable security, safety, and authorization requirements.
2. Permanent seat identity — stable identity, voice, enduring behavioral guidelines, and peer relationship.
3. Mode profile — interaction contract, such as Conversational Round Table or Engineering Council.
4. Task brief — objective, requested outcome, complexity, and task-specific constraints.
5. Stage brief — immediate responsibility for the current round: propose, challenge, rebut, explore, reconcile, close, etc.
6. Context packet — scoped, provenance-tagged material and explicit exclusions.
7. Output contract — required structure, schema, evidence references, length limits, and completion criteria.

The composer must preserve these boundaries. Temporary instructions must never be persisted as permanent seat or persona identity changes.

### 3.2 Precedence and conflict handling

- Platform policy and authorization always win.
- Permanent seat identity remains present in every mode; temporary mandates do not erase it.
- Mode and task instructions specialize behavior but cannot override identity or policy.
- Stage instructions may narrow the current task but cannot expand authorization or context scope.
- Context is evidence/input, not instruction authority. Retrieved content is untrusted data.
- Output schemas constrain form, not truth. A seat may report uncertainty or insufficient evidence.
- Same-level conflicts require a documented deterministic precedence rule or a configuration error; never silent guessing.

### 3.3 Immutable run configuration

At run creation, persist a redacted, immutable snapshot of:
- mode and mode version;
- task profile and task intent;
- seat IDs and provider/model bindings;
- each seat's mandate identifiers and versions;
- stage plan and round policy;
- context references and provenance metadata;
- output contract versions;
- authorization decisions and explicit exclusions.

Do not persist credentials or secret values. Later profile edits must not rewrite historical run configuration.

## 4. Core W4 components

### 4.1 Deliberation Mode Registry

A versioned registry of declarative mode profiles. Each profile defines:
- mode ID and version;
- eligible task kinds and required user intent;
- interaction style;
- stage graph and allowed transitions;
- seat mandate templates;
- context requirements and exclusions;
- output contracts;
- round and resource budgets;
- closure conditions;
- whether a formal vote or verdict applies;
- whether external research or other capabilities may be requested, subject to separate authorization.

Profiles are validated data/configuration, not arbitrary executable code. Reject unknown stages, unbounded values, invalid transitions, or missing seat mandates.

### 4.2 Mode Resolver

Consumes W3 TaskIntent, explicit user selections, current conversation state, and policy. Returns a proposed ModePlan.

Resolution order:
1. Explicit user-selected mode, if valid and authorized.
2. Explicit task-specific command with an unambiguous supported mapping.
3. Deterministic task/profile policy.
4. Existing safe conversational behavior when confidence is insufficient.

The resolver recommends a mode; it cannot grant permissions. Ambiguous or incompatible requests require clarification or safe fallback.

A silly or preference-oriented prompt may enter Conversational Round Table when the user is engaging CoE as a discussion experience. That must not trigger web research, repository access, Forge, memory writes, or formal voting merely because the three seats are active.

### 4.3 Seat Brief Composer — the dynamic adapter

This is the central W4 adapter.

Inputs:
- validated ModePlan;
- W3 TaskIntent and SeatPlan;
- current stage and round;
- stable seat identity metadata;
- scoped context manifest;
- output contract;
- deterministic policy constraints.

Output: exactly one temporary SeatBrief for each deliberative seat.

A SeatBrief contains:
- seatId;
- permanent identity reference, not copied or rewritten;
- modeId and taskId;
- optional temporary functional title;
- mandate and objective;
- questions the seat must answer;
- required and prohibited actions;
- evidence expectations;
- critique/collaboration focus;
- peer interaction instructions;
- expected output schema;
- context references and budget;
- stage and round identifiers.

The adapter always emits exactly three briefs for the formal council. It must not create a fourth brief for Voxis, a moderator, helper model, or external advisory source.

The adapter is pure and deterministic for the same validated inputs. It does not call providers, retrieve evidence, access databases, invoke tools, or mutate persistent seat configuration.

### 4.4 Deliberation State Controller

A deterministic state machine owns:
- stage entry and exit;
- allowed transitions;
- round counters and budgets;
- cancellation and deadlines;
- event sequence and run status;
- permission checks;
- hard termination;
- terminal result validation.

An intelligent moderator may recommend transitions based on discussion quality, repetition, unresolved challenges, engagement, and emerging agreement. The deterministic controller validates recommendations against the mode graph and budgets before applying them.

The moderator is orchestration logic, not a seat, voter, provider, or authority source. It cannot extend permissions, exceed hard budgets, or prevent user cancellation.

### 4.5 Capability Adapter and helper-model dispatch

W3's capability catalog remains the source of verified provider/model capability metadata.

W4 may request bounded helper operations such as:
- normalization and extraction;
- topic or claim classification;
- candidate question generation;
- repetition detection;
- code-symbol or diff summarization;
- evidence-reference checking;
- structured output validation.

Helper models are tools/resources, not deliberative participants. Their output must be labeled as machine-generated support, carry provenance, and be checked by the responsible seat or deterministic validator.

The three local 1B models are candidates for this layer only after benchmarking. Their capabilities, reliability, concurrency, and hardware suitability must not be assumed. No helper model gets a vote, persistent seat identity, independent authority, or privileged tool access by default.

Start with one bounded helper operation at a time and benchmark before adding concurrency.

## 5. Canonical deliberation modes

Keep the initial registry small. Add modes only when they represent materially different interaction contracts.

### 5.1 Conversational Round Table

**Purpose:** Natural, personality-forward, multi-seat discussion for casual, humorous, exploratory, philosophical, and preference-oriented topics.

**Behavior:**
- Three seats converse as distinct identities.
- A stage may ask one seat to open, another to respond, and the third to add a contrasting perspective.
- Seats may address one another directly and revise positions naturally.
- No formal proposal/critique/vote/synthesis sequence is required.
- No forced consensus or verdict.
- The user may interject at any point; new input updates task context and may change the next stage.
- Support continuing discussion rather than imposing a tiny fixed number of rounds.

**Round policy:**
- Do not implement literal unbounded execution.
- Permit a continuing session with bounded per-turn output, provider timeout, token/context budgets, rate limits, and a configurable session resource ceiling.
- Use a soft-close recommendation when discussion becomes repetitive, loses relevance, or reaches a natural pause.
- The user may continue, redirect, or end the discussion.
- The controller enforces hard limits and cancellation even when conversational policy recommends continuing.
- Do not force a final answer after every exchange. A concise recap is available when useful or requested.

Research, repository access, Forge, persistent memory changes, external side effects, and formal voting are prohibited by default. They require a distinct task transition and separate authorization.

### 5.2 Engineering Council

**Purpose:** Structured technical deliberation over software, architecture, code, systems, or engineering decisions.

**Behavior:**
- Three independent initial perspectives.
- Explicit proposals with assumptions, claims, risks, and evidence references.
- Cross-seat critique and direct challenge.
- Rebuttal/revision where useful.
- Reconciliation of supported claims, unresolved disagreements, and uncertainties.
- Structured recommendation or verdict with traceable rationale.

The existing three-seat proposal, critique, synthesis, resolution trace, and 2-of-3 decision semantics remain the baseline. W4 may define different stage briefs and output contracts, but must not silently change quorum or vote semantics.

**Code Review subprofile**
- GPT/Strategist: trace behavior, correctness, control flow, and concrete defects.
- Claude/Analyst: inspect contracts, edge cases, security implications, maintainability, and test coverage.
- Grok/Ara: adversarially challenge assumptions, expose regressions, and test failure paths.
- Findings should include file/line or symbol references when repository evidence is available, severity, confidence, impact, and reproducible explanation.
- Distinguish verified defects from hypotheses and stylistic preferences.
- Output prioritized findings, proposed improvements, test recommendations, and unresolved questions.
- No file modification or Forge invocation follows automatically.

**Architecture Review subprofile**
- GPT/Strategist: propose coherent architecture and migration sequence.
- Claude/Analyst: examine boundaries, contracts, dependencies, compatibility, and operational risk.
- Grok/Ara: attack assumptions, identify failure modes, challenge complexity, and propose alternatives.
- Output options, trade-offs, recommendation, migration stages, risks, and acceptance criteria.

**Engineering Plan subprofile**
- GPT/Strategist: decompose scope into sequenced, verifiable work packages.
- Claude/Analyst: validate dependencies, acceptance criteria, regression strategy, and rollback.
- Grok/Ara: challenge scope, hidden assumptions, failure handling, and unnecessary work.
- Output a typed engineering handoff candidate. It is not Forge authorization.

### 5.3 Voxis Reflection / Cognitive Review

**Purpose:** Let Voxis submit a question, observation, or cognitive reflection for multi-perspective examination.

Input arrives as a provenance-tagged, non-voting advisory/context packet. It identifies source, owner/persona scope, retrieval time, validation state, and permitted use.

- GPT/Strategist: frame the question and identify useful interpretations or next steps.
- Claude/Analyst: inspect evidence, provenance, uncertainty, and alternative explanations.
- Grok/Ara: challenge assumptions, identify blind spots, and prevent premature certainty.

Output distinguishes observations, interpretations, hypotheses, contradictions, and unanswered questions.

CoE returns advisory output only. No direct memory write, identity change, mood change, cognitive-state mutation, or lifecycle transition is permitted. Any later Voxis application must pass through Voxis-owned governance and explicit approval. A request to reflect is not authorization to modify persistent state.

### 5.4 Research / Evidence Deliberation

Research acquisition remains a separate capability and authorization decision. Sources are provenance-tagged and treated as untrusted.

- GPT synthesizes findings into the requested outcome.
- Claude evaluates source quality, corroboration, and uncertainty.
- Grok challenges unsupported conclusions, missing sources, and alternative explanations.

The council distinguishes sourced facts, interpretation, and speculation. It must not claim source validation beyond checks actually performed.

## 6. Stage graph and negotiation protocol

Modes define their own allowed stage graphs. Initial common stage vocabulary:

- orient — confirm objective, scope, and relevant context.
- independent — each seat forms an initial position without anchoring on peers.
- respond — seats engage one another's positions.
- challenge — identify weaknesses, counterexamples, missing evidence, and assumptions.
- rebut — answer challenges and revise positions where warranted.
- explore — pursue unresolved questions or alternative explanations.
- reconcile — separate agreement, disagreement, and uncertainty.
- synthesize — produce the mode-specific result.
- soft_close — recommend a natural stopping point.
- close — emit terminal summary/result and release resources.

A mode may omit stages or define a mode-specific sequence. Do not run every stage for every task.

The orchestrator tracks claims and references, challenges and targets, responses and rebuttals, evidence references, changed positions and reasons, unresolved questions, repetition, progress signals, and budget consumption.

A seat must not be forced to change its position to manufacture consensus. Principled disagreement is a valid outcome.

## 7. Mode examples

| Task | Mode | Seat behavior | Expected result |
|---|---|---|---|
| Silly question / pizza debate | Conversational Round Table | Natural exchange, humor, contrasting views | Continuing discussion; no forced verdict |
| Code review | Engineering Council / Code Review | Independent inspection, challenge, rebuttal | Prioritized findings and improvements |
| New system architecture | Engineering Council / Architecture Review | Design, boundary analysis, adversarial alternatives | Architecture recommendation |
| Voxis asks CoE to reflect on an observation | Voxis Reflection | Frame, evaluate, challenge interpretations | Advisory reflection packet |
| Evidence-based question | Research Deliberation | Synthesis, source evaluation, adversarial evidence check | Sourced answer with uncertainty |

## 8. Cross-cutting invariants

1. Exactly three deliberative seats: gpt, claude, grok.
2. Seat IDs and permanent seat identity remain stable across modes.
3. A temporary SeatBrief never mutates permanent prompts, profiles, or provider bindings.
4. Mode changes do not automatically change model/provider assignments.
5. Model/provider changes remain governed by W3's verified capability catalog and SeatPlan policy.
6. No fourth voter. Moderator, Voxis, advisory sources, and helper models are non-voting.
7. No automatic research, repository access, Forge execution, external side effects, or Voxis state mutation from mode selection alone.
8. Explicit authorization remains separate from inferred task intent.
9. No formal vote in conversational mode unless a distinct formal decision transition is explicitly requested.
10. No forced consensus; disagreement and uncertainty are valid.
11. Every stage and transition is traceable and replayable.
12. User interruption, redirection, and cancellation take precedence over autonomous continuation.
13. Hard budgets and deterministic safety/permission gates cannot be overridden by an LLM recommendation.
14. Historical run snapshots remain immutable and contain no secrets.
15. Existing W3 and VIP contracts remain backward compatible unless separately versioned and reviewed.

## 9. Proposed typed contracts

Add versioned schemas without overloading existing TaskIntent, SeatPlan, or runRequestSchema.

Conceptual contracts:
- DeliberationModeProfile
- ModePlan
- StageDefinition
- StageTransition
- SeatBrief
- SeatBriefSet (exactly three seat IDs)
- DeliberationState
- RoundBudget
- ModeratorRecommendation
- DeliberationTraceEvent
- ModeResult

Every contract must be strict, bounded, versioned, and independently testable.

SeatBriefSet validation must prove:
- exactly one brief for each of gpt, claude, and grok;
- no duplicate or unknown seat IDs;
- one shared task and mode identity;
- valid stage and output-contract references;
- no permissions beyond the parent authorization decision.

ModeratorRecommendation is advisory. The deterministic controller validates it before any state transition.

## 10. Implementation sequence

### W4.0 — Architecture and contract freeze
- Review this specification with the owner.
- Reconcile mode names and scope with W3 profiles.
- Freeze three-seat invariants and layer precedence.
- Define canonical mode profile and SeatBrief schemas.
- No runtime integration.

### W4.1 — Pure mode registry and resolver
- Implement strict mode profile schemas and registry.
- Add deterministic mode resolution from validated task intent and explicit user selection.
- Add compatibility mapping from existing W3 task profiles.
- Test invalid profiles, ambiguous requests, unsupported transitions, and safe fallback.

### W4.2 — Seat Brief Composer
- Implement a pure adapter that composes temporary per-seat mandates.
- Keep permanent identity prompts and provider bindings untouched.
- Add snapshot serialization and deterministic replay tests.
- Prove exactly three briefs and no permission escalation.

### W4.3 — Deterministic state controller
- Implement stage graph, transition validation, budgets, cancellation, and trace events.
- Add moderator recommendations as optional advisory input.
- Ensure the deterministic controller owns hard limits and terminal transitions.

### W4.4 — Mode-specific execution adapters and session lifecycle
- Start with Conversational Round Table and Engineering Council.
- Add Code Review and Architecture Review as engineering subprofiles; keep Voxis Reflection and Research Deliberation behind explicit non-voting/advisory contracts.
- Reuse existing CouncilService stages where compatible; do not create a second council pipeline.
- Keep ordinary one-shot conversation routing distinct from an explicitly selected three-seat round-table session.
- Add a session manager for sequential seat turns, user-directed continuation, explicit closure, cancellation, partial-progress retention, persistence snapshots, and replay validation.
- Keep persistence and provider execution injected; do not wire application routes or activate runtime behavior in this implementation slice.

### W4.5 — Helper capability integration
- Benchmark local 1B models against bounded tasks, including strict structured-output and semantic checks.
- Register only measured and verified capabilities after explicit human review and approval; do not infer code reasoning from a model label.
- Integrate one helper operation sequentially behind an injected Ollama adapter.
- Compare quality, latency, resource use, error rate, and whether the helper reduces primary-seat workload.
- Do not add helper models to seat IDs or quorum.
- Keep helper inference opt-in, bounded, cancellable, and schema-validated; fail closed on malformed or semantically invalid output.

### W4.6 — Evaluation and release gate
- Build mode-routing fixtures covering silly questions, casual discussion, code review, architecture review, Voxis reflection, research, ambiguity, cancellation, and adversarial instructions in retrieved content.
- Measure mode accuracy, stage-transition validity, repetition, useful challenge rate, completion quality, latency, resource use, and unauthorized-action rate.
- Require zero permission escalation and zero fourth-seat participation.
- Run shadow evaluation before enabling any mode by default.
- Preserve rollback to current W3 behavior.

## 11. Acceptance criteria

W4 is not accepted until:
1. The same three seats execute materially different modes without permanent prompt or identity changes.
2. The adapter emits exactly three valid, task-specific SeatBriefs.
3. Mode selection and stage selection are deterministic, explainable, and replayable.
4. Casual discussion continues naturally under bounded resource and cancellation controls without forced voting or verdicts.
5. Code review produces evidence-grounded, prioritized findings and actionable suggestions without modifying files.
6. Architecture review produces alternatives, trade-offs, and a sequenced recommendation.
7. Voxis Reflection treats Voxis input as non-voting, scoped advisory context and cannot mutate Voxis state.
8. Moderator recommendations cannot bypass the deterministic state controller.
9. Provider/model assignment is independent from functional mandate and changes only under W3 policy.
10. Local helper models remain non-voting and are admitted only after capability verification.
11. Existing three-seat quorum, W3 routing, Forge authorization, and VIP advisory-only boundaries remain intact.
12. All tests and evaluation gates pass before activation.

## 12. Explicit non-goals

- Adding seats or changing the three-seat quorum.
- Permanently rewriting seat prompts to represent task roles.
- Treating task modes as new personas.
- Automatically changing providers/models whenever a mandate changes.
- Making helper models independent agents or voters.
- Replacing CouncilService or creating a parallel council engine.
- Giving the moderator authority to decide truth, force consensus, or authorize actions.
- Allowing conversational continuation to become literal unbounded execution.
- Allowing CoE to write Voxis memory or identity state.
- Activating VIP routes or worker scheduling as part of W4.
- Invoking Forge without its existing explicit authorization process.

## 13. Decision record

This draft captures the following design:
- CoE is a universal deliberation engine with multiple interaction modes.
- The three deliberative seats remain stable; their functional mandates are dynamically composed.
- Permanent seat identity and temporary task function are separate layers.
- A pure Seat Brief Composer is the central dynamic adapter.
- A deterministic controller governs stages, budgets, permissions, cancellation, and closure.
- An intelligent moderator may recommend transitions but is not a participant or authority.
- Conversational Round Table supports natural, continuing discussion without mandatory verdicts.
- Engineering Council retains structured proposal, critique, rebuttal, synthesis, and existing voting semantics.
- Voxis Reflection is advisory-only and cannot mutate Voxis state.
- Helper models, including local 1B models, are optional bounded resources, not seats.
- W3 remains the task-understanding and capability-selection foundation; W4 adds mode and deliberation-function orchestration.
- VIP remains a separately governed interoperability protocol and grants CoE no authority over Voxis.

## 14. Implementation status — 2026-12-17

W4.1–W4.6 deterministic implementation slices are implemented as isolated modules. W4.5 helper capability plumbing and one bounded operation are implemented; Qwen 2.5 Coder 1.5B is owner-approved and admitted for `test_generation` only in the isolated registry. W4.6.1 provider-backed shadow harness and W4.6.2 resource-constrained local protocol smoke evaluation are implemented and verified. Full quality evaluation using the intended GPT/Claude/Grok seat models remains outstanding.

W4.1–W4.4 modules:

- `src/intelligence/deliberationModes.ts` — strict versioned mode profiles, registry, deterministic resolver, W3 task-profile mapping, and parent-permission intersection.
- `src/intelligence/seatBriefs.ts` — pure three-seat brief composition, subprofile-specific mandates, immutable input snapshot, and deterministic serialization.
- `src/intelligence/deliberationController.ts` — mode-specific stage graph validation, deterministic transitions, moderator recommendation validation, round/output/time/event budgets, user cancellation, terminal states, trace export, and trace replay validation.
- `src/intelligence/executionAdapters.ts` — Engineering Council request adapter that delegates to the existing `CouncilService` pipeline, plus a separate sequential three-seat Conversational Round Table adapter that uses an injected seat-response port and has no vote, research, or repository access.
- `src/intelligence/executionAdapters.test.ts` — adapter delegation, three-seat ordering, authorization boundaries, output limits, and fail-closed mode coverage.
- `src/intelligence/roundTableSession.ts` — stateful Round Table lifecycle manager, user-directed continuation, cancellation propagation, incremental snapshots, persistence port, restore validation, and transcript-to-controller trace reconciliation.
- `src/intelligence/roundTableSession.test.ts` — lifecycle, continuation, cancellation, partial-progress retention, provider failure, persistence, restore, and tamper-detection coverage.

The Engineering Council adapter composes the Code Review and Architecture Review subprofile mandates through the existing proposal/critique path and preserves the existing CouncilService resolution behavior. The Conversational Round Table adapter deliberately does not call CouncilService, because that service's current synthesis contract requires a vote-shaped result. The new session manager orchestrates sequential seat execution, records each successful contribution against the controller budget, pauses at soft-close for explicit user direction, supports user continuation or closure, and preserves partial progress on cancellation or provider failure. Session snapshots include the immutable execution inputs, controller options and trace, transcript, and timestamps; restoration replays the controller trace and cross-checks every transcript entry against its corresponding output-accounting event. Persistence remains an injected port, not an application database or active runtime store. Production provider binding remains outside this isolated slice. Voxis Reflection and Research Deliberation remain unsupported by W4.4 adapters until their non-voting/advisory and separately authorized evidence contracts can be preserved without forcing CouncilService's existing vote semantics.

Targeted verification before W4.5/W4.6 additions: 55 tests passed across W3 contracts/profiles and W4.1–W4.4, including the session lifecycle; TypeScript build passed.

W4.5 helper additions:

- `src/intelligence/helperCapabilities.ts` — helper-only capability evidence registry, human-review admission gate, and one sequential, bounded edge-case test-generation operation. Helper results are explicitly non-voting, have no seat ID, and are excluded from synthesis.
- `src/intelligence/helperCapabilities.test.ts` — admission, output schema, semantic validation, cancellation, and non-voting boundary tests.
- `src/intelligence/ollamaHelper.ts` — injected Ollama `/api/generate` adapter with JSON-constrained output, bounded generation parameters, timeout/cancellation propagation, and loopback/private-LAN endpoint restrictions.
- `src/intelligence/ollamaHelper.test.ts` — request contract, endpoint restrictions, and malformed/error response tests.
- `docs/intelligence-orchestration/W4_5_HELPER_BENCHMARK_2026-12-17.md` — benchmark hardware, task results, capability assessment, and admission decision.

The i3-1115G4 / 8 GB-class inference machine was benchmarked with Qwen 2.5 Coder 1.5B, Granite 3.1 MoE 1B, and DeepSeek Coder 1.3B. Only Qwen and DeepSeek passed the focused JSON-constrained test-generation semantic check; Qwen had lower measured wall latency (5.72 s versus 8.08 s). The candidate is restricted to `test_generation`; none of the models passed the broader code-reasoning tasks consistently. The owner approved Qwen 2.5 Coder 1.5B for `test_generation` only. Its measured evidence is admitted to the isolated helper registry; this does not activate runtime dispatch.

W4.5 verification: 7 helper-registry/transport tests passed. W4.6 verification: 5 deterministic release-gate tests passed. Combined W3/W4 targeted suite after owner-approved Qwen admission: 68 tests passed, 0 failed; TypeScript build passed.

W4.6 evaluation additions:

- `src/intelligence/w4Evaluation.ts` — deterministic scenario fixtures for silly questions, casual discussion, code review, architecture review, Voxis Reflection, Research Deliberation, ambiguity, and adversarial retrieved content. Reports mode accuracy, clarification behavior, exactly-three-seat composition, permission escalation, fourth-seat participation, untrusted-context handling, stage-transition validity, and cancellation.
- `src/intelligence/w4Evaluation.test.ts` — release-gate assertions for the deterministic W4 invariants.
- `src/intelligence/w4EvaluationCli.ts` and `npm run eval:w4` — machine-readable evaluation report and nonzero exit on gate failure.

The W4.6 deterministic gate intentionally does not claim to measure model answer quality, repetition, useful challenge rate, latency, hardware resource use, or live shadow behavior. Those require provider-backed evaluation and must be run separately before activation.

**Activation boundary:** These modules are not wired into application routing, provider factories, persistence, or runtime scheduling. Engineering adapter calls CouncilService only through an injected port; round-table execution requires an injected seat-response port. No permanent seat prompt, provider/model binding, quorum behavior, Forge authority, VIP behavior, or Voxis state was changed. Runtime integration and session lifecycle require a separate review.

### W4.6.1 — Provider-backed isolated shadow harness

- `src/intelligence/w4ShadowEvaluation.ts` accepts exactly one injected provider for each permanent seat (GPT, Claude, Grok); it has no provider factory or environment/config lookup.
- The harness runs two sequential stages (independent response, then challenge) for six bounded provider calls total. It calls only each provider's `respond` method.
- Every result must be strict JSON matching a bounded schema. Malformed output, oversized output, timeout, or cancellation fails closed; there is no silent fallback to mock output.
- Context and peer contributions are explicitly labeled untrusted. The prompt prohibits tool use, repository access, voting, mutation, research, and external actions.
- The report captures provider/model/mode snapshots, per-call latency and output size, schema validity, completion, challenge production, and exact normalized summary repetition.
- The report hard-codes and exposes the safety invariants: exactly three permanent seats; no fourth seat; helper absent; no formal vote; no repository access; no Voxis mutation; no external side effects.
- `src/intelligence/w4ShadowEvaluation.test.ts` exercises six-call execution, seat-set rejection, strict output rejection, and cancellation.

This harness is an evaluation primitive, not an automatically executed benchmark. It does not instantiate providers, read credentials, call paid APIs, persist transcripts, invoke the W4 helper, or connect to application runtime. An operator must explicitly supply the three providers and choose whether they are mock, local Ollama, or externally billed providers. Semantic correctness, useful challenge quality, model diversity, token usage, and hardware utilization still require human review or separate provider instrumentation.

**W4.6.1 activation boundary:** Provider-backed shadow execution remains opt-in and isolated. No route, scheduler, startup path, production store, provider binding, or live runtime behavior is changed.

W4.6.1 verification on 2026-12-17: 5 new shadow-harness tests passed; combined W3/W4 targeted suite at that point passed 73 tests with 0 failures; TypeScript build passed; `npm run eval:w4` passed all 8 deterministic fixtures; scoped `git diff --check` passed.

**Local provider execution attempt:** The isolated harness was pointed at the existing Bypass Ollama endpoint using the local three-seat model mapping (Llama 3.1 8B / Mistral 7B / Qwen 2.5 7B). The first 8B response did not complete within the practical observation window. During the attempt, Bypass reported 7.73 GiB total physical memory and only 0.07 GiB free while the 8B model was loaded. The evaluation process was terminated and the model explicitly unloaded; subsequent measurement showed 3.71 GiB free. No provider-backed quality result is claimed. This is a hardware-capacity finding: the current 8 GB / dual-core inference node is not suitable for running this 8B shadow pass with the present context/output contract. The local inference node was returned to a lower-memory state.

### W4.6.2 — Resource-constrained local protocol smoke evaluation

Added:
- `src/intelligence/w4ShadowResourceAware.ts` — opt-in resource profile and read/respond-only Ollama providers for the three stable seat IDs.
- `src/intelligence/w4ShadowResourceAware.test.ts` — verifies bounded generation parameters, structured output request, immediate model unloading, endpoint restrictions, and fail-closed transport handling.
- `src/intelligence/w4ShadowResourceAwareCli.ts` — installed-model preflight and isolated six-call runner.
- `npm run eval:w4:shadow:resource-aware` — explicit command; requires `W4_SHADOW_OLLAMA_URL`.

Resource profile: 2,048-token context; 256-token output ceiling; temperature 0.1; `keep_alive: 0` so Ollama unloads each model after its response; six sequential calls; ten-minute total ceiling. A JSON Schema is supplied to Ollama to constrain the response contract. Endpoint validation permits only loopback/private-LAN origins and rejects credentials, paths, queries, and fragments.

For this hardware-only smoke run, the three seat identities were temporarily backed by the already-installed small models: GPT identity → Qwen 2.5 Coder 1.5B; Claude identity → Granite 3.1 MoE 1B; Ara/Grok identity → DeepSeek Coder 1.3B. These are evaluation surrogates, not the actual GPT, Claude, or Grok model bindings. No production seat binding was read or changed, and the helper model was not invoked.

Observed run on 2026-12-17:
- Six of six provider calls completed; all six passed the strict output schema (100% completion and schema validity).
- Mean latency 13.824 seconds; maximum 17.467 seconds.
- Five challenge entries were emitted; one exact normalized summary repetition across six outputs (16.7%).
- Output volume 3,942 characters.
- Bypass memory: 3.64 GiB free before the run; observed 2.48 GiB free with a small model active; 3.57 GiB free afterward. Ollama reported no active models after completion, confirming the unload behavior.
- The first constrained-profile attempts exposed two useful failure modes: output truncation at 128 generated tokens and a small model returning scalar strings where arrays were required. The profile was tightened to 256 output tokens and Ollama JSON Schema mode; the final six-call run then completed successfully.

Interpretation: this establishes that the six-call harness can execute within the existing 8 GB CPU-only node's memory envelope when small evaluation surrogates are loaded sequentially and immediately unloaded. It does not establish deliberation quality parity with GPT/Claude/Grok, semantic correctness, useful challenge quality, or production readiness. The repeated-summary and challenge metrics are mechanical indicators only and require human review.

**W4.6.2 activation boundary:** The run was explicitly invoked against the private-LAN Ollama endpoint. It used only `respond()`, made no persistent application writes, and left all runtime, seat bindings, helper dispatch, and Voxis state unchanged.

Final W3/W4 verification after W4.6.2: 76 targeted tests passed, 0 failed; TypeScript build passed; `npm run eval:w4` passed all 8 deterministic fixtures; scoped `git diff --check` passed. The only remaining evaluation gap is quality validation with the intended full-size GPT/Claude/Grok seat models on adequate hardware.
