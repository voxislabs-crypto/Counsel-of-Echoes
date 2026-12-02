import { mountConversation } from "./conversation.js";
import { FAILED_COPY, initialSeatCard, reduceSeatCard, WAITING_COPY } from "./seatState.js";

const state = {
  runId: null,
  socket: null,
  agents: new Map(),
  config: null,
  seenEvents: new Set(),
  events: [],
  replaying: false
};

const chamberView = document.querySelector("#chamber-view");
const conversationView = document.querySelector("#conversation-view");
const showChamber = document.querySelector("#show-chamber");
const showConversation = document.querySelector("#show-conversation");
const conversationUi = mountConversation({
  openRun: (runId) => {
    void openRun(runId);
  }
});

const runtimeMode = document.querySelector("#runtime-mode");
const modeSelect = document.querySelector("#mode");
const ollamaNote = document.querySelector("#ollama-note");
const agentsElement = document.querySelector("#agents");
const eventsElement = document.querySelector("#events");
const verdictTitle = document.querySelector("#verdict-title");
const verdictBody = document.querySelector("#verdict-body");
const verdictMeta = document.querySelector("#verdict-meta");
const runForm = document.querySelector("#run-form");
const submitButton = document.querySelector("#submit-button");
const lensCode = document.querySelector("#lens-code");
const researchOn = document.querySelector("#research-on");
const secondCritique = document.querySelector("#second-critique");
const replayButton = document.querySelector("#replay-run");
const speakVerdict = document.querySelector("#speak-verdict");
const loadEvals = document.querySelector("#load-evals");
const evalCases = document.querySelector("#eval-cases");
const contextField = document.querySelector("#context");
const contextPlaceholder = contextField.getAttribute("placeholder");

initialize().catch((error) => {
  console.error(error);
  addEventCard("System", "Failed to initialize the interface.");
});

async function initialize() {
  const configResponse = await fetch("/api/config");
  state.config = await configResponse.json();
  modeSelect.value = state.config.providerMode;
  conversationUi.setProviderMode(state.config.providerMode);
  syncModeUI();
  renderAgentCards(visibleAgents());
  connectSocket();
  showView(window.location.hash === "#conversation" ? "conversation" : "chamber");
}

showChamber?.addEventListener("click", () => showView("chamber"));
showConversation?.addEventListener("click", () => showView("conversation"));

function showView(name) {
  const conversation = name === "conversation";
  chamberView?.classList.toggle("hidden", conversation);
  if (chamberView) chamberView.hidden = conversation;
  conversationView?.classList.toggle("hidden", !conversation);
  if (conversationView) conversationView.hidden = !conversation;
  showChamber?.classList.toggle("active", !conversation);
  showConversation?.classList.toggle("active", conversation);
}

modeSelect.addEventListener("change", () => {
  syncModeUI();
  renderAgentCards(visibleAgents());
});

lensCode.addEventListener("change", () => {
  contextField.placeholder = lensCode.checked
    ? "Paste the code or persona text the seats should argue about. No file access yet."
    : contextPlaceholder;
});

function visibleAgents() {
  return state.config.agents.filter((agent) => {
    if (modeSelect.value === "ollama") {
      return agent.id !== "voxis";
    }

    return agent.id !== "voxis" || state.config.includeVoxis;
  });
}

function syncModeUI() {
  ollamaNote.classList.toggle("hidden", modeSelect.value !== "ollama");
  runtimeMode.textContent = `${modeSelect.value.toUpperCase()} mode`;
}

runForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = new FormData(runForm);
  const question = String(formData.get("question") ?? "").trim();
  const context = String(formData.get("context") ?? "").trim();
  const mode = String(formData.get("mode") ?? "mock");
  const lens = lensCode.checked ? "code" : "general";
  const research = Boolean(researchOn?.checked);
  const critiqueRounds = secondCritique?.checked ? 2 : 1;

  if (question.length < 10) {
    addEventCard("Validation", "Use a question with at least 10 characters so the council has something real to work with.");
    return;
  }

  resetRunState();
  submitButton.disabled = true;
  submitButton.textContent = "Council Running...";

  const response = await fetch("/api/runs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ question, context, mode, lens, research, critiqueRounds })
  });

  const body = await response.json();

  if (!response.ok) {
    addEventCard("Run rejected", body.message ?? "The council could not start.");
    submitButton.disabled = false;
    submitButton.textContent = "Start Council Run";
    return;
  }

  state.runId = body.runId;
  state.socket?.send(JSON.stringify({ type: "subscribe", runId: state.runId }));
  verdictTitle.textContent = "Deliberation in progress";
  verdictBody.innerHTML = "<p>The chamber is assembling proposals and preparing a single critique pass.</p>";
  verdictMeta.innerHTML = "";
});

