# Next Steps

Counsel of Echoes has a three-seat council loop, a council-versus-baseline eval harness, and a critique-weighted synthesis pass. The judge is a council seat, with preference claude, then gpt, then grok, and a heuristic fallback. Dispositions stay `accepted`, `monitor`, and `rejected`.

Voxis stays a localhost context sidecar. It does not fetch external evidence, and it is not a fourth seat.

Heterogeneous evidence, the eval harness, routing audit, and the chamber trace are in the tree. File reading for code review still waits. A live three-source bundle has not been observed on this machine.

## Research today

Research runs only when the request sets `research: true`. A research-off run skips gathering, and that path has to keep succeeding.

When research is on, proposals run first. `gather()` then runs once. The query is the question plus that seat's own claim statements. A seat with no claims searches the question. Mock mode uses fixtures. Ollama and live call the Strategist Wikipedia adapter, the Chaos Gremlin Reddit adapter, and the Analyst Semantic Scholar adapter, then put the results in one shared bundle in that order. Each adapter returns at most 3 items. The bundle holds at most 9. Each item has an id, title, source URL, and an excerpt of at most 800 characters. `sourceKind` is `wikipedia`, `reddit`, `scholar`, or `fixture`. Unknown evidence ids are stripped. An empty search is recorded and the round continues. `evidenceId` on a finding stays a required string. A null id is filled only from a source the finding or its claim already names.

Seats stay gpt → llama3.1:8b (Strategist), claude → mistral:7b (Analyst), grok → qwen2.5:7b (Chaos Gremlin).

The bundle is shared. Each adapter searches the question together with that seat's claim statements. Run context and Voxis text stay local.

## External sources

Add read-only sources as evidence input. Proposal, critique, and synthesis schemas stay. The three seats stay. Research-off still skips gathering.

### Phase 1 — Source adapters

Each adapter takes a query and returns 1–3 packets that map onto the current evidence item: id, title, source URL, excerpt, and source kind. No full-page dumps. Each adapter is tested on its own before the council calls it.

- Strategist → Wikipedia. Search and extract already live in `src/research/wikipedia.ts`. This phase assigns that client to the Strategist. It does not add a second Wikipedia client.
- Analyst → Semantic Scholar or arXiv. Public endpoints, no key for basic use. Return titles, abstracts, and DOIs or URLs.
- Chaos Gremlin → Reddit public JSON. A configurable subreddit list starts with r/changemyview, r/AskHistorians, and topic-specific subs. Return post titles, top comments, and permalinks. Filter on score and age.

Guardrails for this phase:

- A failed or rate-limited call returns no items and the run continues.
- Outbound queries are the question or a claim statement. Run context and Voxis persona text stay local.
- At most 3 items per adapter. Excerpts stay inside the current 800-character cap.
- Every packet stores its source URL.
- New hosts go through `safeFetch`.
- Mock mode keeps using fixtures.

### Phase 2 — Evidence bundle

When research is on, call the adapters and normalize their packets into the evidence bundle. `evidenceFindingSchema` stays as it is. The shared cap of 3 items rises to at most 9, three per seat, and `sourceKind` gains scholar and reddit values. Critique prompts already tell models to copy `evidenceId` from the bundle.

The claim-aware call runs after proposals exist. A seat with no claim statements searches the question alone.

### Phase 3 — Seat-specific retrieval

Done. Strategist and Analyst queries stay the subject plus that seat's claim. Extra keywords were tried and dropped because they sent a Mount Everest search to an unrelated article. Analyst papers still have to carry an abstract, and Semantic Scholar results still rank by citation count. A decision question (`should`, `versus`, `between`) adds `objections` to the Chaos Gremlin query. A run may set `researchOptions.subreddits` or `researchOptions.scholarQuery`. Voxis does not supply that override and does not perform the fetch.

### Phase 4 — Multi-round critique

The default stays one round. `critiqueRounds: 2`, or the chamber checkbox, asks for a second pass only when the bundle contains Wikipedia, Reddit, and Semantic Scholar. Round 2 replaces the first critiques only when it adds a cross-source rebuttal. A restatement keeps the first pass. The comparison is a `critique.round` event.

On 2026-11-29 a live gather for the height of Mount Everest returned Wikipedia titles and nothing else. Reddit answered 403 and Semantic Scholar answered 429, after a lookup fix in `safeFetch`. The second critique stays gated until one bundle actually holds all three kinds.

