# Counsel of Echoes

Counsel of Echoes is a council you can talk with, and a chamber that deliberates when a question needs more than one seat.

The chamber remains a bounded state machine:

1. Fan out the same question to multiple seats.
2. Collect typed proposals.
3. Run one critique pass.
4. Synthesize a single verdict.
5. Stream the run to a live round-table UI.

The project ships with a mock runtime so it works immediately, plus optional live provider adapters for OpenAI, Anthropic, xAI, Groq, NVIDIA NIM, and OpenRouter.

## What Is Implemented

- TypeScript backend with Express and WebSocket streaming
- Typed proposal, critique, synthesis, and event schemas with Zod
- Local run persistence under `data/runs/`
- Evaluation harness with persisted council-vs-baseline comparisons under `data/evals/`
- Critique-weighted synthesis with explicit claim resolution traces
- Mock providers for the three reasoning seats: GPT, Claude, and Ara (chaos gremlin mediator). Voxis is a context supplier, not a council seat. `COE_INCLUDE_VOXIS` does not add a participant.
- Live provider hooks for OpenAI, Anthropic, xAI, Groq, NVIDIA NIM, and OpenRouter
- Council frontend with three seats, a chamber, a shared blackboard, activity, and settings where the provider side panel and the Seats tab share the same assignments
- Persistent conversations that answer in one model and start a chamber run only when asked or confirmed
- Ara persona: sarcastic mediator who cuts through bullshit, calls out analysis paralysis, and keeps the council moving toward decisions

## Quick Start

```bash
npm install
cp .env.example .env
npm run dev
```

`npm install` configures the repository's `.githooks` pre-commit guard through `npm run prepare`. Run the same check independently with `npm run security:check-staged`, or scan a pushed commit range with `npm run security:check-range -- <base> <head>`. `git commit --no-verify` can bypass the local hook, but pull requests and relevant pushes run the same validation in GitHub Actions. The repository's branch protection rules must require the `staged-secret-guard` job to make that CI check mandatory.

Then open `http://localhost:5000`.

The default mode is `mock`, so the app runs without API keys.

## Provider APIs and LLM Seats

Open **Settings → Providers**. The table lists each provider. Its side panel configures the endpoint and credential, tests the saved connection, and discovers models. Save endpoint and credential changes before testing; a connection test uses only the saved provider endpoint and saved credential. That same panel can attach the open provider and one discovered model to Architect, Contrarian, or Catalyst. **Settings → Seats** edits those same three assignments. Both write `PUT /api/seats`, which stores all three seats together. Attaching one seat from the provider panel keeps the other two as they are. A seat can keep a model that has dropped out of the provider's latest catalog. Choosing a different model still requires one that provider has discovered. These seats are stable conversational identities, not fixed capability boundaries; active assignments can vary independently. A normal chamber run uses these saved assignments; selecting Mock or Ollama in the chamber remains an explicit legacy-mode override. Run records include a credential-free snapshot of the provider, model, and endpoint used by each seat.

Provider credentials are encrypted with AES-256-GCM in `data/providers/registry.json`; seat assignments are stored separately in `data/settings/seat-bindings.json`. Seat assignments use the same temporary-file replacement, and the in-memory assignments change only after that replacement succeeds. These persistence directories and `.env` files are ignored by Git. Before saving API keys, set `COE_CREDENTIAL_ENCRYPTION_KEY` to at least 32 bytes of random material and keep it outside the repository. For example, generate a value with `openssl rand -base64 32` and put it in your server environment. Losing this value makes saved credentials unreadable.

The app binds to `127.0.0.1` and is a single-user local-only application; it does not provide authentication. Every HTTP request must use the exact `localhost` or `127.0.0.1` Host and the actual application port. State-changing API requests additionally require a matching local HTTP Origin and the `X-COE-CSRF: 1` header. WebSocket handshakes require a matching local Origin and Host. Missing, `null`, mismatched, and non-local browser origins are rejected for state-changing API requests and WebSocket handshakes; the app does not enable CORS. These checks do not make exposing the app through a network proxy safe. Do not expose it beyond the local machine without adding an appropriate authentication and proxy policy.

