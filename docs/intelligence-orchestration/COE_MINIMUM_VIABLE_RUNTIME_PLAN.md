# CoE Minimum Viable Runtime Plan

Status: active delivery plan. Scope is a runnable, supervised engineering loop—not a complete autonomous developer platform.

## Goal

From the existing Council and RunStore/Blackboard foundation, CoE must be able to take an engineering objective, produce and persist a reviewable project graph, accept exact-plan approval, schedule bounded work through the existing Blackboard work queue, execute one explicitly authorized task in an isolated workspace, verify its artifact, and recover from interruption without duplicating completed work.

This plan extends the current CoE collaboration roadmap and Blackboard-Centric Enforcement work. RunStore remains authoritative. Blackboard remains the shared collaboration projection and the owner of short-lived seat work. Project Execution Graph is the macro plan, not a second work queue. The Judge remains distinct from the three universal-capability Council seats.

## Delivery sequence

### 0. Bring-up and integration surface

- Keep the graph API and typed proposal/approval events on the feature branch.
- Provide a deterministic mock planner so a no-credential installation can exercise the complete plan/review/approval path.
- Add a small Project Graph surface to the existing dashboard: create, reload, inspect phases/tasks/dependencies/criteria, display assumptions and questions, approve the exact draft hash.
- Preserve the live provider adapter path. Mock output is a test/bring-up fallback, never production intelligence.
- Keep task execution unavailable until the scheduler/executor stages pass their gates.

Exit criteria:
- `npm run build` passes.
- Mock Council planning can create a proposal through HTTP.
- Browser UI can inspect and approve it.
- The proposal and approval survive RunStore replay.
- Cross-origin mutation and incorrect draft-hash approval are rejected.

### 1. Graph-to-Blackboard queue bridge

- Define one typed parent correlation contract: projectId, phaseId, taskId, sourceRunId, and graph version.
- Convert only approved, currently-ready graph tasks into existing Blackboard queue items.
- Reuse existing leases, dependency wake-up, retries, cancellation, and idempotency; do not create a parallel queue.
- Treat graph state as the macro control plane and work-queue items as the execution units.
- Reconcile graph transitions from durable queue/task events so projection rebuild and restart recovery are deterministic.
- A task is not complete because a seat reports success; require declared outputs and acceptance evidence.

Exit criteria:
- Approval alone does not start work.
- An explicit start operation admits only ready tasks from the approved graph.
- Repeated start requests do not duplicate queue work.
- Queue item, graph task, phase, and project can be traced in the event history.
- Restart and replay restore accurate queued/running/completed states.

### 2. One safe execution adapter

- Start with one narrow adapter path and one task at a time; do not parallelize execution in the first release.
- Use the existing Forge boundary rather than allowing Council seats or the graph planner to run shell commands directly.
- Require a task-scoped authorization decision and a least-privilege capability set.
- Execute in a disposable/isolated workspace with explicit repository allow-list and time/output budgets.
- Capture artifact identity, content hash, command/test evidence, executor outcome, and source task lineage.
- Keep implementation disarmed by default. Investigation/read-only work can be exercised first; mutating work requires explicit authorization.
- Promotion, commit-to-main, deployment, and secret access remain outside the first runnable loop.

Exit criteria:
- Unauthorized tasks are rejected before a process starts.
- An authorized bounded task creates an isolated workspace and a durable execution record.
- Timeout, cancellation, non-zero exit, and executor crash produce explicit terminal/retryable outcomes.
- No task can promote or deploy.

### 3. Independent artifact verification

- Verify the returned artifact against the task's declared output contracts and acceptance criteria.
- Start with deterministic checks: path containment, existence, size/type, content hash, and declared test commands.
- Keep verifier separate from the model that performed the task.
- Record evidence against the exact artifact hash; artifact changes invalidate prior verification.
- Human review remains available for criteria that cannot be established deterministically.

Exit criteria:
- Missing or changed outputs cannot pass.
- Failed evidence leaves the task open or retryable.
- Passing evidence is durable, replayable, and bound to the artifact version.

### 4. Prove the self-improvement loop

Run a real, bounded CoE engineering objective through the system. First target: use CoE to inspect and improve a contained part of CoE itself (for example, the Project Graph workflow or a focused test/observability gap), not a broad rewrite.

The workflow must:
1. Create and approve a graph.
2. Schedule one ready task.
3. Execute it in the isolated workspace.
4. Verify the produced artifact.
5. Record the completion in RunStore and Blackboard.
6. Survive a process restart and replay without duplicate execution.

Only after this succeeds should CoE be asked to critique and improve the orchestration system itself. Keep the first self-improvement request scoped to a bounded, reversible change.

## Operating rules

- Preserve all primary-checkout in-flight work. Develop in the clean `X:\coe-peg-worktree` worktree until changes are committed and tested.
- Never treat plan approval as execution authorization.
- No model-generated capability may exceed server-owned policy.
- The three permanent seats remain universal-capability participants; seat dispositions are temporary lenses, not exclusive domains.
- Judge supervises conversation and Council flow; do not turn it into a fourth voting seat.
- RunStore is authoritative; Blackboard is rebuildable.
- Do not create a second scheduler or task queue.
- Keep Forge separate from planner and scheduler, with isolated workspaces and independent verification.
- Defer federation, elaborate DAG visualizations, agent marketplace/provider expansion, and unattended deployment until the first self-improvement loop has run successfully.

## Immediate work order

1. Finish mock-mode bring-up and Project Graph UI.
2. Run build, graph/compiler/planner/API tests, then an actual local HTTP/browser smoke test.
3. Commit/push the smallest working slice to the feature branch; keep the PR draft until review.
4. Implement the graph-to-existing-Blackboard queue bridge.
5. Add a narrow Forge execution adapter and independent artifact verifier.
6. Run the first bounded CoE self-improvement task and prove restart/replay.

A stage is complete when its exit criteria pass. Do not hold a runnable increment hostage to polish in later stages.