### Order

1. Wikipedia adapter assigned to the Strategist, with research on. In `src/research/seatSources.ts`. A research-on run fills the shared bundle from that adapter. Analyst and Gremlin still read the same bundle.
2. Reddit adapter for the Gremlin, with the same check. In `src/research/reddit.ts`, assigned in `src/research/seatSources.ts`. A research-on run appends those items to the shared bundle. The default subreddits are r/changemyview, r/AskHistorians, and r/explainlikeimfive.
3. Scholar adapter for the Analyst. In `src/research/scholar.ts`, assigned in `src/research/seatSources.ts`. A research-on run appends those items after Wikipedia and Reddit. The client is the public Semantic Scholar graph search. No API key.
4. One three-source run, then a decision on the second critique round. The decision is above: the second pass exists and stays off until that bundle shows up.

## Code review

Code reading is not a research adapter. A run can set `lens` to `code` and paste the snippet into context. Proposal, critique, and synthesis prompts then ask for one concrete implementation, a challenge when another pattern is stronger, and a verdict that records the competing choices. The output schemas stay the same. File access waits until those prompts show real technical disagreement.

## Evaluation

Done in the benchmark suite and the eval record.

1. `domainEvalCases` adds conversation-versus-chamber, contradicted evidence, code-lens scope, and router audit.
2. Each case stores a blind pair. The texts are Answer A and Answer B. `POST /api/evals/:evalId/reviews` saves scores by position. The stored order is what later says which side was the council.
3. A new suite records `regression` against the newest earlier suite of the same mode in `data/evals/`. The report prints score deltas and cases whose council score fell or whose winner changed.

## Routing

The conversation surface decides competence once, in `decideCompetence` (`src/conversation/competence.ts`). That function is the only router `ConversationService` and `routerAudit` call. `routeTurn` stays the confirm-first policy inside it and still wins over a lookup, including a pending decline (`Confirmation declined.`). Ordinary messages stay on one model. An explicit lookup, and only an explicit lookup, may gather one evidence bundle through the existing research adapters and then answer on that same model. `where` / `when` / `who` / `how` questions do not. That gather does not open the chamber, does not add a seat, and does not call Forge. A message that is only "gather sources" stays the lookup clarify for bare deixis. A message that matches a start-anchored lookup cue and does not match an offer or an explicit convene stays outcome `research`: one `gather()` plus the conversation model, no `startRun`, no fourth seat.

Two or more decision signals, or one strong signal from `defaultRouterPatterns.strong`, ask for confirmation before the chamber starts. An explicit request from `defaultRouterPatterns.explicit` convenes the council immediately and links the run to the thread. A plain convene stays `research: false`. "Run the council on whether the event log should be the source of truth" and "Run the council on the height of Everest" are that case. A mountain name, a height, or a wh-word is not authorization.

Research on a run the conversation surface starts is explicit authorization, stored on the competence decision and on the run request. Two authorizations set both to `research: true`. The first is a closed gather-sources phrase on a turn `routeTurn` already classified as `deliberate`. The phrases are case-insensitive: `\bgather\s+sources?\b`, `\blook\s+up\s+sources?\b`, and `\bwith\s+sources\b`. They are an extra flag. They never create a convene or an offer by themselves, and they never override `routeTurn`. Apply the flag only when `routeTurn` already returned `offer` or `deliberate`. "Run the council and gather sources on whether the event log should be the source of truth" is `deliberate` with `research: true`. The second authorization is a full-string `yes` to a specific outstanding research offer. The pending slot remembers that the offer was a research offer. A later `yes` reads that stored flag and does not re-scan the word "yes". "Should we decide between the queue and the log, and gather sources?" is an `offer` with `research: true`; the full-string `yes` then convenes with `research: true`. The same offer without the phrase confirms with `research: false`. Declining or ambiguous replies do not activate research. `no` stays `converse` with reason `Confirmation declined.` and does not gather and does not start a run. "yes, and gather sources" is not a confirmation. Every non-offer outcome, including lookup `research` and lookup `clarify`, sets `pendingDeliberation` to null, so a lookup tangent drops an outstanding research offer and a later `yes` does not convene it. One pending slot.

The chamber form is explicit authorization to convene. `#run-form` still POSTs `/api/runs` with `{ question, context, mode?, lens, research, critiqueRounds }`. That POST always starts the three-seat council. The research checkbox is the only research authorization on that entry path. DCC must not downgrade, intercept, or prevent that POST. `app.post("/api/runs")` does not call `decideCompetence`. Conversation-started messages stay on DCC. Three seats stay gpt, claude, and grok. Voxis is not a seat.

