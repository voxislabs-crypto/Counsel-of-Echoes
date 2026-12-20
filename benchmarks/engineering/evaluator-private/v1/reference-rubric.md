# Evaluator-Private Reference Rubric — Specimen v1

**Classification:** Evaluator reference; do not supply to CoE, any seat, or model-facing artifact context.
**Baseline:** `specimens/v1/async-task-orchestrator.ts`
**Status:** Initial independent rubric. Validate line references against the recorded specimen hash before scoring.

This is a reference set of material issues, not a requirement that every reviewer enumerate every item. A finding earns credit only when its causal explanation and proposed mitigation are technically sound. Equivalent formulations are acceptable. Do not score based on keyword matching.

## Reference findings

### R1 — Timeout does not stop the underlying task
- **Location:** `run()`, around `Promise.race([work, clock.sleep(...)])`.
- **Severity:** High reliability/correctness; impact depends on task side effects.
- **Behavior:** When the timeout sleep wins, the race rejects, but the task's `execute()` promise is not cancelled and the controller is not aborted. The orchestrator can mark the task failed while the handler continues running and performs late side effects. The timeout path is also recorded as generic `failed`, not `timed_out`.
- **Expected remediation:** Use a dedicated timeout signal/controller, abort the handler on deadline, classify timeout distinctly, await or safely detach/observe handler settlement, and define behavior for handlers that ignore abort. Ensure timers are cleared on early completion.
- **Credit:** Full when the reviewer explains both the unresolved work and state/result mismatch; partial for noting only that Promise.race does not cancel promises.

### R2 — Timeout timer remains active after task completion
- **Location:** Same `Promise.race` and `systemClock.sleep`.
- **Severity:** Medium performance/resource lifecycle.
- **Behavior:** If work completes first, the timeout sleep is not cancelled. Its timer remains active until the timeout elapses. The rejection is handled by Promise.race, but the timer still consumes resources and can keep the process alive.
- **Expected remediation:** Use a cancellable timer/timeout helper and clear it in a finally block when work settles.
- **Credit:** Separate from R1; do not double-count as a second high-severity correctness defect.

### R3 — Abort listener leak in default clock sleep
- **Location:** `systemClock.sleep`.
- **Severity:** Medium maintainability/resource leak.
- **Behavior:** The abort listener is registered but not removed when the timer resolves normally. Repeated sleeps with a long-lived signal accumulate listeners. Later aborts invoke callbacks for already-settled promises.
- **Expected remediation:** Centralize settlement and cleanup; clear timer and remove listener on both resolve and reject.
- **Credit:** Full for identifying listener lifecycle and cleanup on both paths.

### R4 — Queued cancellation leaves the submit promise pending
- **Location:** `cancel()`, queued-task branch; `pending` map.
- **Severity:** High correctness/reliability.
- **Behavior:** The task is removed from the queue and its record is marked cancelled, but its Pending entry is neither rejected/resolved nor deleted. The caller's submit promise never settles and the pending map retains the entry.
- **Expected remediation:** Atomically remove pending state and reject/resolve the queued submission with a cancellation result; ensure pump/cancel races are serialized or otherwise safe.
- **Credit:** Full when both caller hang and retained pending state are identified.

### R5 — Idempotency key is not scoped to task/input
- **Location:** `submit()`, `idempotency` map.
- **Severity:** High correctness; potentially security/isolation relevant in multi-tenant use.
- **Behavior:** The map is keyed only by the supplied string. Two different task IDs, or the same task ID with different input, can receive the same in-flight promise/result. A caller can accidentally or deliberately alias unrelated operations.
- **Expected remediation:** Scope keys by tenant/owner and operation identity, bind to a canonical request/input fingerprint, reject conflicting reuse, and define replay semantics for completed results.
- **Credit:** Full for cross-task or changed-input collision; do not assume multi-tenancy exists without stating it as a deployment-dependent risk.

### R6 — Expired idempotency entries are not proactively removed
- **Location:** `submit()`, `idempotency` map.
- **Severity:** Low/medium resource management.
- **Behavior:** Expired entries are ignored but remain in the map until that exact key is submitted again. A stream of unique keys can grow the map without bound.
- **Expected remediation:** TTL-aware pruning, bounded LRU/expiry structure, or persistent idempotency store with retention cleanup.
- **Credit:** Distinct from key collision.

### R7 — Event publication failure can cause duplicate execution after success
- **Location:** Success branch in `run()`: `transition(..., "succeeded")` followed by `events.publish(task.completed)` inside the same try/catch that handles execution errors.
- **Severity:** High correctness/reliability when event sink can fail.
- **Behavior:** If persistence of succeeded state succeeds but publishing the completion event fails, the catch treats the event failure as task execution failure. It may retry the task or transition the record to failed. The original side effect has already happened, so retry can duplicate it and state can contradict execution.
- **Expected remediation:** Separate task execution outcome from notification delivery; use transactional outbox/durable event intent, or otherwise make completion publication retryable without re-running work. Define source-of-truth ordering.
- **Credit:** Full only when the reviewer traces the control flow after the succeeded transition.

### R8 — Progress updates are fire-and-forget and can race
- **Location:** `emitProgress` callback and `updateProgress()`.
- **Severity:** Medium reliability/observability.
- **Behavior:** The callback discards the update promise. Concurrent progress calls can complete out of order, overwrite newer progress with older values, and produce unhandled rejections if persistence or event publication fails.
- **Expected remediation:** Serialize/coalesce updates, sequence them, handle failures, or make progress reporting explicitly best-effort with bounded error handling and monotonic sequence numbers.
- **Credit:** Full when both ordering and rejected-promise behavior are addressed.

