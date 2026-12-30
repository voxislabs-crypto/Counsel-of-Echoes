# CoE Project Execution Graph

**Status:** First implementation slice; durable graph and deterministic lifecycle are implemented as an opt-in foundation. No production route, automatic planner, or Forge execution is activated.

## Purpose

The Project Execution Graph is CoE's durable, project-level plan. It represents work as phases, tasks, dependency edges, resource requirements, artifact contracts, budgets, and acceptance criteria. It is intended to handle a one-task objective without unnecessary ceremony and expand to a multi-phase engineering or research program without changing the execution model.

It is deliberately distinct from the existing Blackboard seat-work queue:

- The **Project Execution Graph** describes the macro plan: what the project must deliver, why steps depend on one another, what resources they need, and what proves each phase is complete.
- The **Blackboard work queue** schedules bounded collaboration work: independent seat reviews, research requests, challenges, rebuttals, and other short-lived work items.
- The **Council/Judge layer** interprets goals, resolves ambiguity, proposes and revises the graph, and presents decisions.
- **Forge** remains a separate execution authority. The graph can describe a Forge-targeted task, but executionTarget is routing metadata, not permission to invoke Forge.

RunStore remains the authoritative append-only event history. The graph definition is immutable after creation; approval and lifecycle changes are appended as typed, versioned events. ProjectExecutionGraphStore reconstructs current state by replaying those events through the existing Blackboard event port. The in-memory state is a projection, never a second source of truth.

## Implemented contracts

src/intelligence/projectExecutionGraphContracts.ts defines:

- A versioned graph identity bound to an existing RunStore runId and collaboration scopeId.
- Ordered phases with phase dependencies and required phase acceptance criteria.
- Tasks with task dependencies, cross-phase dependency validation, capability requirements, resource requirements, input artifact references, output contracts, execution target metadata, priority, and attempt/time/output/provider-call budgets.
- Acceptance criteria attached to exactly one phase or task, with explicit verification methods.
- Resource pools with bounded capacity and shared/exclusive access requirements.
- Deterministic topological ordering and validation for missing nodes, invalid ownership, duplicate identifiers, and dependency cycles.

The graph is intentionally capped at 40 phases and 500 tasks in this version. Those are validation limits, not a claim that the scheduler has been benchmarked at that size.

## Deterministic lifecycle

The event-backed projection supports:

proposed → approved → running → completed

A project must be approved before it can start. A phase can start only after all prerequisite phases are complete. A task can start only when its phase is active, all task dependencies are complete, its attempt budget has room, the concurrency limit permits it, and its resource requirements fit the current allocation.

A task does not become complete merely because a worker reports success. It must have passing evidence for every required task criterion in the current attempt and produce every required output contract. A phase closes only after all required tasks and required phase-level criteria pass. A project closes only after all required phases close.

Failures and incomplete verification remain visible in the event history. Retry is explicit and bounded by each task's maxAttempts. Expired worker leases can be explicitly reclaimed and returned to the ready queue; the scheduler does not silently assume that an expired worker stopped mutating state. The exact worktree isolation and process-kill guarantees remain responsibilities of a future executor adapter.

Each transition has a stable action ID, expected graph version, next graph version, and RunStore compare-and-append cursor. Duplicate actions are idempotent; stale concurrent writes are rejected rather than silently merged.

## Deliberately not activated

This increment does not:

- Generate a graph automatically from natural language. That belongs to the Judge/Council planning adapter.
- Bind tasks to one of the three deliberative seats as exclusive job roles. Capability requirements and temporary dispositions remain dynamic; all seats may reason about the whole objective.
- Schedule or invoke Forge, mutate a repository, run shell commands, apply patches, run tests, promote, or deploy.
- Treat an approved graph as a grant of execution authority.
- Change the existing CouncilLoop, conversational Blackboard, profile, research-adapter, or Forge runtime paths.
- Add a project UI or HTTP route.

In particular, graph approval means that the user approved the plan structure. It does not authorize each side effect. Repository read, candidate patch creation, workspace mutation, test execution, and promotion/deployment remain separately governed.

## LLM versus deterministic responsibilities

