# Project Independent Verification

## Status

Partial implementation. A scoped content-addressed artifact store and an injected verifier service now exist, with focused tests. The service reads actual bytes from the task/attempt/contract scope, computes SHA-256 itself, checks the durable active attempt, rejects worker/verifier identity collisions, and refuses to auto-satisfy human/manual criteria.

The graph now distinguishes legacy verification records from trusted records. `recordVerification()` always persists `trust: legacy`; legacy events replay as untrusted and cannot satisfy task completion. The trusted server-composition path persists `trust: trusted` and binds each attestation to an output contract. `completeTask()` requires a passing trusted attestation for every required criterion and checks that its contract ID, artifact reference, and digest exactly match one of the submitted outputs. The verifier service is the only current production-code caller of this trusted method; no HTTP route exposes it. This is an in-process composition boundary, not cryptographic authentication against arbitrary code running in the same process.

## Current boundary

- `ProjectExecutionGraphStore.recordVerification()` accepts caller-provided verifier identity, evidence reference, SHA-256 string, result, and timestamp.
- The repository does have a separate `ForgeBridge` that enumerates a small allowlisted set of files in a confined Forge task directory and persists an `EngineeringRecord`. However, that record currently stores artifact path strings and an excerpt, not immutable artifact bytes, per-file digests, or a project/task/attempt-scoped artifact manifest. Its task-directory path is not retained in the record. It therefore cannot yet serve as the PEG verification artifact store without a deliberate adapter and a stronger persisted artifact identity contract.
- A first durable `ProjectArtifactStore` now exists in `src/intelligence/projectArtifactStore.ts`. It stores immutable bytes under a content digest and scopes references to run, project, task, attempt, and output contract. Reads recompute the digest and validate scope metadata; callers cannot supply filesystem paths. This is a storage primitive only: it is not yet wired to Forge, the scheduler, or task completion, and it does not itself authorize a writer or verifier.
- The transition reducer validates criterion ownership and active attempt. It projects explicit trust metadata and output-contract binding. The trusted path is only safe when the service and verifier are established by trusted application composition; no cryptographic principal authentication is implemented.
- `completeTask()` now rejects legacy records and requires each required criterion's passing trusted record to bind to an exact submitted output contract, artifact reference, and digest. It does not itself re-read output bytes at completion time; artifact integrity was checked when the verification service read the scoped artifact, so a completion-time byte recheck remains outstanding.
- Repository search found no project artifact-store abstraction and no application route that invokes task completion. The current completion path is exercised directly by tests.
- The public legacy recording method can still accept fabricated labels, but its records are marked untrusted and cannot close a task. The trusted recording method must remain inaccessible to untrusted HTTP input and must only be called by trusted server composition.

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

1. Define artifact-reader and verifier ports with strict, project-scoped contracts.
2. Add a trusted verification service that reads actual artifact bytes, computes hashes, runs criterion checks, and emits attestations.
3. Change the transition/event schema and reducer so untrusted callers cannot append authoritative verification records. Keep any legacy ingestion path explicitly marked untrusted and unable to satisfy completion.
4. Bind completion to exact artifact hashes and current-attempt attestations.
5. Add adversarial tests: forged verifier labels, worker self-certification, mismatched artifact bytes/hash, swapped output refs, stale attempts, cross-project refs, duplicate attestations, missing required outputs, verifier failure, and replay of legacy events.
6. Only then expose a task-completion route or wire scheduler dispatch to a worker/Forge adapter.

## Non-goals and safety boundary

This work does not grant Forge execution authority. A valid verification result proves only that the configured verifier accepted the scoped artifacts against the configured criteria; it does not authorize deployment, mutation, browser activity, or other external side effects. Scheduler dispatch IDs still require receiver-side deduplication before any external execution is considered safe.