function connectSocket() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  state.socket = new WebSocket(`${protocol}//${window.location.host}/ws`);

  state.socket.addEventListener("open", () => {
    addEventCard("System", "WebSocket connected. The chamber can stream events live.");
    if (state.runId) {
      state.socket.send(JSON.stringify({ type: "subscribe", runId: state.runId }));
    }
  });

  state.socket.addEventListener("message", (message) => {
    const event = JSON.parse(message.data);
    if (!event.type || !state.runId || event.runId !== state.runId) {
      return;
    }

    handleEvent(event);
  });

  state.socket.addEventListener("close", () => {
    addEventCard("System", "WebSocket disconnected. Refresh the page to reconnect.");
  });
}

function renderAgentCards(agents) {
  agentsElement.innerHTML = "";

  for (const agent of agents) {
    const seat = initialSeatCard();
    state.agents.set(agent.id, seat);
    const card = document.createElement("article");
    card.className = "agent-card";
    card.id = `agent-${agent.id}`;
    card.style.setProperty("--agent-glow", `${agent.accent}55`);
    card.style.setProperty("--agent-shadow", `${agent.color}33`);
    card.innerHTML = `
      <div class="agent-head">
        <div>
          <div class="agent-seat">${agent.seat}</div>
          <div>${agent.label}</div>
        </div>
        <div class="agent-badge" title="${agent.role}">${agent.label.slice(0, 1).toUpperCase()}</div>
      </div>
      <p class="agent-copy" id="agent-copy-${agent.id}">${seat.copy}</p>
      <div class="agent-meta" id="agent-meta-${agent.id}">
        <span class="pill">Idle</span>
      </div>
    `;
    agentsElement.appendChild(card);
  }
}

async function openRun(runId) {
  showView("chamber");
  const response = await fetch(`/api/runs/${runId}`);
  if (!response.ok) {
    addEventCard("Run unavailable", "The deliberation record could not be loaded.");
    return;
  }

  const run = await response.json();
  resetRunState();
  state.runId = run.runId;
  const events = run.events ?? [];
  for (const event of events) handleEvent(event, { replay: true });
  state.events = events;
  state.socket?.send(JSON.stringify({ type: "subscribe", runId: run.runId }));
}

replayButton?.addEventListener("click", () => {
  void playEvents(state.events);
});

loadEvals?.addEventListener("click", () => {
  void loadLatestEval();
});

function handleEvent(event, options = {}) {
  if (event.eventId && state.seenEvents.has(event.eventId)) return;
  if (event.eventId) state.seenEvents.add(event.eventId);
  if (!options.replay) state.events.push(event);

  switch (event.type) {
    case "route.selected":
      addEventCard("Route selected", `${event.payload.providers.map((provider) => `${provider.agentId}:${provider.mode}`).join(" | ")}`);
      break;
    case "proposal.started":
      applySeatEvent(event.agentId, event);
      setExchange(event.agentId, null);
      addEventCard(`${event.agentId} started`, `Preparing a proposal with ${event.payload.modelName}.`);
      break;
    case "proposal.delta":
      appendAgentCopy(event.agentId, event.payload.delta);
      break;
    case "proposal.completed":
      applySeatEvent(event.agentId, event);
      addEventCard(`${event.agentId} proposed`, event.payload.proposal.summary);
      break;
    case "proposal.failed":
      applySeatEvent(event.agentId, event);
      addEventCard(`${event.agentId} failed`, event.payload?.message || FAILED_COPY);
      break;
    case "critique.started":
      setExchange(event.agentId, event.payload.targetAgentId);
      addEventCard(`${event.agentId} critiques`, `Pressure-testing ${event.payload.targetAgentId}.`);
      break;
    case "critique.completed":
      clearExchange();
      addEventCard(`${event.agentId} critique`, event.payload.critique.concerns[0]);
      break;
    case "critique.failed":
      clearExchange();
      applySeatEvent(event.agentId, event);
      addEventCard(`${event.agentId} critique failed`, event.payload?.message || "Critique failed.");
      break;
    case "critique.round":
      addEventCard("Critique round", event.payload.reason || "The critique round was recorded.");
      break;
    case "synthesis.started":
      verdictTitle.textContent = "Synthesizing verdict";
      verdictBody.innerHTML = "<p>The chamber is compressing disagreements into a final answer.</p>";
      break;
    case "synthesis.fallback":
      verdictTitle.textContent = "Heuristic fallback";
      addEventCard("Heuristic fallback", fallbackCopy(event.payload));
      break;
    case "synthesis.completed":
      renderVerdict(event.payload.synthesis);
      speakAnswer(event.payload.synthesis.finalAnswer);
      addEventCard("Verdict completed", event.payload.synthesis.finalAnswer);
      break;
    case "run.completed":
      submitButton.disabled = false;
      submitButton.textContent = "Start Council Run";
      addEventCard("Run completed", confidenceEventCopy(event.payload));
      break;
    case "run.failed":
      submitButton.disabled = false;
      submitButton.textContent = "Start Council Run";
      verdictTitle.textContent = "Run failed";
      verdictBody.innerHTML = `<p>${event.payload.message}</p>`;
      addEventCard("Run failed", event.payload.message);
      break;
    default:
      break;
  }
}

