# Project UI-to-Runtime Acceptance

## Command

```powershell
npm run test:ui
```

The command builds the project and launches a headless Microsoft Edge instance against an isolated local test server. Set `COE_EDGE_PATH` when Edge is installed outside the default Windows path.

## Covered browser workflow

The browser drives the actual served `public/index.html`, `app.js`, and `projectGraphs.js` interface. It uses a temporary RunStore, temporary artifact storage, mock Council planning seats, mock worker providers, and a test-only enabled execution policy. It does not load the user's project data, use live provider credentials, contact live providers, or enable the production host policy.

The test verifies:

1. The Projects workspace loads and displays the host execution-policy status.
2. The UI submits a project objective and renders the persisted proposal.
3. Exact-proposal approval succeeds through the browser's local session and CSRF flow.
4. Starting the project enables the initial phase but makes zero worker calls.
5. Explicit dispatch runs the first task and the UI refreshes its completed state.
6. The UI runs a host-configured automated phase criterion against the persisted task output and records trusted evidence.
7. The phase-completion control becomes enabled only after automated verification passes.
8. Phase completion and milestone acceptance work through the UI.
9. Starting the dependent phase makes no worker calls.
10. A second explicit dispatch completes the dependent task.
11. The second phase can be completed and its milestone accepted.

The test also exercises the bounded phase-transition action identifiers using realistic generated project, phase, and session identifiers.

## Known scope

This is a browser integration acceptance test using deterministic mock providers. It proves the client-to-HTTP-to-runtime path, session/CSRF behavior, project state refresh, explicit dispatch boundaries, and host-configured automated phase verification. It does not prove live-provider reliability, production policy activation, Forge integration, deployment, or sandboxed runtime-smoke execution.