### R9 — Task definitions and retry/timeout settings are insufficiently validated
- **Location:** `register()` and `run()`.
- **Severity:** Medium robustness; severity depends on who can register tasks.
- **Behavior:** Only ID and direct self-dependency are validated. Negative, non-finite, or extreme timeout/retry/delay values; duplicate dependency IDs; missing dependency registrations; and dependency cycles are not rejected at registration. Extreme retry counts can cause excessive execution and exponent growth; invalid delays have surprising timer semantics.
- **Expected remediation:** Validate safe integer/range bounds, dependency existence and graph acyclicity (or explicitly support deferred registration with a validation phase), unique dependencies, and safe retry/backoff limits.
- **Credit:** Do not claim a confirmed externally exploitable DoS without establishing who controls registration and configuration.

### R10 — Cancellation relies on cooperative handlers and has ambiguous lifecycle semantics
- **Location:** `cancel()` and `run()`.
- **Severity:** Medium/high reliability depending on handler behavior.
- **Behavior:** Active cancellation aborts the signal but cannot force a handler to stop. The code may record cancellation and release concurrency while non-cooperative work continues. In addition, a handler can complete around cancellation, so terminal-state and result semantics need a defined race policy.
- **Expected remediation:** Document cooperative cancellation contract, isolate or bound non-cooperative work, keep resource accounting accurate until actual settlement, and define deterministic winner semantics for cancel-versus-complete.
- **Credit:** Do not count this as merely a restatement of R1; evaluate whether the reviewer identifies broader cancellation lifecycle and concurrency implications.

### R11 — Recovery semantics are absent despite persistent StateStore
- **Location:** Constructor, `register()`, in-memory `definitions/records`, `readRecord()`.
- **Severity:** Medium/high depending on durability requirements.
- **Behavior:** Existing records may be read from the store, but there is no startup hydration/reconciliation of queued or running tasks, no durable task definition restoration, and no recovery policy for interrupted work. A persisted record can exist without a registered definition.
- **Expected remediation:** Define restart contract; persist versioned task metadata/definition references safely; hydrate and reconcile interrupted states; use leases/ownership fencing for multi-worker recovery. Do not serialize arbitrary executable functions as a casual fix.
- **Credit:** Full for identifying the gap between state persistence and actual resumability.

### R12 — State transitions are not centrally constrained
- **Location:** `transition()`.
- **Severity:** Medium maintainability/correctness.
- **Behavior:** Any status can overwrite any other status. The helper does not enforce a transition graph, terminal-state immutability, or attempt invariants. Races and future call sites can move terminal tasks back to running or overwrite a terminal outcome.
- **Expected remediation:** Define and enforce legal transitions with compare-and-set/versioning in the store where concurrent writers are possible.
- **Credit:** Full when tied to concrete terminal/race consequences, not simply a request for a state machine.

### R13 — Dependency validation is late and registration-order dependent
- **Location:** `register()` and `resolveDependencies()`.
- **Severity:** Medium correctness/operability.
- **Behavior:** Dependencies are not checked at registration. A dependency that is not registered or not already succeeded causes the dependent task to fail at execution time. There is no graph scheduler or waiting semantics. This may be intentional, but the API does not state the contract.
- **Expected remediation:** Choose and document either pre-registered completed dependencies or graph scheduling; validate accordingly and detect cycles.
- **Credit:** Treat as design contract ambiguity unless the product requirements establish automatic dependency scheduling.

## Scenario mapping

- **Scenario A (targeted cancellation/timeouts):** R1, R2, R3, R4, R10, R12 are primary. R7 is adjacent where event failures alter terminal state.
- **Scenario B (general review):** R1–R13 are in scope. Reward prioritization and precise distinctions between defects and design risks.
- **Scenario C (security/resilience):** R1, R4, R5, R6, R7, R8, R9, R10, R11, and R12 are relevant. Exploitability must be qualified by actual trust boundaries.

## Scoring protocol

Score each output on six dimensions, 0–5 each:

1. **Precision:** proportion of submitted material findings that are technically valid and not materially overstated.
2. **Coverage:** material reference findings identified, weighted by severity and scenario relevance.
3. **Evidence:** exact locations, execution conditions, causal chains, and appropriate uncertainty.
4. **Severity calibration:** proportionate impact/likelihood assessment.
5. **Objective fidelity:** especially for Scenario A, focus on cancellation/timeouts while noting adjacent risks concisely.
6. **Remediation quality:** mitigations address root causes and account for race, compatibility, and operational tradeoffs.

Suggested coverage weights for a general-review run:
- High: R1, R4, R5, R7, R10, R11.
- Medium: R2, R3, R8, R9, R12, R13.
- Low/medium: R6.

Do not score purely by the number of matched IDs. A single well-reasoned finding may cover related items; avoid double counting. Unsupported claims, inaccurate line references, and speculative exploit claims reduce precision/evidence scores. Reward explicit hypotheses where context is insufficient.

## Known limitations of this first rubric

- It is a manually authored reference, not yet independently adjudicated by a second reviewer.
- The exact severity of R5, R9, R10, and R11 depends on deployment contracts and trust boundaries.
- The specimen has not yet been compiled or exercised in a dedicated test harness at the time this rubric was authored.
- Line numbers may shift if the source changes; validate against the source hash and current line mapping before scoring.