function renderVerdict(synthesis) {
  const deliberation = synthesis.deliberation;
  const decisionRationale = synthesis.decisionRationale;
  const viewpointsCopy = deliberation
    ? deliberation.viewpoints
      .map((viewpoint) => `${viewpoint.agentId.toUpperCase()}: ${viewpoint.primaryClaim}`)
      .join(" ")
    : "";
  const voteCopy = deliberation
    ? deliberation.voteRequired
      ? `Vote (${deliberation.votes.length} seats): ${deliberation.votes.map((vote) => `${vote.agentId}:${vote.ballot}`).join(" | ")}. Winner: ${deliberation.winningDisposition}.`
      : `Agreement reached without escalation vote. Winner: ${deliberation.winningDisposition}.`
    : "";

  verdictTitle.textContent = confidenceTitle(synthesis);
  const warning = synthesis.provenance?.source === "heuristic" ? synthesis.provenance.warning : "";
  const answer = warning && synthesis.finalAnswer.startsWith(warning)
    ? synthesis.finalAnswer.slice(warning.length).trim()
    : synthesis.finalAnswer;
  verdictBody.innerHTML = `
    <p>${answer.replace(/\n/g, "<br>")}</p>
    ${deliberation ? `<p><strong>Viewpoints</strong></p><p>${viewpointsCopy}</p>` : ""}
    ${deliberation ? `<p><strong>Decision rule</strong></p><p>${voteCopy}</p><p>${deliberation.consensusSummary}</p>` : ""}
    ${decisionRationale ? `<p><strong>Why this decision</strong></p><p>${decisionRationale.summary}</p><p>${decisionRationale.keyFactors.join(" ")}</p>` : ""}
  `;
  if (warning) {
    const banner = document.createElement("p");
    banner.className = "verdict-warning";
    banner.textContent = warning;
    verdictBody.prepend(banner);
  }
  renderNextActions(synthesis.nextActions);
  verdictMeta.innerHTML = "";
  synthesis.supportingClaims.forEach((claim) => {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = `${claim.statement} · ${Math.round(claim.confidence * 100)}%`;
    verdictMeta.appendChild(pill);
  });
  renderResolutionTrace(synthesis.resolutionTrace, synthesis.overlaps);
}

function applySeatEvent(agentId, event) {
  if (!agentId) return;
  const current = state.agents.get(agentId) ?? initialSeatCard();
  const next = reduceSeatCard(current, event);
  state.agents.set(agentId, next);
  const card = document.querySelector(`#agent-${agentId}`);
  if (card) {
    card.classList.toggle("active", next.active);
    card.classList.toggle("failed", next.failed);
  }
  setAgentCopy(agentId, next.copy);
  setAgentMeta(agentId, next.meta);
}

function setAgentCopy(agentId, text) {
  const element = document.querySelector(`#agent-copy-${agentId}`);
  if (element) {
    element.textContent = text;
  }
}

function appendAgentCopy(agentId, text) {
  const element = document.querySelector(`#agent-copy-${agentId}`);
  if (element) {
    if (element.textContent === WAITING_COPY || element.textContent === "Preparing a proposal...") {
      element.textContent = "";
    }
    element.textContent += text;
    const current = state.agents.get(agentId);
    if (current) current.copy = element.textContent;
  }
}

function setAgentMeta(agentId, items) {
  const meta = document.querySelector(`#agent-meta-${agentId}`);
  if (!meta) {
    return;
  }

  meta.innerHTML = "";
  items.forEach((item) => {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = item;
    meta.appendChild(pill);
  });
}

