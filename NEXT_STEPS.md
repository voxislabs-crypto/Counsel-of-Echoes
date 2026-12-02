# Next Steps

Counsel of Echoes has a three-seat council loop, a council-versus-baseline eval harness, and a critique-weighted synthesis pass. The judge is a council seat, with preference claude, then gpt, then grok, and a heuristic fallback. Dispositions stay `accepted`, `monitor`, and `rejected`.

Voxis stays a localhost context sidecar. It does not fetch external evidence, and it is not a fourth seat.

Heterogeneous evidence, the eval harness, routing audit, and the chamber trace are in the tree. File reading for code review still waits. A live three-source bundle has not been observed on this machine.

## Research today

Research runs only when the request sets `research: true`. A research-off run skips gathering, and that path has to keep succeeding.

When research is on, proposals run first. `gather()` then runs once. The query is the question plus that seat's own claim statements. A seat with no claims searches the question. Mock mode uses fixtures. Ollama and live call the Strategist Wikipedia adapter, the Chaos Gremlin Reddit adapter, and the Analyst paper adapter, then put the results in one shared bundle in that order. Each adapter returns at most 3 items. The bundle holds at most 9. Each item has an id, title, source URL, and an excerpt of at most 800 characters. `sourceKind` is `wikipedia`, `reddit`, `scholar`, or `fixture`. Unknown evidence ids are stripped. An empty search is recorded and the round continues. `evidenceId` on a finding stays a required string. A null id is filled only from a source the finding or its claim already names.

Seats stay gpt → llama3.1:8b (Strategist), claude → mistral:7b (Analyst), grok → qwen2.5:7b (Chaos Gremlin).

The bundle is shared. Each adapter searches the question together with that seat's claim statements. Run context and Voxis text stay local.

## External sources

Add read-only sources as evidence input. Proposal, critique, and synthesis schemas stay. The three seats stay. Research-off still skips gathering.

### Phase 1 — Source adapters

Each adapter takes a query and returns 1–3 packets that map onto the current evidence item: id, title, source URL, excerpt, and source kind. No full-page dumps. Each adapter is tested on its own before the council calls it.

- Strategist → Wikipedia. Search and extract already live in `src/research/wikipedia.ts`. This phase assigns that client to the Strategist. It does not add a second Wikipedia client.
- Analyst → Semantic Scholar or arXiv. Public endpoints, no key for basic use. Return titles, abstracts, and DOIs or URLs.
- Chaos Gremlin → Reddit public JSON. A configurable subreddit list starts with r/changemyview, r/AskHistorians, and topic-specific subs. Return post titles, top comments, and permalinks. Filter on score and age.

Guardrails for this phase:

- A failed or rate-limited call returns no items and the run continues.
- Outbound queries are the question or a claim statement. Run context and Voxis persona text stay local.
- At most 3 items per adapter. Excerpts stay inside the current 800-character cap.
- Every packet stores its source URL.
- New hosts go through `safeFetch`.
- Mock mode keeps using fixtures.

### Phase 2 — Evidence bundle

When research is on, call the adapters and normalize their packets into the evidence bundle. `evidenceFindingSchema` stays as it is. The shared cap of 3 items rises to at most 9, three per seat, and `sourceKind` gains scholar and reddit values. Critique prompts already tell models to copy `evidenceId` from the bundle.

The claim-aware call runs after proposals exist. A seat with no claim statements searches the question alone.

### Phase 3 — Seat-specific retrieval

Done. Strategist and Analyst queries stay the subject plus that seat's claim. Extra keywords were tried and dropped because they sent a Mount Everest search to an unrelated article. Analyst papers still have to carry an abstract, and Semantic Scholar results still rank by citation count. A decision question (`should`, `versus`, `between`) adds `objections` to the Chaos Gremlin query. A run may set `researchOptions.subreddits` or `researchOptions.scholarQuery`. Voxis does not supply that override and does not perform the fetch.

### Phase 4 — Multi-round critique

The default stays one round. `critiqueRounds: 2`, or the chamber checkbox, asks for a second pass only when the bundle contains Wikipedia, Reddit, and a paper. Round 2 replaces the first critiques only when it adds a cross-source rebuttal. A restatement keeps the first pass. The comparison is a `critique.round` event.