Environment-based provider keys remain supported and are never returned by the settings API. Save a new endpoint or key before testing; unsaved values are not sent to providers. A saved credential can be explicitly removed from Settings without deleting its endpoint configuration. Replacing an API key keeps the endpoint and resets its test status. Changing an endpoint with an existing saved key requires re-entering the key or explicitly confirming reuse in Settings; declining cancels the save. The saved key is never populated into the UI. Discovered models and test status are reset because they belong to the previous endpoint.

The provider store format remains backward compatible and no key-rotation migration is performed. Provider state is serialized and flushed to a restrictive same-directory temporary file before atomic replacement. A failed write or replacement keeps the previous store and cleans the attempt's temporary file where possible; overlapping registry mutations are serialized. This provides failure-safe file replacement for the supported Node/Linux and Node/Windows rename behavior, not a claim of full crash consistency or directory-entry durability. Startup verifies that every encrypted credential can be decrypted and exits without modifying the store when the configured encryption key is missing or incorrect. Restore the original `COE_CREDENTIAL_ENCRYPTION_KEY` to recover existing credentials. If that key is permanently lost, credentials cannot be decrypted and must be removed from the local store and re-entered; do not overwrite the store hoping to recover them.

## Live Providers

Set `COE_PROVIDER_MODE=live` and add whichever keys you have:

```env
OPENAI_API_KEY=...
ANTHROPIC_API_KEY=...
XAI_API_KEY=...
GROQ_API_KEY=...
NVIDIA_API_KEY=...
OPENROUTER_API_KEY=...
```

If fewer than two live providers are configured, the server falls back to mock mode automatically.

## Architecture

Core loop:

```text
Question
	-> optional pre-research evidence bundle
	-> parallel proposals
	-> single critique pass
	-> synthesis
	-> streamed verdict
```

Important separation:

- Truth layer: typed proposals, critiques, synthesis
- Presentation layer: streaming UI, seat styling, dramatic framing

That keeps the theatrical interface from contaminating the factual reasoning path.