function addEventCard(title, text) {
  const card = document.createElement("article");
  card.className = "event";
  card.innerHTML = `<strong>${title}</strong><p>${text}</p>`;
  eventsElement.prepend(card);
}

function resetRunState() {
  state.replaying = false;
  state.events = [];
  state.seenEvents.clear();
  clearExchange();
  eventsElement.innerHTML = "";
  verdictTitle.textContent = "Awaiting a run";
  verdictBody.innerHTML = "<p>The final synthesis will appear here once the chamber resolves its first pass.</p>";
  verdictMeta.innerHTML = "";
  for (const agentId of state.agents.keys()) {
    const next = initialSeatCard();
    state.agents.set(agentId, next);
    const card = document.querySelector(`#agent-${agentId}`);
    if (card) {
      card.classList.remove("active");
      card.classList.remove("failed");
    }
    setAgentCopy(agentId, next.copy);
    setAgentMeta(agentId, next.meta);
  }
}

function confidenceEventCopy(payload = {}) {
  if (payload.consensus && payload.evidence && payload.claimScore) {
    return `Confidence: consensus ${payload.consensus}; evidence ${payload.evidence}; claim score ${payload.claimScore}.`;
  }
  return `Confidence band: ${payload.confidenceBand}.`;
}

function overlapText(note) {
  const shared = Array.isArray(note.shared) ? note.shared.join(", ") : "";
  if (note.relation === "entailment") {
    return `entailment: ${note.leftRef} is covered by ${note.rightRef} (${shared})`;
  }
  if (note.relation === "contradiction") {
    return `contradiction: ${note.leftRef} (${note.leftDisposition}) and ${note.rightRef} (${note.rightDisposition}) on ${shared}`;
  }
  return `${note.relation}: ${note.leftRef} (${note.leftDisposition}) and ${note.rightRef} (${note.rightDisposition}) share ${shared}`;
}

function confidenceTitle(synthesis) {
  const detail = synthesis.confidenceDetail;
  if (!detail) return `Confidence: ${synthesis.confidenceBand.toUpperCase()}`;
  return `Claim score: ${detail.claimScore.toUpperCase()} · Consensus: ${detail.consensus.toUpperCase()} · Evidence: ${detail.evidence.toUpperCase()}`;
}

function fallbackCopy(payload = {}) {
  const issues = Array.isArray(payload.issues)
    ? payload.issues.slice(0, 4).map((issue) => `${issue.path}: expected ${issue.expected || "value"}, received ${issue.received || "n/a"}`)
    : [];
  return [payload.message, ...issues].filter(Boolean).join(" ");
}

function renderNextActions(actions) {
  const heading = document.createElement("p");
  const strong = document.createElement("strong");
  strong.textContent = "Next actions";
  heading.appendChild(strong);
  const list = document.createElement("ul");
  list.className = "resolution-trace";
  for (const action of actions ?? []) {
    const line = document.createElement("li");
    line.textContent = action;
    list.appendChild(line);
  }
  verdictBody.append(heading, list);
}

function renderResolutionTrace(trace, overlaps) {
  document.querySelector("#resolution-trace")?.remove();
  if (!Array.isArray(trace) || trace.length === 0) return;
  const block = document.createElement("div");
  block.id = "resolution-trace";
  block.className = "resolution-trace";
  const heading = document.createElement("p");
  const strong = document.createElement("strong");
  strong.textContent = "Resolution trace";
  heading.appendChild(strong);
  const list = document.createElement("ul");
  for (const item of trace) {
    const line = document.createElement("li");
    line.textContent = `${item.disposition} (${item.evidenceStatus}) ${item.claimRef}: ${item.statement}`;
    if (item.rationale) {
      const why = document.createElement("div");
      why.textContent = item.rationale;
      line.appendChild(why);
    }
    list.appendChild(line);
  }
  block.append(heading, list);
  verdictBody.appendChild(block);
  renderOverlaps(overlaps);
}

function renderOverlaps(overlaps) {
  if (!Array.isArray(overlaps) || overlaps.length === 0) return;
  const block = document.createElement("div");
  block.className = "resolution-trace";
  const heading = document.createElement("p");
  const strong = document.createElement("strong");
  strong.textContent = "Claim overlap";
  heading.appendChild(strong);
  const list = document.createElement("ul");
  for (const note of overlaps) {
    const line = document.createElement("li");
    line.textContent = overlapText(note);
    list.appendChild(line);
  }
  block.append(heading, list);
  verdictBody.appendChild(block);
}

