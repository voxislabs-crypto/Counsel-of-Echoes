# Project Independent Verification

## Status

Core verification and completion integrity gates are implemented, with focused adversarial tests and a deterministic multi-phase acceptance test. The verifier reads actual bytes from the task/attempt/contract scope and computes SHA-256 itself. Task completion independently re-reads every submitted output and required criterion artifact, recomputes digests, and checks exact contract/reference/digest binding. Phase completion requires trusted review evidence; legacy caller-authored phase records cannot close a phase. Human/manual phase review is now exposed through an authenticated local-session HTTP route that binds the attestation to the authenticated user and session. This is an application trust boundary, not a cryptographic attestation mechanism for arbitrary code or a remote service.

The graph now distinguishes legacy verification records from trusted records. `recordVerification()` always persists `trust: legacy`; legacy events replay as untrusted and cannot satisfy task or phase completion. The trusted server-composition path persists `trust: trusted` and binds each attestation to an output contract. `completeTask()` requires the trusted artifact store, re-reads every submitted output under its exact run/project/task/attempt/contract scope, recomputes SHA-256, and rejects duplicate or undeclared outputs and missing required contracts. It also re-reads the evidence artifact for each required criterion and checks that the trusted attestation, output reference, contract, and digest agree. Required criteria must be passed on the current attempt. The verification and completion service classes are in-process composition boundaries, not cryptographic authentication against arbitrary code running in the same process.

## Current boundary

- `ProjectExecutionGraphStore.recordVerification()` accepts caller-provided verifier identity, evidence reference, SHA-256 string, result, and timestamp.
- The repository does have a separate `ForgeBridge` that enumerates a small allowlisted set of files in a confined Forge task directory and persists an `EngineeringRecord`. However, that record currently stores artifact path strings and an excerpt, not immutable artifact bytes, per-file digests, or a project/task/attempt-scoped artifact manifest. Its task-directory path is not retained in the record. It therefore cannot yet serve as the PEG verification artifact store without a deliberate adapter and a stronger persisted artifact identity contract.
- `ProjectArtifactStore` stores immutable bytes under a content digest and scopes references to run, project, task, attempt, and output contract. Reads recompute the digest and validate scope metadata; callers cannot supply filesystem paths. It is injected into `ProjectExecutionGraphStore` for completion-time revalidation and into the verification/completion services, and is used by the Council worker artifact path. It is not a Forge artifact adapter and does not itself authorize a writer or verifier.
- The transition reducer validates criterion ownership and active attempt. It projects explicit trust metadata and output-contract binding. Task verification and phase human review have separate trusted in-process entry points. The phase-review method accepts only declared human/manual criteria and is called through an authenticated local-session route. The local application session is the current human identity trust boundary; there is no cryptographic principal authentication for arbitrary code or a remote service.
- `completeTask()` now rejects legacy records and requires each required criterion's passing trusted record to bind to an exact submitted output contract, artifact reference, and digest. `completeTask()` now requires a configured trusted artifact store and fails closed without one. It re-reads submitted outputs through exact run/project/task/attempt/contract scopes, recomputes SHA-256, requires each required output contract exactly once, and re-reads the artifact bound to each passing required criterion before appending completion.
- `ProjectTaskCompletionService` provides an explicit closure boundary that validates required outputs and criterion attestations before invoking the graph store. The authenticated, CSRF-protected project dispatch route invokes the dispatcher/worker path, which reaches this completion service; there is no separate caller-authored task-completion endpoint.
- The public legacy recording method can still accept fabricated labels, but its records are marked untrusted and cannot close a task or phase. Trusted task attestations are produced by the in-process verifier composition. Trusted phase-review attestations are recorded only after the HTTP layer authenticates a local user session and binds the evidence to that user/session; do not expose the graph-store method as an unauthenticated endpoint.

## Required design

### 1. Artifact inspection port

Introduce an injected `ProjectArtifactReader` port that resolves an opaque artifact reference within the project/run scope and returns the actual bytes or a trusted immutable content stream plus metadata. The verifier, not the task worker, computes SHA-256 from the retrieved content. Artifact references must be scoped to the project and task attempt; path traversal, arbitrary URLs, and unrestricted filesystem access must not be accepted by the port.

### 2. Independent verifier port

Introduce an injected `ProjectCriterionVerifier` port. Its input is the immutable task definition, attempt identity, inspected output artifacts (including computed digests), and criterion definition. It returns a structured result with verifier implementation identity/version and evidence references. It must not accept a worker-supplied pass/fail result as authoritative.

The verifier authority must be established by application composition, not by a caller-supplied `verifier` string. The executing worker identity is carried from the durable task claim and must be rejected if it is also the verifier principal. A human-review criterion must use a separately authorized human approval path; it must not be silently satisfied by an automated verifier.

### 3. Attestation and event contract

Persist a versioned verification attestation binding:
- run, project, task, and exact attempt;
- criterion ID and verification method;
- exact output contract IDs, artifact references, and SHA-256 digests;
- verifier principal and implementation/version;
- result, timestamp, and a unique attestation ID.

The event must be emitted only through the trusted verification service. If verification crosses a process or service boundary, authenticate the attestation with a configured signing key or equivalent service identity and validate it at the event-ingestion boundary. Do not treat a TypeScript interface or a free-form verifier name as an authorization mechanism.

### 4. Completion gate

Before accepting task completion:
- require every required output contract exactly once;
- resolve every output artifact through the scoped artifact reader and recompute its digest;
- require passing attestations for every required task criterion on the current attempt;
- require those attestations to bind to the exact output artifact references and digests being completed;
- reject attestations from the executing worker or untrusted principals;
- reject stale attestations from previous attempts and mismatched graph/task definitions.

Phase and project completion must remain gated by their own required criteria and task states. Human-review criteria remain explicitly human-authorized.

### 5. Migration and compatibility

Do not silently reinterpret historical `verification_recorded` events as trusted attestations. Existing events should replay as legacy/untrusted evidence until explicitly reverified or migrated through an auditable migration event. Version the event contract and preserve replay compatibility.

## Implementation sequence

1. Implemented: scoped content-addressed artifact storage and injected verifier service.
2. Implemented: legacy verification events remain explicitly untrusted; trusted attestations bind to a declared output contract.
3. Implemented: task completion re-reads output/evidence bytes and recomputes digests before appending completion.
4. Implemented: focused tests for mutation-after-verification, stale attempt, duplicate/missing outputs, cross-binding, and untrusted evidence.
5. Remaining: automated phase-level verification for execution-based criteria, explicit Forge artifact adapter/manifest, and stronger process-boundary verifier authentication if verification moves outside the trusted application process.
6. Project dispatch remains fail-closed under the default-disabled host policy and requires explicit authenticated dispatch when enabled. Forge integration and deployment remain separately gated and are not granted by project approval or worker completion.

## Non-goals and safety boundary

This work does not grant Forge execution authority. A valid verification result proves only that the configured verifier accepted the scoped artifacts against the configured criteria; it does not authorize deployment, mutation, browser activity, or other external side effects. Scheduler dispatch IDs still require receiver-side deduplication before any external execution is considered safe.