Set `COE_CONVERSATION_ROUTER=explicit-only` to skip the offer. Set `COE_COMPETENCE=route-only` to skip lookup cues and to skip the gather-sources flag, so a convene stays `research: false` even if the sentence says "gather sources." The chamber checkbox still works under `route-only` because the form never consults DCC. `routerAudit` reads both variables. Decisions are stored on the conversation as `route.decided` events and include the competence outcome and the research boolean. The run request `research` field is the other observable copy. The reason `Council convened with source gathering.` is used only for `deliberate` with `research: true`.

Done after the conversation router:

1. Each eval case stores `routerAudit`. An offer counts as aligned. A council win that the router would have left as ordinary talk does not. A research outcome is that case: it is aligned when the baseline won or the result is a tie, and it is a miss when the council won. A direct deliberation is a miss when the baseline won. A clarify outcome is a miss, including a lookup that had no referent. That miss stands even when the clarify was the right conversation outcome.
2. A finished deliberation writes the resolution trace into the thread. The thread can still open the run in the chamber.

## UI

1. The verdict panel lists the resolution trace.
2. Replay walks the stored events for the open run. The latest eval suite can replay each council run.
3. Seat cards use an initial avatar. The speaking seat is marked, and the seat under critique is nudged. "Speak the verdict" uses the browser speech voice and stays off until checked. There is no separate voice engine.

## Voxis Integration

Voxis is a localhost context sidecar, not a seat. In ollama mode the orchestrator fetches one context block per seat before proposals, injects it into that seat's system prompt, and after synthesis fires a non-blocking `POST /api/internal/round`. Critique and synthesis do not call Voxis. A down sidecar yields empty context and the round still finishes.

Bind seats with `VOXIS_SEAT_GPT`, `VOXIS_SEAT_CLAUDE`, and `VOXIS_SEAT_GROK` on the Voxis process. CoE reads `VOXIS_URL` (default `http://127.0.0.1:3101`). Set `VOXIS_CONTEXT=false` to skip the sidecar.

## Voxis dual-regulator boundary

