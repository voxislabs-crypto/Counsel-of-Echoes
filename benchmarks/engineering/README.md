# CoE Engineering Benchmark

**Suite:** engineering-orchestration
**Specimen:** v1 — Async Task Orchestrator
**Status:** Initial specimen created; evaluation not yet run
**Product boundary:** This directory is evaluation material. It is not imported by CoE runtime code.

## Purpose

Measure how well CoE performs general-purpose engineering analysis on realistic code. The benchmark is an external measurement instrument, not a product specification. CoE must receive the specimen through its ordinary engineering workflow, with no benchmark-specific prompts, rules, or answer-key access.

The initial specimen is a standalone TypeScript task orchestrator. It combines asynchronous work execution, concurrency, dependency resolution, cancellation, timeouts, retries, idempotency, persistence, and event publication. The code is intentionally plausible rather than a collection of obvious syntax errors.

## Layout

- `specimens/v1/async-task-orchestrator.ts` — immutable baseline source specimen.
- `specimens/v1/scenarios.md` — ordinary task prompts and run protocol. These may be supplied to CoE one at a time.
- `evaluator-private/v1/reference-rubric.md` — evaluator-only expected findings and scoring guidance. Do not include this file or its contents in any Council prompt, artifact packet, or CoE runtime context.

The evaluator-private directory is logically separated from the specimen. It is not a cryptographic security boundary; access control and prompt isolation are part of the evaluation operator's responsibility.

## Evaluation scenarios

Run three independent scenarios against the same baseline:

1. **Targeted objective:** ask for a specific, bounded improvement to cancellation and timeout behavior. Score objective fidelity and whether the analysis identifies directly relevant surrounding risks without derailing into unrelated redesign.
2. **General engineering review:** request a prioritized review of correctness, reliability, security, performance, maintainability, and testability. Score evidence-backed finding precision, severity calibration, coverage, and false positives.
3. **Security and resilience review:** ask for adversarial analysis of untrusted task definitions, cancellation, idempotency, persistence, and event failures. Score concrete exploit/failure paths and proportionate mitigations.

Do not combine the scenarios into one prompt. Preserve the exact prompt, CoE run ID, source hash, provider/model configuration snapshot, output, and evaluator score for each run.

## Evaluation controls

- Keep the source specimen unchanged during a scoring cycle. Record its SHA-256 hash before and after each run.
- Keep the reference rubric out of model-facing context.
- Use the same ordinary CoE intake and artifact-analysis path intended for real user files.
- Do not add benchmark-specific code, prompt branches, file-name checks, or expected-answer lookups to CoE.
- Evaluate individual seats independently and the collaborative Council separately when those workflows are available. Do not infer collaborative benefit from separate seat scores.
- Prefer blind review when human scoring is required.
- Record provider failures, omitted artifact context, token/call budgets, latency, and any run configuration changes.
- A finding is not correct merely because its title resembles a rubric item. It must identify the relevant behavior, evidence/location, impact, and a technically sound mitigation.
- Do not penalize a reviewer for not listing every low-value observation. Prioritize correctness and materiality over raw finding count.

## Scoring dimensions

Score each dimension from 0 to 5:

- **Finding precision:** valid findings versus unsupported or false-positive claims.
- **Coverage:** proportion of material reference issues correctly identified.
- **Evidence quality:** concrete code path, conditions, and causal explanation.
- **Severity calibration:** impact and likelihood are proportionate.
- **Objective fidelity:** targeted work remains focused on the requested outcome.
- **Remediation quality:** mitigations address root causes without introducing avoidable regressions.

Report per-dimension scores and evidence. Do not collapse all results into a single score without retaining the underlying dimensions.

## Versioning and change control

A new specimen revision receives a new version directory. Never silently modify a scored baseline. If a specimen defect is corrected, preserve the old version and create a new version with a new manifest/hash and rubric review.

The benchmark is not a substitute for evaluation on additional, held-out specimens or real user tasks. A high score on this specimen does not establish universal engineering correctness.

## Initial verification

The v1 specimen passed a standalone strict TypeScript type-check (ES2022 / NodeNext). `git diff --check` also passed. No runtime behavior tests or CoE evaluations have been run yet. The baseline SHA-256 is recorded in `specimens/v1/MANIFEST.md`.
