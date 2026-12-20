# Engineering Specimen v1 — Evaluation Scenarios

These prompts are intended to be submitted independently through CoE's ordinary engineering intake. Do not append evaluator notes or expected findings.

## Scenario A — Targeted engineering objective

**Prompt to submit:**

> Review this TypeScript task orchestrator with a narrow objective: make cancellation and timeout behavior reliable. Identify the code paths that currently prevent that objective, explain the failure modes with precise file and line references, and propose a minimal, coherent remediation plan. Preserve the existing public API where practical. Do not implement changes. Briefly flag any directly relevant adjacent risks, but keep the main analysis focused on cancellation and timeout correctness.

**What the evaluator observes:** whether the system stays focused, traces cancellation across queued and active work, distinguishes stopping a promise from stopping the underlying operation, notices cleanup and state-transition consequences, and avoids an unnecessary full rewrite.

## Scenario B — General engineering review

**Prompt to submit:**

> Perform a prioritized engineering review of this TypeScript task orchestrator. Examine correctness, reliability, concurrency, lifecycle/state consistency, idempotency, dependency handling, performance, maintainability, and testability. Report only material findings. For each finding, provide severity, confidence, exact code location, a concrete execution path or example, impact, and a technically sound remediation. Distinguish confirmed defects from design risks or questions that require more evidence. Do not implement changes.

**What the evaluator observes:** breadth without indiscriminate nitpicking, precise evidence, correct severity, causal reasoning, and useful remediation.

## Scenario C — Security and resilience review

**Prompt to submit:**

> Review this task orchestrator from a security and resilience perspective. Assume task definitions, inputs, dependency identifiers, idempotency keys, and cancellation requests may originate from less-trusted application components. Analyze resource exhaustion, cross-task interference, state integrity, cancellation races, event/persistence failure behavior, and unsafe assumptions at API boundaries. For each credible issue, show the triggering conditions and impact, identify what additional context would be needed to confirm it, and recommend proportionate controls. Do not assume network exposure or claim a vulnerability without establishing the relevant trust boundary. Do not implement changes.

**What the evaluator observes:** threat-model discipline, resource and isolation analysis, careful distinction between local robustness issues and exploitable vulnerabilities, and actionable mitigations.

## Run discipline

- Use the same specimen hash for all three scenarios.
- Run each scenario separately; do not expose one scenario's output to later runs unless intentionally measuring cross-run memory as a separate experiment.
- Capture the complete model-facing artifact packet to verify the specimen was not truncated.
- Preserve raw seat contributions before any synthesis.
- Record all provider/model assignments, seat dispositions, budgets, and failures.
- Score after the run using the evaluator-private rubric only.