On 2026-11-29 a live gather for the height of Mount Everest returned Wikipedia titles and nothing else. Reddit's public JSON answered 403, and its public feed answered Not Found for this client. Semantic Scholar answered 429 with no `Retry-After`. A later probe of arXiv's export API returned papers. The Analyst now tries Semantic Scholar, then one arXiv search. `SEMANTIC_SCHOLAR_API_KEY` is sent as `x-api-key` when it is set, with one retry only when `Retry-After` is present and at most two seconds. Reddit uses a script-app password grant (`REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_USERNAME`, `REDDIT_PASSWORD`, optional `REDDIT_OTP`) and `oauth.reddit.com`. Without those, Reddit returns no items and does not call the blocked public JSON. The second critique stays gated until one bundle actually holds Wikipedia, Reddit, and a paper.

### Order

1. Wikipedia adapter assigned to the Strategist, with research on. In `src/research/seatSources.ts`. A research-on run fills the shared bundle from that adapter. Analyst and Gremlin still read the same bundle.
2. Reddit adapter for the Gremlin, with the same check. In `src/research/reddit.ts`, assigned in `src/research/seatSources.ts`. A research-on run appends those items to the shared bundle. The default subreddits are r/changemyview, r/AskHistorians, and r/explainlikeimfive.
3. Scholar adapter for the Analyst. In `src/research/scholar.ts`, assigned in `src/research/seatSources.ts`. A research-on run appends those items after Wikipedia and Reddit. The client tries the Semantic Scholar graph search, then arXiv's export API. An optional `SEMANTIC_SCHOLAR_API_KEY` raises the Scholar limit. Paper items stay `sourceKind: scholar`. The source URL shows whether the hit is a DOI, a Semantic Scholar page, or an arXiv abstract.
4. One three-source run, then a decision on the second critique round. The decision is above: the second pass exists and stays off until that bundle shows up.

## Code review

Code reading is not a research adapter. A run can set `lens` to `code` and paste the snippet into context. Proposal, critique, and synthesis prompts then ask for one concrete implementation, a challenge when another pattern is stronger, and a verdict that records the competing choices. The output schemas stay the same. File access waits until those prompts show real technical disagreement.

## Evaluation

Done in the benchmark suite and the eval record.

1. `domainEvalCases` adds conversation-versus-chamber, contradicted evidence, code-lens scope, and router audit.
2. Each case stores a blind pair. The texts are Answer A and Answer B. `POST /api/evals/:evalId/reviews` saves scores by position. The stored order is what later says which side was the council.
3. A new suite records `regression` against the newest earlier suite of the same mode in `data/evals/`. The report prints score deltas and cases whose council score fell or whose winner changed.
4. Reliability benchmark `reliability-v1` is a separate 30-case suite in `src/evals/reliability/`. It compares a single-model baseline, the chamber without research, and the chamber with research. Objective phrase checks and heuristic checks stay in different fields. Blind labels are A, B, and C. Raw results go to `data/reliability/`. Scores do not change later chamber runs. `npm run eval:reliability:mock` stays on mock unless `--mode live` or `--mode ollama` is passed. The older two-arm harness is unchanged.
5. A stored suite can be scored by a person without seeing which arm wrote the answer. `npm run eval:reliability:packet` writes the question and answers A, B, and C. `npm run eval:reliability:record -- --scores <file>` stores integers from 0 to 5 and prints how they sit next to the heuristic labels. A null score stays missing. The comparison does not mark the heuristic as human-verified, and it does not change the chamber.
6. The stored mock suite `23700bcb-f555-4132-968f-d33e45fd779b` and its packet stay unscored. Mock templates make the single-seat answer obvious next to the three-seat answers, so the packet is a plumbing-validation artifact. Its human scores stay null. It is not a benchmark result.

## Routing

The conversation surface is the lightweight router. Ordinary messages stay on one model. Two or more decision signals, or a choice between alternatives, ask for confirmation before the chamber starts. An explicit request convenes the council immediately and links the run to the thread. Set `COE_CONVERSATION_ROUTER=explicit-only` to skip the offer. Decisions are stored on the conversation as `route.decided` events. The chamber form still always starts a full run.

Done after the conversation router:

1. Each eval case stores `routerAudit`. An offer counts as aligned. A council win that the router would have left as ordinary talk does not. A direct deliberation is a miss when the baseline won.
2. A finished deliberation writes the resolution trace into the thread. The thread can still open the run in the chamber.