LLMs belong at semantic boundaries: turning natural language into a draft graph, identifying missing requirements, exploring design alternatives, resolving ambiguity, and diagnosing novel failures. Those outputs must be parsed and validated against this contract and presented for the required approval.

Deterministic code owns dependency validation, topological order, ready-task calculation, resource and concurrency admission, state transitions, retry budgets, event idempotency, evidence binding, and phase/project closure. The scheduler does not ask an LLM whether a dependency is satisfied or whether an acceptance gate passed.

## Next implementation slices

1. Add a Judge/Council planner that turns an objective and shared context into a proposed graph, records assumptions and unknowns, and asks the user for missing high-impact requirements.
2. Add a Blackboard-facing project projection and UI so the user can inspect phases, dependencies, active work, evidence, dissent, and blocked tasks.
3. Connect graph tasks to the existing seat-work queue through explicit parent task/phase references and durable worker lease recovery.
4. Add executor adapters in increasing authority order: read-only inspection, candidate artifact generation, isolated workspace execution, independent verification. Each adapter receives only its explicit grants.
5. Close phase and project gates against evidence bound to immutable artifact/commit hashes; invalidate downstream evidence when an upstream artifact changes.
6. Validate restart/replay, duplicate delivery, concurrency races, stale leases, resource contention, cancellation, failure recovery, and live-model plan quality.

The current CouncilLoop-to-Blackboard convergence work remains the shared-state foundation. This graph is not a replacement for that work or a second event store.

## Budget enforcement boundary

The graph store enforces the retry-attempt budget and caps each worker lease at the task's declared timeout. The graph also carries output-character and provider-call limits as part of the immutable task contract, but those two limits are not yet consumed by an executor because this slice deliberately has no executor adapter. The future adapter must enforce them at the provider/process boundary and return usage evidence; a task must not be marked closed solely because a worker reports that it stayed within budget.

## Draft compilation boundary

`src/intelligence/projectExecutionGraphDraft.ts` is the deterministic compiler boundary for model-produced plans. It accepts logical phase/task keys rather than model-generated durable IDs, resolves the references, derives stable identifiers from the project identity, and validates the result against the canonical execution-graph schema. It also accepts caller-owned ceilings for capabilities, execution targets, task budgets, concurrency, phase/task counts, and resource capacity. The model cannot widen those ceilings. A draft with blocking clarifications returns `needs_clarification` and no executable graph. Open questions that are not blocking remain attached to the planning result for user review.

The compiler has been exercised with both a single-task popsicle plan and a multi-phase Ferrari-class plan. This demonstrates the same schema path at different complexity levels; it is a contract test, not a claim of vehicle engineering validity. The resulting graph still starts in `proposed` state and requires explicit approval. `executionTarget: "forge"` remains descriptive routing metadata, not a grant of Forge execution authority.
## Planning draft compilation

`src/intelligence/projectExecutionGraphDraft.ts` defines the untrusted model-facing draft format and its deterministic compiler.

The model-facing draft uses logical keys for phases, tasks, resources, outputs, and acceptance criteria. The compiler validates those references and dependency DAGs, applies host-supplied policy ceilings, assigns stable project-scoped identifiers, attaches host-owned task budgets, and emits the versioned `ProjectExecutionGraph` contract.

A draft may contain both:

- **Open questions:** unresolved but non-blocking uncertainties retained on the graph for visibility and later decisions.
- **Blocking clarifications:** missing inputs that prevent safe compilation. The compiler returns `needs_clarification` without creating a graph.

The compile policy supplies the permitted capability vocabulary, routing-target ceiling, task/phase/resource limits, concurrency ceiling, and task budgets. These are ceilings for validating a proposal, not grants of runtime authority. In particular, allowing the `forge` routing label does not authorize Forge invocation or any repository/workspace side effect. Those still require the existing independently approved engineering scope and Forge authorization path.

The compiler is deterministic and provider-independent. It does not call an LLM, persist a graph, approve a plan, schedule a task, or invoke an executor. A later Council/Judge adapter can produce candidate drafts, but it must pass them through this compiler and then obtain explicit user approval before the event-backed graph store accepts the plan.

## Council planning adapter

`src/intelligence/projectExecutionGraphPlanner.ts` adds two entry points:

