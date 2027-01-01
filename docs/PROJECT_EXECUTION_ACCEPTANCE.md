# Project Execution Acceptance

## Deterministic acceptance scenario

The integrated acceptance test is:

```powershell
npm run build
node --test dist/intelligence/projectExecutionAcceptance.e2e.test.js
```

It runs against an isolated temporary RunStore, Blackboard projection, artifact store, deterministic mock Council providers, and an explicitly enabled test-only policy. It does not contact live providers, enable the production host policy, invoke Forge, or deploy anything.

The scenario exercises the complete controlled lifecycle:

1. Persist a project proposal and reject project start before approval.
2. Approve the exact persisted proposal and start the project.
3. Start a phase and assert that neither project start nor phase start implicitly dispatches work.
4. Explicitly dispatch a Council task; produce an artifact, independently review it, and complete the task.
5. Reject phase completion while a required human-review criterion is still unresolved.
6. Record the required phase review, complete the phase, and reject dependent-phase start before milestone acceptance.
7. Persist an attributed milestone acceptance, explicitly start the dependent phase, and dispatch its task.
8. Complete and accept the second phase, then verify the project reaches its completed state.

## Remaining acceptance boundaries

- The test is a runtime-level integration test with deterministic providers. It is not a browser-driven UI test and does not prove live-provider reliability.
- Authenticated HTTP lifecycle and security behavior remains covered by `security.http.test.ts`, including session/CSRF checks, stale graph versions, review restrictions, disabled-policy behavior, and explicit phase progression.
- Phase-level `automated_test` criteria use the authenticated trusted-verification route and host-owned fixed profiles. Evidence is persisted as a scoped artifact and its digest is recorded in RunStore. `runtime_smoke` remains fail-closed until a separate OS/container sandbox is configured. Human/manual phase criteria continue to use the authenticated local-session review route.
- The production host policy remains disabled by default. No live project execution or autonomy activation is part of this acceptance run.
- Forge integration, repository mutation, deployment, and other external side effects remain outside this worker's authority.
