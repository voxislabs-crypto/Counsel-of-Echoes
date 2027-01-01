# Trusted Project Execution Evidence

## Automated-test profiles

`ProjectExecutionEvidenceExecutor` runs only host-configured profiles. Each profile supplies a stable ID, explicit host-approved output-contract ID prefixes, absolute executable, fixed argument list, fixed input filename, timeout, and output-byte ceiling. Project graphs, criterion descriptions, Council workers, and browser requests cannot supply or modify executable commands, arguments, paths, or environment variables.

Each run:
1. Copies the already-persisted task artifact into a fresh temporary directory using the profile's fixed input filename.
2. Starts the configured executable with `shell: false` and a restricted environment.
3. Captures stdout and stderr under a combined byte limit.
4. Terminates the child on timeout or output overflow.
5. Reports pass only when every configured profile exits with code zero without timeout or output truncation.
6. Persists the generated evidence report in the scoped artifact store and records its SHA-256 digest as a trusted verification record.

The current production profile is `typescript-strict-typecheck`. It invokes the locally installed TypeScript compiler in strict, no-emit mode against the supplied source artifact. This is a static compiler check; it does not execute the candidate source.

## Phase verification

The authenticated route is:

`POST /api/project-graphs/:runId/:projectId/phases/:phaseId/criteria/:criterionId/verify`

It requires a valid local session, session-bound CSRF token, current graph version, declared phase criterion, and an artifact reference that belongs to a completed task in the active phase. All tasks in that phase must be completed. The caller cannot submit a result or evidence digest; the server runs the configured verifier and records the outcome.

The UI exposes a "Run automated verification" action for required `automated_test` and `runtime_smoke` phase criteria after phase outputs exist. It selects the first persisted output in phase task order. The task-level worker verification path uses the same host-owned verifier.

## Deliberate execution boundary

`runtime_smoke` remains blocked by the current executor. Running candidate application code requires a separately configured OS/container sandbox with process, filesystem, network, and resource controls. The current compiler/test profile runner is not represented as a sandbox and must not be used to execute untrusted project code.

Missing profiles, malformed or empty artifacts, timeouts, non-zero exit codes, output overflow, and unavailable runtime sandboxes cannot produce a passing result. Human/manual criteria remain on the separately authenticated human review path.

## Verification

- `projectExecutionEvidenceExecutor.test.ts` checks passing and failing compiler results, missing profiles, invalid profile paths, and fail-closed runtime smoke behavior.
- `projectVerificationService.test.ts` checks artifact scoping, trusted evidence persistence, and phase task-completion preconditions.
- `security.http.test.ts` exercises authenticated phase verification through the real HTTP route using a test-only host profile and mock providers.
- Production autonomy remains disabled by default. Tests use temporary storage and isolated policy instances.