A conversation is a separate record from a run. The thread can outlive any deliberation, and a deliberation can be absent. See [Conversation](#conversation).

## Conversation

`data/conversations/` stores each thread as JSON. Creating a conversation does not create a run.

Ordinary messages go to one model: the mock completer, the first configured live provider, or Ollama's Strategist model (`llama3.1:8b`) so a fourth local model is not loaded. The call is a message list. It does not use seat `respond()`, and it does not call Voxis.

The router is confirm-first.

- A normal question, including one about architecture, stays in the thread.
- Two decision signals, or a direct choice between alternatives, ask for a `yes` before the chamber starts.
- An explicit request such as "run the council on ..." starts a run immediately.
- `COE_CONVERSATION_ROUTER=explicit-only` skips the offer and deliberates only on an explicit request.

The run is the existing council loop, with `research` left off. Its id is stored on the conversation. The chat request returns when the run has been accepted, not when the chamber finishes. Completion writes a verdict back into the thread. Failure writes the failure and leaves the thread open. A run that ends without a verdict is recorded as a failure.

The model sees a folded summary of older turns plus the latest window. The stored transcript is kept whole.

A fenced recommendation, when the model produces one, has an objective, rationale, scope, and string risks. It is not an implementation packet, and accepting it does not modify a repository or call Forge.

An explicit request such as "ask Forge to audit the repository" is the only conversation path that invokes Forge. Ordinary technical discussion, including a request to refactor, stays in the thread. A chamber verdict does not start Forge. The bridge calls `forge.py` with `--investigate`, `--plan`, or `--direct` inside an authorized repository. It does not approve, apply a verdict, pass shell commands, or send Council credentials. Implementation from the thread stays off unless `COE_FORGE_ALLOW_IMPLEMENT=true`. The process also needs `COE_FORGE_BRIDGE=explicit`, `COE_FORGE_ROOT`, and `COE_FORGE_ALLOWED_REPOS`. A Forge result is evidence for the council. It does not decide the thread.

The chamber form still starts a full run on its own. The conversation view can open a linked run in that chamber.

## Council loop

The Council tab runs a separate, bounded deliberation through CouncilLoop. **Run council loop** sends the question to Architect (model_a), Contrarian (model_b), and Catalyst (model_c). Each seat opens privately, then bids for the floor. The current moderator remains deterministic: it selects the next seat from bids, urgency, recency, and repeat-move penalties. The Judge is a separate, non-voting provider assignment; it observes the debate and can temporarily pause the three seats to answer the user. The Judge's conversational prompt receives the objective, Blackboard, full debate transcript, pending bids, prior observations, and Judge-user dialogue history.

CouncilLoop runs are persisted through RunStore lifecycle events and checkpoints. User interruptions are checkpointed before the Judge provider request begins. The Judge's response and any structured handoff note are projected back into the loop Blackboard before the seats resume. Provider/model assignments are captured in the run start event and recovery snapshot without credentials. The Judge aside currently has a 45-second silence release and a three-exchange cap. The debate has a 12-turn hard cap, including the three openings. Recovery restores the latest checkpoint as a paused session; it does not resume an in-flight provider request.

Important current boundary: the CouncilLoop Blackboard is still a loop-local projection persisted in its snapshots; it is not yet unified with the formal RunStore-backed collaboration Blackboard. The Judge can now emit validated, durable control recommendations (continue, redirect a branch, request a registered workflow, ask the user, or conclude). Branch and workflow recommendations are non-executing and require independent confirmation. The Judge can recommend a next speaker from the current bids; the deterministic moderator validates that recommendation against eligible bids and remains the fallback. The Judge can also pause for user input or propose a branch/workflow. It does not activate the Dynamic Adapter or Forge. Initial conversational/coding classification remains in the deterministic router, and the coding lane currently reports that its workspace is not built. Forge is not invoked by this route. A normal **Send** still uses the separate conversation service.

The internal `EngineeringCollaborationService` now routes challenge responses through the shared `issue-negotiation` protocol, RunStore-backed Blackboard projection, reactive scheduler, and work queue. Each challenge opens a versioned thread, schedules its target seat, and records the provider's response as a protocol-validated action. This integration is covered by focused tests, but it does not add a new HTTP/UI route or Forge authority. Independent review and challenge generation remain bounded provider stages; patch construction and cross-review retain their separate authorization checks.

## The Three Seats

The council is composed of three reasoning seats. Voxis is not a fourth participant. It can supply context to an Ollama round, and `COE_INCLUDE_VOXIS` does not change the seat count. The sidecar stays behind `VOXIS_CONTEXT` and `VOXIS_URL`.

1. **Architect** — Systems thinking, synthesis, and strategic structure.
2. **Contrarian** — Critical analysis, evidence scrutiny, and challenging assumptions.
3. **Catalyst** — Creative disruption, experimentation, and unconventional approaches.

These are stable conversational identities, not provider names or fixed capability boundaries. Provider and model assignments are interchangeable. Edit them from **Settings → Providers** or **Settings → Seats**; both save the same three seats. Active work roles stay separate from seat identity. A seat can take on research, engineering, review, negotiation, or another assignment without changing its name. Catalyst retains the council's direct, irreverent counterweight to over-explaining and circular debate; that conversational style does not restrict its active role.

### Future direction: federation

CoE's longer-term direction includes collaboration among independently governed Councils. Each participating Council must retain its own identity, organizational policy, trust boundary, data custody, capabilities, and audit history. Councils should exchange only explicitly authorized, provenance-tagged artifacts or scoped work requests; federation must not imply unrestricted access to another Council's private context, repositories, credentials, or event history. Identity, active role, policy, capability, and orchestration remain separate concerns. Dynamic Council specializations and recursive/nested Council topologies remain exploratory future options, not current runtime commitments. The detailed principles, prerequisites, and staged threat-model work are recorded in [the collaboration and scope roadmap](docs/intelligence-orchestration/COE_COLLABORATION_AND_SCOPE_ROADMAP.md#future-direction--federated-independently-governed-councils-2026-12-23). Federation-ready boundaries are a design constraint; federation runtime is deferred until the local Council, Forge, Blackboard, provenance, authorization, and operational controls are stable.

The synthesis pass is now judge-driven and vote-aware. It now:

- gives each seat an explicit viewpoint before the final decision
- triggers a majority vote when seats disagree (2-of-3 rule for three seats)
- classifies claims as `accepted`, `monitor`, or `rejected`
- emits a machine-readable `resolutionTrace` and deliberation record for evaluation and debugging
- emits a `decisionRationale` summary with key factors behind the selected direction

## Scripts

```bash
npm run dev
npm run build
npm run start
npm run eval:mock
npm run eval:benchmark:mock
npm run eval:benchmark:report:mock
```

## Project Hygiene

- Every major behavioral or architecture update should include a matching README update in the same commit.
- Keep protocol sections current when synthesis contracts, vote logic, or evaluation dimensions change.

## Research

A run can set `research: true`. Before proposals, the chamber gathers one evidence bundle for the question. Mock mode uses deterministic fixtures. Live mode uses Wikipedia's public API through a fetch guard that allows only http(s), caps redirects, time, and bytes, and refuses private, loopback, and link-local addresses after DNS resolution. Seats do not get tools. Evidence is a typed bundle on the provider input, rendered with data delimiters. Claim ids are namespaced per seat (`gpt:c1`). Citations that are not in the bundle are stripped and counted. Contradicted claims take a score penalty and cannot be accepted. Unsupported claims are pushed toward `monitor`.

`ollama` runs three local seats through Ollama: Strategist on `llama3.1:8b`, Analyst on `mistral:7b`, and Chaos Gremlin on `qwen2.5:7b`. Voxis stays out. Each request sets `num_ctx` to 8192. Point `OLLAMA_URL` at the daemon, or leave the default `http://localhost:11434`.

## Local Software Reconnaissance (Planned)

The Engineering Council roadmap includes an optional REA reverse-engineering adapter for evidence-producing inspection of authorized local software targets. REA is a separate analysis capability, not a fourth seat or an execution authority. Integration is not yet implemented; installation, dependency and data-handling review, isolation, target allowlists, provenance-preserving evidence normalization, and explicit approval gates are required first. See [REA Reverse-Engineering Capability](docs/REA_REVERSE_ENGINEERING_CAPABILITY.md) for scope and acceptance criteria.

## Evaluation Harness

The repo can now score the council against a single-agent baseline.

What it does:

- Runs a default suite of prompts designed for ambiguity, tradeoffs, and disagreement
- Executes the full council loop for each case
- Executes a single-agent baseline using `COE_BASELINE_AGENT` or `gpt` by default
- Scores both outputs across structure, actionability, calibration, conflict resolution, prompt-signal coverage, and factual accuracy
- Tracks deliberation protocol metrics including agreement rate, vote-required frequency, `challengeAbsent`, minority-overruled frequency, and a minority correctness proxy
- Persists a full result bundle under `data/evals/`

Benchmark mode:

- Use `npm run eval:benchmark:mock` for a 13-case side-by-side council-vs-baseline benchmark.
- Use `npm run eval:benchmark` to run the same benchmark in your configured provider mode.
- Use `npm run eval:benchmark:report:mock` for a compact table report plus full JSON output.
- Use `--report-only` with `src/evals/cli.ts` to output only the compact report.

Run it locally:

```bash
npm run eval:mock
```

Or through the API:

```bash
curl -X POST http://localhost:5000/api/evals -H 'Content-Type: application/json' -d '{"mode":"mock"}'
```

## Next Steps

- The operational event integration design is recorded in [COE_OPERATIONAL_EVENT_INTEGRATION_PLAN.md](docs/intelligence-orchestration/COE_OPERATIONAL_EVENT_INTEGRATION_PLAN.md). The current WebSocket remains run-scoped; the global operational feed is not implemented yet.
- The formal claim-resolution Judge in src/core/judge.ts remains separate from the new non-voting conversational Judge in src/councilLoop/. Their responsibilities and names still need final consolidation. The verdict panel shows the resolution trace, and a stored run can be replayed.
- Seat cards mark who is speaking and who is being challenged. Verdict speech stays off until its checkbox is checked.
- File reading for code review still waits. Persona render variants that keep the canonical claim set are still open. See `NEXT_STEPS.md`.
- The Voxis dual-regulator plan stays in Voxis. This repo does not implement it. See `NEXT_STEPS.md`, "Voxis dual-regulator boundary."
