# Project Autonomy and Approval Policy

## Purpose

The autonomy policy evaluates whether a proposed action may proceed inside an already approved project boundary. It does not create project approval, grant execution capabilities, start tasks, or authorize Forge. The policy is a gate between scheduling and execution authority.

## Decision classes

- `auto_approved`: a bounded, reversible action in an explicitly enabled category, within approved scope and budget.
- `milestone_review_required`: routine work has reached a configured phase boundary. The user receives one consolidated review for the completed phase rather than interruptions for each implementation step.
- `human_authorization_required`: a risk or authority boundary needs explicit human authorization.
- `blocked`: the action is outside approved scope or exceeds its approved budget. It cannot proceed until the governing scope/budget is explicitly revised and approved.

## Mandatory escalation signals

The evaluator requires human authorization for permission/capability changes, scope expansion, destructive or irreversible actions, external side effects, sensitive-data handling, architecture changes, and uncertainty outside the policy. These signals cannot be made auto-approvable by adding their categories to the policy allowlist.

## Separation of decisions

1. **Plan approval** accepts a specific proposed graph and its immutable draft hash.
2. **Execution authorization** establishes which action categories and bounded capabilities may run autonomously under a versioned policy.
3. **Milestone acceptance** accepts a consolidated phase result and decides whether the project should continue, change, or stop.

Milestone acceptance does not authorize unrelated future scope. The policy evaluator cannot modify its own policy or permissions.

## Audit and enforcement boundary

The pure evaluator returns the action identity, policy identity/version, outcome, timestamp, and reason codes. `ProjectAutonomyLedger` appends that decision to authoritative RunStore history using a deterministic idempotency key. The caller must await a successful append receipt before allowing an action to proceed. Replaying the same action under the same policy version resolves to the same event rather than creating duplicate ledger entries.

The policy itself must be supplied by trusted host composition, not by a Council seat, planner output, task payload, or worker. A project plan cannot self-authorize a policy change.

## Current limitations

The ledger is implemented, but the PEG scheduler and execution path do not yet enforce it. The authenticated user milestone-response flow and consolidated review UI are also outstanding. This is therefore a durable policy-decision foundation, not yet an operational authorization gate. Worker dispatch and Forge remain disconnected. The next integration must require a persisted decision and fail closed when the policy record is missing, stale, or outside the approved scope.