function setExchange(speakerId, targetId) {
  clearExchange();
  document.querySelector(`#agent-${speakerId}`)?.classList.add("speaking");
  if (targetId) document.querySelector(`#agent-${targetId}`)?.classList.add("interrupted");
}

function clearExchange() {
  document.querySelectorAll(".agent-card").forEach((card) => {
    card.classList.remove("speaking", "interrupted");
  });
}

function speakAnswer(text) {
  if (!speakVerdict?.checked || !text || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(String(text).slice(0, 500)));
}

async function playEvents(events) {
  const sequence = (events ?? []).filter(Boolean);
  if (sequence.length === 0) return;
  resetRunState();
  state.replaying = true;
  state.runId = sequence[0].runId ?? state.runId;
  for (const event of sequence) {
    if (!state.replaying) return;
    handleEvent(event, { replay: true });
    await delay(120);
  }
  state.events = sequence;
  state.replaying = false;
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function loadLatestEval() {
  if (!evalCases) return;
  evalCases.replaceChildren();
  const listed = await fetch("/api/evals");
  if (!listed.ok) {
    evalCases.textContent = "Stored evaluations could not be loaded.";
    return;
  }
  const catalog = await listed.json();
  const newest = catalog.evals?.[0];
  if (!newest) {
    evalCases.textContent = "No stored evaluations yet.";
    return;
  }
  const response = await fetch(`/api/evals/${newest.evalId}`);
  if (!response.ok) {
    evalCases.textContent = "That evaluation could not be loaded.";
    return;
  }
  const suite = await response.json();
  const heading = document.createElement("p");
  heading.className = "status-line";
  heading.textContent = `${suite.evalId} · council ${suite.summary.councilWins} / baseline ${suite.summary.baselineWins}`;
  evalCases.appendChild(heading);
  for (const result of suite.results ?? []) {
    evalCases.appendChild(renderEvalCase(suite.evalId, result));
  }
}

function renderEvalCase(evalId, result) {
  const block = document.createElement("article");
  block.className = "eval-case";
  const title = document.createElement("strong");
  title.textContent = result.case?.title ?? result.case?.id ?? "Case";
  const replay = document.createElement("button");
  replay.type = "button";
  replay.className = "ghost-button";
  replay.textContent = "Replay council run";
  replay.addEventListener("click", () => {
    void replayStoredRun(result.councilRunId);
  });
  block.append(title, replay);
  const review = result.humanReview;
  if (review?.texts?.length === 2) {
    const form = document.createElement("form");
    const fields = review.texts.map((text, index) => {
      const label = document.createElement("label");
      label.textContent = `Answer ${index === 0 ? "A" : "B"}`;
      const paragraph = document.createElement("p");
      paragraph.textContent = text;
      const score = document.createElement("input");
      score.type = "number";
      score.min = "0";
      score.max = "5";
      score.step = "1";
      score.name = `score-${index}`;
      if (review.scores?.[index] != null) score.value = String(review.scores[index]);
      label.append(paragraph, score);
      return label;
    });
    const note = document.createElement("input");
    note.name = "note";
    note.maxLength = 500;
    note.placeholder = "Review note";
    note.value = review.note ?? "";
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "ghost-button";
    save.textContent = "Save blind scores";
    form.append(...fields, note, save);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(form);
      void saveBlindScores(evalId, result.case.id, data);
    });
    block.appendChild(form);
  }
  return block;
}

async function replayStoredRun(runId) {
  const response = await fetch(`/api/runs/${runId}`);
  if (!response.ok) {
    addEventCard("Run unavailable", "The stored run could not be replayed.");
    return;
  }
  const run = await response.json();
  showView("chamber");
  await playEvents(run.events ?? []);
  state.socket?.send(JSON.stringify({ type: "subscribe", runId: run.runId }));
}

async function saveBlindScores(evalId, caseId, data) {
  const scores = [data.get("score-0"), data.get("score-1")].map((value) => {
    const text = String(value ?? "").trim();
    return text === "" ? null : Number(text);
  });
  const response = await fetch(`/api/evals/${evalId}/reviews`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ caseId, scores, note: String(data.get("note") ?? "") })
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    addEventCard("Review rejected", body.message ?? "The blind scores were not saved.");
    return;
  }
  addEventCard("Review saved", "Blind scores were stored by position.");
}