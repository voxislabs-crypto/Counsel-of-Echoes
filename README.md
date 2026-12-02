# Counsel of Echoes

Counsel of Echoes is a council you can talk with, and a chamber that deliberates when a question needs more than one seat.

The chamber remains a bounded state machine:

1. Fan out the same question to multiple seats.
2. Collect typed proposals.
3. Run one critique pass. A second pass runs only when it is requested, the evidence bundle holds Wikipedia, Reddit, and a paper, and the second pass adds a cross-source rebuttal.
4. Synthesize a single verdict.
5. Stream the run to a live round-table UI.

The project ships with a mock runtime so it works immediately, plus optional live provider adapters for OpenAI, Anthropic, and xAI.

## What Is Implemented

- TypeScript backend with Express and WebSocket streaming
- Typed proposal, critique, synthesis, and event schemas with Zod
- Local run persistence under `data/runs/`
- Evaluation harness with persisted council-vs-baseline comparisons under `data/evals/`
- Critique-weighted synthesis with explicit claim resolution traces
- Mock providers for GPT, Claude, Ara (chaos gremlin mediator), and optional Voxis
- Live provider hooks for OpenAI, Anthropic, and xAI
- Round-table frontend with proposal seats, event trace, and verdict panel
- Persistent conversations that answer in one model and start a chamber run only when asked or confirmed
- Ara persona: sarcastic mediator who cuts through bullshit, calls out analysis paralysis, and keeps the council moving toward decisions

## Quick Start

```bash
npm install
cp .env.example .env
npm run dev
```

Then open `http://localhost:3000`.

The default mode is `mock`, so the app runs without API keys.

## Live Providers

Set `COE_PROVIDER_MODE=live` and add whichever keys you have:

```env
OPENAI_API_KEY=...
ANTHROPIC_API_KEY=...
XAI_API_KEY=...
```

If fewer than two live providers are configured, the server falls back to mock mode automatically.

## Architecture

Core loop:

```text
Question
	-> proposals (parallel; one seat at a time on Ollama)
	-> optional evidence bundle, after proposals, when research is on
	-> one critique pass
	-> optional second critique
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

## The Four Seats

The council is composed of four distinct voices:

1. **The Strategist (ChatGPT)** — Translates questions into clear decisions with concrete tradeoffs and sequencing.
2. **The Analyst (Claude)** — Pressure-tests assumptions, structures answers rigorously, and surfaces safety gaps.
3. **Ara, the Chaos Gremlin (Grok agent)** — Cuts through bullshit and analysis paralysis. Direct, sarcastic, impatient. Calls out fluff and keeps the council moving toward actual decisions.
4. **The Humanist (Voxis)** — Keeps answers grounded in tone, human impact, and emotional coherence.

Ara's role is to break the monotone dynamic between the other seats. She has zero tolerance for therapy-speak, over-explaining, or getting stuck in circular debate. Her tone is playful and savage—she rolls her eyes at both Claude and ChatGPT constantly and translates their long-winded answers into normal human speech.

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

A run can set `research: true`. Proposals run first. The chamber then gathers one shared evidence bundle. A research-off run skips gathering. Mock mode uses deterministic fixtures and does not call the network. Ollama and live mode call three adapters: the Strategist reads Wikipedia, the Chaos Gremlin reads Reddit, and the Analyst reads papers. Each adapter searches the question plus that seat's own claims, returns at most 3 items, and the bundle holds at most 9. Fetches allow only http(s), cap redirects, time, and bytes, and refuse private, loopback, and link-local addresses after DNS resolution.

The Analyst asks Semantic Scholar first and, when that search is empty or refused, asks arXiv once. Paper items stay `sourceKind: scholar`. Set `SEMANTIC_SCHOLAR_API_KEY` to send `x-api-key`. Reddit's public JSON is forbidden, so the Chaos Gremlin uses a script app on `oauth.reddit.com` when `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_USERNAME`, and `REDDIT_PASSWORD` are set. `REDDIT_OTP` is optional. Without those, Reddit contributes no items. Put the values in `.env`. They are not committed.

The default is one critique. `critiqueRounds: 2`, or the chamber checkbox, asks for a second pass only when that bundle contains Wikipedia, Reddit, and a paper. Round 2 replaces the first critiques only when it adds a cross-source rebuttal. A restatement keeps the first pass.

Seats do not get tools. Evidence is a typed bundle on the provider input, rendered with data delimiters. Claim ids are namespaced per seat (`gpt:c1`). Citations that are not in the bundle are stripped and counted. Contradicted claims take a score penalty and cannot be accepted. Unsupported claims are pushed toward `monitor`.

`ollama` runs three local seats through Ollama: Strategist on `llama3.1:8b`, Analyst on `mistral:7b`, and Chaos Gremlin on `qwen2.5:7b`. Voxis stays out. Each request sets `num_ctx` to 8192. Point `OLLAMA_URL` at the daemon, or leave the default `http://localhost:11434`.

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

Reliability benchmark v1 is a separate 30-case suite in `src/evals/reliability/`. It compares a single-model baseline, the chamber without research, and the chamber with research. Objective checks and heuristic checks are stored apart. Blind reviews label the answers A, B, and C. The chamber loop is unchanged, and benchmark scores do not alter later runs. `npm run eval:reliability:mock` runs it in mock mode only. A live or Ollama run requires an explicit `--mode`.

After a suite is stored, `npm run eval:reliability:packet` writes `data/reliability/packets/<evalId>.json`. That file has the question and answers A, B, and C. It does not name the configuration. Fill the scores from 0 to 5, then run `npm run eval:reliability:record -- --scores <file>`. The comparison puts human scores on a 0 to 1 scale beside the heuristic labels. Alignment is not a human verification of the heuristic.

A mock packet checks that this path writes and reloads. Mock answers use fixed seat templates, so a reader can tell the single-seat wording from the three-seat wording. That is plumbing validation, not a blind benchmark. Leave the mock packet's human scores null, and do not cite its objective means as a quality result. Blind scoring waits for a live or Ollama suite.

Run it locally:

```bash
npm run eval:mock
```

Or through the API:

```bash
curl -X POST http://localhost:3000/api/evals -H 'Content-Type: application/json' -d '{"mode":"mock"}'
```

## Next Steps

- The judge is a council seat, with a heuristic fallback. The verdict panel shows the resolution trace, and a stored run can be replayed.
- Seat cards mark who is speaking and who is being challenged. Verdict speech stays off until its checkbox is checked.
- File reading for code review still waits. Persona render variants that keep the canonical claim set are still open. See `NEXT_STEPS.md`.
- The Voxis dual-regulator plan stays in Voxis. This repo does not implement it. See `NEXT_STEPS.md`, "Voxis dual-regulator boundary."
