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