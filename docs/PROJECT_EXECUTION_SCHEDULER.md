# Project Execution Scheduler

## Scope

`ProjectExecutionScheduler` is the recovery and claim coordinator for the Project Execution Graph. It operates only on the durable state reconstructed by `ProjectExecutionGraphStore`; it does not maintain a second in-memory queue.

## Recovery and claiming

For a running project, `recoverAndClaim`:

1. Reads the event-sourced project state and evaluates expired leases at the supplied timestamp.
2. Reclaims expired leases when the task has retry budget remaining. Reclaim transitions use deterministic action IDs, so concurrent coordinators converge on one durable transition.
3. Marks an expired task failed when its approved attempt budget is exhausted. This prevents a terminal expired lease from remaining active forever.
4. Claims ready Council-target tasks, subject to the existing phase, dependency, concurrency, resource, and attempt-budget gates.
5. Returns active Council task leases as dispatch candidates, including stable dispatch IDs.

The operation is deterministic for a fixed event history and evaluation timestamp, apart from which competing worker wins a concurrent claim. The winning worker identity is persisted in the task-start event and replayed on later coordinator calls.

## Crash and duplicate-delivery semantics

A task claim is durable before a dispatch candidate is returned. If the process stops after the claim but before dispatch, a restarted coordinator reconstructs the same active attempt and returns the same dispatch ID.

Dispatch IDs are stable for a project/task/attempt tuple. The eventual dispatcher **must** pass this ID as an idempotency key to its receiving adapter and the adapter must deduplicate it. This coordinator provides stable replay identity and at-least-once handoff semantics; it does not claim exactly-once external execution.

No dispatch receipt or external side effect is written by this module. A later integration slice must define and test the adapter's acceptance/receipt contract before connecting live dispatch.

## Authorization boundary

Only tasks whose execution target is `council` are implicitly claimed. Ready tasks targeting `forge`, `tool`, or `human` are returned in `authorizationRequiredTaskIds` and remain pending.

This module never invokes Forge, tools, browsers, shell commands, or other execution adapters. Project approval and project start remain separate transitions; neither grants Forge authority.

## Operational status

This is a core coordinator module, not a live background worker or HTTP endpoint. It is intentionally not wired to production dispatch. The next integration work is to add an explicitly authorized dispatcher contract, durable acceptance/receipt semantics, and independent verification before enabling external execution.
