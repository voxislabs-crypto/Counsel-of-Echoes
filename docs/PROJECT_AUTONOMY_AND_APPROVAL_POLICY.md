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


## Explicit task-category contract

Every project task must carry an explicit autonomy category in its persisted graph definition. The category is supplied by the planner draft, validated by the graph schema, retained by graph persistence/replay, and read from the trusted graph by the scheduler. New planner drafts must include a valid category; missing or unknown draft categories are rejected. For backward compatibility, a legacy persisted graph that predates this field is normalized to `unclassified` during replay, which always requires human authorization. The scheduler never substitutes a generic low-risk category.

| Category | Default treatment |
| --- | --- |
| `investigation`, `research`, `testing`, `verification`, `documentation` | Eligible for policy allowlisting when bounded, reversible, within scope/budget, and policy is enabled |
| `bounded_implementation`, `bug_fix`, `refactoring` | Eligible only when explicitly allowlisted and all risk gates pass; no architecture, permission, destructive, external, or scope expansion |
| `unclassified` | Human authorization required; never allowlistable |
| `architecture`, `dependency_change`, `deployment`, `destructive_operation`, `sensitive_data`, `permission_change`, `external_action` | Human authorization required; never allowlistable |

The durable authorization decision records the exact category alongside action identity and policy ID/version. On replay, the scheduler requires the recorded category to equal the current trusted graph task category. A changed category, missing decision, mismatched identity, or stale policy version therefore fails closed. Category labels do not override independent risk signals: irreversible work, permission changes, destructive operations, external side effects, sensitive-data handling, architecture changes, uncertainty, and scope/budget violations still trigger their respective gates.

## Separation of decisions

1. **Plan approval** accepts a specific proposed graph and its immutable draft hash.
2. **Execution authorization** establishes which action categories and bounded capabilities may run autonomously under a versioned policy.
3. **Milestone acceptance** accepts a consolidated phase result and decides whether the project should continue, change, or stop.

Milestone acceptance does not authorize unrelated future scope. The policy evaluator cannot modify its own policy or permissions.

## Audit and enforcement boundary

The pure evaluator returns the action identity, policy identity/version, exact task category, outcome, timestamp, and reason codes. `ProjectAutonomyLedger` appends that decision to authoritative RunStore history using a deterministic idempotency key. The caller must await a successful append receipt before allowing an action to proceed. Replaying the same action under the same policy version resolves to the same event rather than creating duplicate ledger entries.

The policy itself must be supplied by trusted host composition, not by a Council seat, planner output, task payload, or worker. A project plan cannot self-authorize a policy change.

## Current limitations

The production composition root creates one shared ProjectExecutionRuntime containing the graph store, durable autonomy ledger, trusted policy, and scheduler, and passes that runtime into the HTTP host. The host reuses the shared graph store for project reads, scheduling snapshots, and exact-hash approval. Project proposal approval now requires a server-issued local session cookie plus a session-bound CSRF token; the approval audit actor includes both the stable local user ID and session ID. The initial local authority provisions one user but issues independent sessions and is exposed through a replaceable SessionAuthority contract. Its in-memory sessions are ephemeral and are invalidated on server restart. The local bootstrap endpoint establishes a local browser session; it is not password-based identity proof and is not suitable as the authentication mechanism for a network-exposed multi-user deployment. A future multi-user identity provider must replace the bootstrap authority while retaining the user/session contract.

The authenticated milestone-review ingress is an append-only RunStore event. It accepts `accept`, `reject`, or `request_changes`, requires a comment for the latter two, binds the decision to the exact project/phase graph version, and records stable user and session IDs separately. The project graph replay projection includes ordered review history. A completed phase unlocks dependent phases only after its latest milestone review is `accept`; project completion also requires acceptance of every required phase. These gates are enforced by both the graph transition reducer and scheduler snapshot, not only by the UI. Reject/Request Changes leave dependent phases blocked and expose a controlled rework path. Reopening requires the latest matching rejection/change-request review for the current graph version, moves the phase back to active, resets its task runtime for another pass, and preserves attempt counters and append-only RunStore/artifact history. Rework is refused if any task has exhausted its declared attempt budget or still has an active lease/verification. Rework does not expand scope, budget, or execution authority. After rework, the phase must complete and receive a new acceptance review before dependent work can proceed.

The production policy remains intentionally disabled even though explicit task-category classification is now carried end-to-end; no worker dispatch or Forge activation is connected. The scheduler records a task-attempt authorization before claiming Council work and replays dispatch candidates only when the exact project, scope, task, attempt, and policy-version decision is durably present and auto-approved. Missing, mismatched, stale-version, or non-auto-approved decisions fail closed.