- `proposeProjectExecutionGraph` consumes an already completed three-seat planning run.
- `runProjectExecutionGraphPlanningSession` runs the existing `runPlanningSession` flow first, then compiles the structured graph draft in the same call.

The adapter requires a completed workspace-backed chamber lifecycle, exactly the three permanent seats' proposals and peer critiques, and a Judge synthesis. It supplies those attributed outputs, including disagreement and uncertainty, to a selected planner provider for one structured-draft call. That provider's seat, provider ID, model ID, and endpoint must match the immutable provider snapshot recorded for the source planning run.

Planner output is parsed as one bounded JSON object and validated against the draft schema. Markdown commentary, malformed JSON, unknown fields, invalid references, unsupported capabilities/targets, or policy violations fail closed. The resulting draft is compiled deterministically and the result is either a graph proposal or a set of blocking clarifications.

This adapter deliberately does not append graph events. It does not persist or approve the proposal, schedule tasks, invoke Forge, or mutate artifacts. It returns the source planning run ID, planning event count, planner identity, and a canonical draft hash so the caller can present the proposal for explicit user review. Durable proposal persistence, approval UI/route, and subsequent graph-store activation are the next integration slice.

The structured planner also receives a bounded projection of the public shared Blackboard: attributed contributions, findings, peer challenges, evidence, dissent, resolution trace, and confidence. Private seat notes and Judge-private notes are intentionally excluded. The planning adapter fails closed if the source run is incomplete or if the planner provider/model/endpoint does not match the selected seat's recorded run snapshot.

## Durable proposal persistence and explicit approval

`ProjectExecutionGraphStore.persistProposal` appends a typed `collaboration.project.graph.proposed` event to the same source RunStore stream. The proposal provenance records the source run ID, source event count and head sequence, canonical draft hash, selected Council seat/provider/model, and proposal timestamp. The source head sequence is checked before append; a changed source run makes the proposal stale and requires regeneration.

The graph projection replays the proposal event and exposes the provenance alongside the immutable graph. Exact retries are idempotent; a different graph or draft hash cannot reuse the same project identity. The planner-facing `persistProjectExecutionGraphProposal` service also verifies that the source run is still completed, the source cursor has not advanced, and the planner identity still matches the run's provider snapshot. The store compares the authoritative Blackboard head sequence, which advances over private events even though those private payloads are omitted from public replay pages.

Approval is a separate typed transition. `approveProposal` requires the caller to present the expected draft hash, checks it against the currently persisted proposal, and records that hash in the approval transition. The reducer refuses an approval transition whose hash does not match the proposal provenance. Starting the project remains impossible until that approval event is recorded.

This is a persistence and domain-service layer only. Authentication/authorization of the approving human, the HTTP route, the review UI, and any task executor are not yet wired. Passing an actor string to the store is audit attribution, not an authentication mechanism.

## Local HTTP integration

The local server now exposes:

- `POST /api/orchestration/project-graphs`: runs the existing configured three-seat Council planning session, asks the selected permanent seat to render a strict graph draft, compiles it under server-owned ceilings, and persists the proposal. It accepts `objective` and optional `plannerSeatId`/`projectId`; it does not accept a capability policy or execution permissions from the client.
- `GET /api/project-graphs/:runId/:projectId`: reads the event-replayed graph and proposal provenance.
- `POST /api/project-graphs/:runId/:projectId/approve`: approves only when the submitted `expectedDraftHash` matches the currently persisted proposal.

All state-changing endpoints inherit the server's existing trusted-local-Origin and CSRF checks. The planning route currently uses an explicit no-external-research adapter, so it does not inject example URLs or imply sources were checked. Its compile policy excludes Forge routing, repository mutation, shell execution, browser/API access, and deployment capabilities.

The approval route currently records `approvedBy: "local-user"` because this local application does not yet have an authenticated account identity. That value is audit attribution only; it is not proof of a person or a security principal. The route is protected against cross-origin requests by the existing local Origin/CSRF middleware, but production-grade user authentication and actor binding remain a separate security slice.

There is intentionally no API route to start tasks or execute the project graph yet. Approval only transitions the graph to `approved`; the next integration stage is a review UI and an independently authorized scheduler/executor bridge.