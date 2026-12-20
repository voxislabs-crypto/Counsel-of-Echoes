# W4.5 Helper Model Benchmark — 2026-12-17

## Scope

Bounded local-model evaluation for the isolated W4 helper capability adapter. No model was added to a deliberative seat, no seat binding was changed, and no helper was activated in CoE runtime.

## Tested machine

- Device: Bypass (Windows 11)
- CPU: Intel Core i3-1115G4, 2 cores / 4 logical processors
- Installed RAM: 7.73 GiB
- GPU: Intel UHD Graphics; reported adapter memory 2 GiB (shared/integrated, not dedicated VRAM)
- Ollama: 0.40.22
- Models already installed before the benchmark:
  - `qwen2.5-coder:1.5b`
  - `granite3.1-moe:1b`
  - `deepseek-coder:1.3b`

The benchmark ran sequentially on the i3 system, not on the separate i5-11500H machine.

## Initial bounded task set

Three tasks per model: task-to-capability JSON routing, TypeScript off-by-one defect analysis, and edge-case test design. All nine inference requests completed successfully.

Qualitative results:

- Qwen 2.5 Coder 1.5B: produced semantically correct routing content but wrapped JSON in Markdown; missed the actual off-by-one defect in the bug-analysis task; returned code rather than the requested test list in the test-design task.
- Granite 3.1 MoE 1B: fastest generation throughput, but incorrectly requested clarification for an explicit code-review task; misdiagnosed the code behavior; its test list omitted the requested N-greater-than-length case.
- DeepSeek Coder 1.3B: correctly identified the off-by-one defect and proposed `slice(0, n)`; its structured-output responses included extra Markdown/prose and did not satisfy the strict output contract.

This set does not support admitting any of the three models for general code reasoning.

## Focused test-generation task with Ollama JSON-constrained output

A follow-up task used Ollama's `format: "json"` constraint and an explicit semantic invariant:
`expectedOutputLength = min(max(n, 0), arrayLength)`.

| Model | Wall time | Output tokens/sec | Valid JSON | Four cases | Semantic invariant |
|---|---:|---:|---|---|---|
| qwen2.5-coder:1.5b | 5.72 s | 16.98 | Yes | Yes | Pass |
| granite3.1-moe:1b | 6.18 s | 26.98 | Yes | Yes | Fail |
| deepseek-coder:1.3b | 8.08 s | 21.62 | Yes | Yes | Pass |

Granite returned an invalid expected length for N=5 and arrayLength=4 (5 instead of 4). Qwen and DeepSeek passed all four semantic checks.

## Candidate assessment

- **Candidate for the single W4.5 helper operation:** `qwen2.5-coder:1.5b`, limited to `test_generation` (edge-case test generation under strict JSON output).
- **Approved and admitted:** The owner explicitly approved Qwen 2.5 Coder 1.5B for `test_generation` only on 2026-12-17. The admission record uses the focused benchmark result (1/1 task passed, 5.72 s wall time, 16.98 output tokens/sec) and marks the evidence human-reviewed. The isolated registry factory seeds only this one model/capability pair.
- **Not supported by this evidence:** General `code_reasoning`, autonomous code review, patch generation, repository access, test execution, synthesis, voting, or any side effect.
- **Why Qwen over DeepSeek for this narrow operation:** Both passed the focused semantic test, but Qwen completed it in 5.72 s versus DeepSeek's 8.08 s on this machine. This is a latency choice for this single bounded workload, not a claim of overall model superiority.
- Granite is not selected for this operation because it failed the semantic invariant despite higher token throughput.

## Implementation boundary

- `helperCapabilities.ts` maintains a helper-only capability registry separate from the three-seat `CapabilityCatalog`.
- Admission requires a benchmark record, at least 80% task pass rate, and explicit human-reviewed approval.
- `generateEdgeCaseTests` is one bounded sequential helper operation. Its output is JSON-parsed, schema-validated, and checked against array-length semantics.
- `ollamaHelper.ts` implements an injected Ollama `/api/generate` transport with JSON-constrained output, bounded token/context settings, cancellation propagation, and loopback/private-LAN endpoint restrictions.
- The helper result explicitly has `seatId: null`, `nonVoting: true`, and `usedForSynthesis: false`.
- No provider factory, runtime route, scheduler, persistent registry, or automatic dispatch was added.

## Limitations and next gate

This is a small, task-specific benchmark, not a general model leaderboard. It does not establish workload reduction for the primary seats or long-run memory pressure. The model is admitted only to the isolated helper capability registry; no application bootstrap, provider factory, route, scheduler, or automatic dispatch consumes that registry. The next test is a controlled helper-vs-no-helper comparison measuring answer quality, primary-seat token reduction, end-to-end latency, memory pressure, and error rate.