## UI

1. The verdict panel lists the resolution trace.
2. Replay walks the stored events for the open run. The latest eval suite can replay each council run.
3. Seat cards use an initial avatar. The speaking seat is marked, and the seat under critique is nudged. "Speak the verdict" uses the browser speech voice and stays off until checked. There is no separate voice engine.

## Voxis Integration

Voxis is a localhost context sidecar, not a seat. In ollama mode the orchestrator fetches one context block per seat before proposals, injects it into that seat's system prompt, and after synthesis fires a non-blocking `POST /api/internal/round`. Critique and synthesis do not call Voxis. A down sidecar yields empty context and the round still finishes.

Bind seats with `VOXIS_SEAT_GPT`, `VOXIS_SEAT_CLAUDE`, and `VOXIS_SEAT_GROK` on the Voxis process. CoE reads `VOXIS_URL` (default `http://127.0.0.1:3101`). Set `VOXIS_CONTEXT=false` to skip the sidecar.

## Voxis dual-regulator boundary

Voxis has two supervisory processes of its own: a Cognitive Regulation Council and a Memory Consolidation Council. The documents are `X:\Voxis\docs\dual-regulator\` (`CURRENT_STATE.md`, `DESIGN.md`, `IMPLEMENTATION_PLAN.md`). Status: shadow mode is implemented in Voxis. Live apply is off. Phase 9 is not started.

Counsel of Echoes does not host those councils and does not call them.

- The chamber stays the three-seat deliberation council. Strategist, Analyst, and Chaos Gremlin are unchanged.
- The conversation surface stays confirm-first. Ordinary turns stay on one model. An explicit request is still what convenes the chamber.
- The Voxis sidecar stays a context fetch before proposals and a non-blocking round write after synthesis. A down sidecar still yields empty context and the round still finishes.
- Do not add CRC or MCC calls to `src/providers/voxisContext.ts`, `src/providers/conversationComplete.ts`, or `src/conversation/service.ts`.
- A seat proposal, a Forge implementation packet, and a conversational recommendation stay three different artifacts. A Voxis influence note and a memory-lifecycle decision are neither of those.
- A chamber verdict still does not start Forge. An explicit conversation request can invoke Forge through `src/forge/bridge.ts` when the bridge is armed. Ordinary technical discussion does not.

The word council means three different things in these two repos:

1. The Counsel of Echoes chamber.
2. The conversation router, which decides whether to offer that chamber.
3. The Voxis CRC and MCC, which review Voxis behavior and memory on their own clocks.

Any later change on this side waits for an explicit request. Voxis shadow mode stays in that repo. Counsel of Echoes does not integrate it.

## Fallback path

The vote tally stays. A majority label is still the winning seat ballot. The work below hardens what happens when the model judge does not return a valid verdict, and what the heuristic is allowed to imply.

1. P0. A model-judge schema failure keeps the judge id, model name, reason (`schema`, `invalid-json`, or `request`), the issue paths with expected and received types, and a bounded copy of the raw body on `synthesis.fallback`. The raw body is no longer discarded.
2. P1. Heuristic verdicts are labeled heuristic. A schema fallback names the failed paths in that label. Each ballot is that seat's highest-scoring claim, and the chamber disposition is not worded as a shared answer or as evidence.
3. P1. A critique counts against a claim when a concern addresses that claim. A listed id that no concern addresses does not count. A concern that addresses an unlisted claim does.
4. P1. Next actions name adjudicated claims and their evidence status. Critique recommendation text is not copied into the action list.
5. P2. Overlap notes record contradiction, entailment, near-duplicate, and related claims. Entailment means the narrower claim's content stems sit inside the broader one, and that narrower claim is `leftRef`. A contradiction is an accepted/rejected split, or opposite negation on two specific stems. Those notes are written into the trace rationale and one compare action. They do not change scores or ballots.
6. P2. Confidence is spoken as three signals: consensus, evidence, and claim score. The stored `confidenceBand` remains the claim-score signal so older readers still have one field. A research-off run can show high consensus beside low evidence.

The tally functions are unchanged.

## Operational Notes

1. Run `npm run eval:mock` after synthesis changes to keep quality visible.
2. Use `POST /api/evals` for persisted comparisons from the running app.
3. Treat confidence calibration failures as first-class bugs, not cosmetic issues.