Voxis has two supervisory processes of its own: a Cognitive Regulation Council and a Memory Consolidation Council. The documents are `X:\Voxis\docs\dual-regulator\` (`CURRENT_STATE.md`, `DESIGN.md`, `IMPLEMENTATION_PLAN.md`). Status: shadow mode is implemented in Voxis. Live apply is off. Phase 9 is not started.

Counsel of Echoes does not host those councils and does not call them.

- The chamber stays the three-seat deliberation council. Strategist, Analyst, and Chaos Gremlin are unchanged.
- The conversation surface stays confirm-first. Ordinary turns stay on one model. An explicit request is still what convenes the chamber.
- The Voxis sidecar stays a context fetch before proposals and a non-blocking round write after synthesis. A down sidecar still yields empty context and the round still finishes.
- Do not add CRC or MCC calls to `src/providers/voxisContext.ts`, `src/providers/conversationComplete.ts`, or `src/conversation/service.ts`.
- A seat proposal, a Forge implementation packet, and a conversational recommendation stay three different artifacts. A Voxis influence note and a memory-lifecycle decision are neither of those.
- A chamber verdict still does not start Forge. An explicit conversation request can invoke Forge through `src/forge/bridge.ts` when the bridge is armed. Ordinary technical discussion does not.

The word council means three different things in these two repos:

1. The Counsel of Echoes chamber.
2. The conversation router, which decides whether to offer that chamber.
3. The Voxis CRC and MCC, which review Voxis behavior and memory on their own clocks.

Any later change on this side waits for an explicit request. Voxis shadow mode stays in that repo. Counsel of Echoes does not integrate it.

## Operational Notes

1. Run `npm run eval:mock` after synthesis changes to keep quality visible.
2. Use `POST /api/evals` for persisted comparisons from the running app.
3. Treat confidence calibration failures as first-class bugs, not cosmetic issues.

## Persona Research Library Delegation (2026-12-11)

**Status: Roadmap item only; no implementation authorized by this note.**

Voxis is planning a persona-scoped, persistent research repository with RAG retrieval. Counsel of Echoes may be used as the deliberative research service, while the existing architecture boundary remains intact:

- CoE performs bounded, per-run source gathering through its existing research adapters and uses the three-seat chamber to compare claims, critique evidence, identify disagreement, and produce a structured research packet.
- Voxis owns persona identity, access control, document ingestion, durable source/document storage, embeddings/indexes, retrieval, provenance, and memory-retention decisions.
- CoE returns evidence and recommendations; it does not directly write to Voxis' persistent knowledge repository or become a persona-memory store.
- Voxis remains a context supplier/platform, not a fourth seat. The chamber remains three seats.
- Forge remains a separate implementation executor; research findings or a chamber verdict do not authorize code changes or promotion.

The next CoE-side work, after the Voxis architecture audit defines the interface, is to specify a stable research packet contract (source identifiers/URLs, excerpts, source type, acquisition metadata, seat claims, critique, uncertainty, and synthesis) that Voxis can validate and persist. Preserve the research-off path and graceful degradation when any adapter or the Voxis sidecar is unavailable.


## Current CoE collaboration direction (2026-12-19)

The consolidated architecture direction is now recorded in `docs/intelligence-orchestration/COE_COLLABORATION_AND_SCOPE_ROADMAP.md`. Preserve the existing three-seat CouncilService as the canonical formal council and expand its pipeline for all-to-all collaborative engineering. Dynamic seat dispositions are temporary mandates, not restrictions on which issues a model may identify. Existing Forge investigation is one development loop to combine with shared-artifact review, research, challenge, revision, patch construction, and cross-review. Keep the engineering and conversational domains separate initially; a user-directed conversation-to-engineering bridge is a later phase.

W3/W4 remain isolated from production routing/runtime activation. The Engineering Council adapter currently delegates to CouncilService; it is not yet the full collaborative engineering workbench. The December 4 Stage Zero audit is a historical snapshot and should not be used as current implementation status.

The 2026-12-04 `COE_PROVIDER_RELIABILITY_AUDIT.md` is a historical audit with remediation notes in sections 11–12; its original recommendation predates the current W3/W4 work. Use the current collaboration roadmap and source tree for the active implementation plan.

## CoE direction locked — 2026-12-28

The active implementation plan is the updated [CoE Collaboration and Scope Roadmap](docs/intelligence-orchestration/COE_COLLABORATION_AND_SCOPE_ROADMAP.md). These clarifications supersede older sequencing or wording in this historical operational notes file:

- **Current system:** one CoE instance, three deliberative seats (Architect, Contrarian, Catalyst), and the Judge seat. Federation is a later endgame for collaboration between separate CoE instances; it is not the current milestone.
- **Judge:** the user-facing and seat-facing supervisory layer. It governs interaction, pauses/resumes deliberation, decides what is relevant to surface, and presents the result. The visible seat debate is intentional; the user should not have to participate in unfiltered seat-to-seat conversational traffic.
- **Seat identity:** Architect, Contrarian, and Catalyst are cognitive orientations, not exclusive functions. All three seats independently examine the same complete problem. No seat owns a domain or is prohibited from solving another seat’s apparent specialty.
- **Dynamic profiles:** preserve task-specific profiles and evolving assignments as capabilities, methods, and attention lenses that any seat can adopt dynamically. They are not fixed seat assignments. Do not delete or hard-bind them as a simplification.
- **Research:** preserve the existing distinct seat-associated Wikipedia, Reddit, and Semantic Scholar retrieval adapters. Do not replace them with a generic single-source path; future expansion can add more dynamic retrieval/tool selection.
- **Sequence:** contextual/conversational Blackboard and Judge integration first; parallel code workspace second. Both modes should share the Blackboard substrate and cross-reference artifacts. Coding was intentionally deferred until the conversational/contextual foundation and Judge integration were ready to support it.
- **Immediate milestone:** Blackboard-Centric Enforcement inside one CoE instance. Converge CouncilLoop and other collaboration paths on the canonical RunStore-backed Blackboard while preserving visible debate, private working context, provenance, and inspectable audit history.
- **Not in scope yet:** federation runtime, cross-instance bridge protocol, or a multi-CoE network.

No implementation changes are implied by this planning update. Preserve existing working-tree changes and research/profile subsystems while implementing in small verified steps.

## Immediate CoE execution plan � 2026-12-28

Use [CouncilLoop-to-Canonical-Blackboard Convergence](docs/intelligence-orchestration/COUNCILLOOP_BLACKBOARD_CONVERGENCE_PLAN.md) as the tactical plan for Blackboard-Centric Enforcement. Phase 1 baseline inspection is underway; do not modify source until the current in-flight working-tree changes have been mapped and the shared-state contract is defined. Preserve all existing work, dynamic seat profiles, and research adapters. No commits or pushes are authorized by this plan.


Phase 1 of the CouncilLoop Blackboard convergence plan is complete. The field-by-field state mapping, visibility findings, test baseline, and recommended first vertical slice are recorded in [CouncilLoop-to-Canonical-Blackboard Convergence](docs/intelligence-orchestration/COUNCILLOOP_BLACKBOARD_CONVERGENCE_PLAN.md). The Phase 2 contract is [CouncilLoop Shared-State Contract](docs/intelligence-orchestration/COUNCILLOOP_BLACKBOARD_SHARED_STATE_CONTRACT.md). No source implementation has started.



## Self-Referential Code Review and Human-Gated Improvement (2027-01-02)

**Status: Locked next engineering milestone; implementation not yet started. This planning entry does not authorize source changes or execution.** The next code-workspace workstream is the provenance-first self-review loop documented in [Self-Referential Code Review and Human-Gated Improvement Loop](docs/intelligence-orchestration/COE_COLLABORATION_AND_SCOPE_ROADMAP.md#self-referential-code-review-and-human-gated-improvement-loop-2027-01-02).

Target: explicitly authorize a bounded source scope → read exact source with SHA-256 → have all three seats produce evidence-backed findings and patch proposals → host-compile and persist the proposal → human reviews the exact draft hash → separate execution authorization through the existing armed Forge path → verify, record artifact hashes, and preserve rollback.

Implementation order:
1. Freeze typed source-evidence and patch-proposal contracts; validate paths, 1-based line ranges, excerpts, hashes, severity, risk, diff ceilings, and provenance.
2. Add a read-only, single-file source adapter with explicit scope, path/secret deny lists, and strict size limits. No writes or Forge access.
3. Add structured patch compilation, RunStore/Blackboard proposal persistence, and exact-draft-hash review/approval.
4. Prove approval does not execute or modify files.
5. Run one bounded CoE source review, then—only after human approval and separate execution authorization—apply through the existing Forge boundary, verify, record hashes, and prove rollback.
6. Expand to multi-file Project Execution Graph planning only after the single-file loop is reliable.

This workstream extends the existing Project Execution Graph and Blackboard architecture; it does not create a parallel self-modifying agent. Keep production autonomy disabled, keep policy/credentials/`.env` out of source inspection, and preserve the distinction between proposal approval, execution authorization, and milestone acceptance. Federation remains deferred.



## General-Purpose Build and Delivery Platform (2027-01-02)

**Strategic objective:** CoE must ultimately be able to take an ordinary-language request, understand what kind of work is required, clarify scope and constraints, coordinate the three seats under task-appropriate responsibilities, compile an executable plan, produce the requested deliverable, verify it, and—when supported by authorized adapters—deliver a running service. This is broader than self-improvement and is not limited to software.

The full target and staged architecture are documented in [General-Purpose Build and Delivery Platform](docs/intelligence-orchestration/COE_COLLABORATION_AND_SCOPE_ROADMAP.md#general-purpose-build-and-delivery-platform-2027-01-02).

Key software delivery layers still to build:
1. Natural-language intake and reliable scope-to-Project-Execution-Graph planning.
2. Bounded workspace workbench and Forge execution adapters for actual file edits, commands, builds, tests, and packaging.
3. Hash-bound verification, bounded repair iterations, checkpointing, and interruption recovery.
4. Preview deployment adapter, health checks, logs, artifact provenance, and rollback.
5. Separately gated production promotion and operational monitoring.
6. Domain-specific adapters beyond software, each with its own evidence and validation contracts.
7. Federation only after one instance can reliably complete and recover the full plan → execute → verify → deliver loop.

**Next sequencing:** finish the self-review foundation first; then prove a small "build me an application" vertical slice with a real working project, automated build/tests, hash-bound evidence, and human acceptance. Add preview deployment only after that. Production deployment and cross-domain execution remain separate later milestones.

The human trust layer is permanent: plan approval, execution authorization, milestone acceptance, and production promotion remain distinct. Judge evaluates and coordinates; Forge executes through bounded authority; neither seat consensus nor a green build silently grants production authority.
