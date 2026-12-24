import { mountConversation } from "./conversation.js";
import { providerSaveRequest } from "./providerSettings.js";
import { FAILED_COPY, initialSeatCard, reduceSeatCard, WAITING_COPY } from "./seatState.js";

const state = {
  runId: null,
  socket: null,
  agents: new Map(),
  config: null,
  providers: [],
  seats: [],
  seenEvents: new Set(),
  events: [],
  replaying: false,
  workspaceRefreshTimer: null
};

const chamberView = document.querySelector("#chamber-view");
const conversationView = document.querySelector("#conversation-view");
const workspaceView = document.querySelector("#workspace-view");
const settingsView = document.querySelector("#settings-view");
const showChamber = document.querySelector("#show-chamber");
const showConversation = document.querySelector("#show-conversation");
const showWorkspace = document.querySelector("#show-workspace");
const showSettings = document.querySelector("#show-settings");
const providerSettingsButton = document.querySelector("#show-provider-settings");
const seatSettingsButton = document.querySelector("#show-seat-settings");
const providerSettings = document.querySelector("#provider-settings");
const seatSettings = document.querySelector("#seat-settings");
const providerCards = document.querySelector("#provider-cards");
const seatCards = document.querySelector("#seat-cards");
const saveSeatSettings = document.querySelector("#save-seat-settings");
const seatSettingsStatus = document.querySelector("#seat-settings-status");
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
const cancelButton = document.querySelector("#cancel-button");
const lensCode = document.querySelector("#lens-code");
const researchOn = document.querySelector("#research-on");
const secondCritique = document.querySelector("#second-critique");
const replayButton = document.querySelector("#replay-run");
const speakVerdict = document.querySelector("#speak-verdict");
const loadEvals = document.querySelector("#load-evals");
const evalCases = document.querySelector("#eval-cases");
const contextField = document.querySelector("#context");
const contextPlaceholder = contextField.getAttribute("placeholder");
const workspaceSeat = document.querySelector("#workspace-seat");
const workspaceStatus = document.querySelector("#workspace-status");

initialize().catch((error) => {
  console.error(error);
  addEventCard("System", "Failed to initialize the interface.");
});

async function initialize() {
  const configResponse = await fetch("/api/config");
  state.config = await configResponse.json();
  const encryptionNote = document.querySelector("#credential-setup-note");
  if (!state.config.credentialEncryptionConfigured && encryptionNote) {
    encryptionNote.textContent = "Before saving API keys, set COE_CREDENTIAL_ENCRYPTION_KEY to at least 32 bytes of random material and restart the server.";
    encryptionNote.classList.remove("hidden");
  }
  modeSelect.value = "";
  conversationUi.setProviderMode(state.config.providerMode);
  syncModeUI();
  renderAgentCards(visibleAgents());
  await loadSettings();
  connectSocket();
  showView(window.location.hash === "#conversation" ? "conversation" : "chamber");
}

showChamber?.addEventListener("click", () => showView("chamber"));
showConversation?.addEventListener("click", () => showView("conversation"));
showWorkspace?.addEventListener("click", () => {
  showView("workspace");
  void refreshWorkspace();
});
workspaceSeat?.addEventListener("change", () => void refreshWorkspace());
document.querySelector("#refresh-workspace")?.addEventListener("click", () => void refreshWorkspace());
showSettings?.addEventListener("click", () => {
  showView("settings");
  void loadSettings();
});
providerSettingsButton?.addEventListener("click", () => showSettingsPage("providers"));
seatSettingsButton?.addEventListener("click", () => showSettingsPage("seats"));

function showView(name) {
  const conversation = name === "conversation";
  const settings = name === "settings";
  const workspace = name === "workspace";
  chamberView?.classList.toggle("hidden", conversation || workspace);
  if (chamberView) chamberView.hidden = conversation || settings || workspace;
  workspaceView?.classList.toggle("hidden", !workspace);
  if (workspaceView) workspaceView.hidden = !workspace;
  conversationView?.classList.toggle("hidden", !conversation);
  if (conversationView) conversationView.hidden = !conversation || settings;
  settingsView?.classList.toggle("hidden", !settings);
  if (settingsView) settingsView.hidden = !settings;
  showChamber?.classList.toggle("active", !conversation && !settings && !workspace);
  showWorkspace?.classList.toggle("active", workspace);
  showConversation?.classList.toggle("active", conversation);
  showSettings?.classList.toggle("active", settings);
}

function showSettingsPage(page) {
  const seats = page === "seats";
  providerSettings?.classList.toggle("hidden", seats);
  seatSettings?.classList.toggle("hidden", !seats);
  providerSettingsButton?.classList.toggle("active", !seats);
  seatSettingsButton?.classList.toggle("active", seats);
}

async function refreshWorkspace() {
  if (!state.runId) {
    workspaceStatus.textContent = "No run selected. Start a run with Blackboard mirroring enabled, or open a run from the Chamber.";
    return;
  }
  workspaceStatus.textContent = "Reading durable workspace projection...";
  const seatId = workspaceSeat?.value ?? "gpt";
  try {
    const [sharedResponse, seatResponse] = await Promise.all([
      fetch(`/api/runs/${state.runId}/workspace`),
      fetch(`/api/runs/${state.runId}/workspace/${seatId}`)
    ]);
    const sharedBody = await sharedResponse.json().catch(() => ({}));
    const seatBody = await seatResponse.json().catch(() => ({}));
    if (!sharedResponse.ok || !seatResponse.ok) {
      throw new Error(sharedBody.message ?? seatBody.message ?? "This run has no Blackboard workspace. Enable workspace mirroring on the next run.");
    }
    renderWorkspace(sharedBody.workspace, seatBody);
    workspaceStatus.textContent = "Synced from the RunStore event ledger.";
  } catch (error) {
    workspaceStatus.textContent = error instanceof Error ? error.message : "Workspace could not be loaded.";
    clearWorkspace();
  }
}

function clearWorkspace() {
  for (const id of ["workspace-metrics", "workspace-contributions", "workspace-evidence", "workspace-challenges", "workspace-dissent", "workspace-private", "workspace-history"]) {
    document.getElementById(id)?.replaceChildren();
  }
}

function renderWorkspace(board, seatView) {
  const seatId = seatView.seatId ?? workspaceSeat.value;
  document.querySelector("#workspace-title").textContent = board.scopeId ? `Scope ${board.scopeId}` : `Run ${board.runId.slice(0, 8)}`;
  document.querySelector("#workspace-cursor").textContent = `Run ${board.runId.slice(0, 8)} · event ${board.cursor.seq} · ${board.source}`;
  document.querySelector("#private-title").textContent = `${seatDisplayName(seatId)} private notes`;
  const metrics = [
    ["Contributions", board.contributions.length],
    ["Findings", board.findings.length],
    ["Evidence", board.evidence.length],
    ["Challenges", board.challenges.length],
    ["Dissent", board.dissent.length],
    ["Work queued", board.queuedWorkItems.length]
  ];
  const metricsRoot = document.querySelector("#workspace-metrics");
  metricsRoot.replaceChildren(...metrics.map(([label, value]) => {
    const card = document.createElement("article");
    card.className = "metric-card";
    const number = document.createElement("strong");
    number.textContent = String(value);
    const caption = document.createElement("span");
    caption.textContent = label;
    card.append(number, caption);
    return card;
  }));
  setWorkspaceCount("contribution-count", board.contributions.length);
  setWorkspaceCount("evidence-count", board.evidence.length);
  setWorkspaceCount("challenge-count", board.challenges.length + board.negotiationThreads.length);
  setWorkspaceCount("dissent-count", board.dissent.length);
  setWorkspaceCount("history-count", board.history.length);
  renderWorkspaceItems("workspace-contributions", board.contributions, (item) => ({
    title: `${seatDisplayName(item.seatId)} · ${item.stage}`,
    body: item.position,
    detail: item.rationale
  }));
  renderWorkspaceItems("workspace-evidence", board.evidence, (item) => ({
    title: item.title,
    body: item.excerpt,
    detail: item.sourceKind,
    url: item.url
  }));
  renderWorkspaceItems("workspace-challenges", [
    ...board.challenges.map((item) => ({ title: `${seatDisplayName(item.challengerSeatId)} · ${item.severity}`, body: item.objection, detail: item.disposition })),
    ...board.negotiationThreads.map((item) => ({ title: `Negotiation · v${item.version}`, body: item.subject, detail: item.status }))
  ], (item) => item);
  renderWorkspaceItems("workspace-dissent", board.dissent, (item) => ({
    title: item.seatId ? seatDisplayName(item.seatId) : "Unattributed dissent",
    body: item.statement,
    detail: item.subjectId
  }));
  renderWorkspaceItems("workspace-private", seatView.privateNotes ?? [], (item) => ({
    title: item.kind ?? "Private working note",
    body: item.body ?? "No note body recorded.",
    detail: item.createdAt ?? "Visible only to selected seat"
  }));
  renderWorkspaceItems("workspace-history", board.history.slice().reverse(), (item) => ({
    title: `#${item.seq} · ${item.type}`,
    body: item.private ? "Private event — contents withheld from shared activity view." : (item.agentId ? `Seat: ${item.agentId}` : "Council event"),
    detail: item.private ? "PRIVATE" : "PUBLISHED / SHARED",
    private: item.private
  }));
}

function setWorkspaceCount(id, value) {
  const node = document.getElementById(id);
  if (node) node.textContent = String(value);
}

function renderWorkspaceItems(rootId, items, mapItem) {
  const root = document.getElementById(rootId);
  if (!root) return;
  root.replaceChildren();
  if (!items?.length) {
    const empty = document.createElement("p");
    empty.className = "workspace-empty";
    empty.textContent = "Nothing published here yet.";
    root.append(empty);
    return;
  }
  for (const raw of items) {
    const item = mapItem(raw);
    const card = document.createElement("article");
    card.className = `workspace-item${item.private ? " private-item" : ""}`;
    const heading = document.createElement("strong");
    heading.textContent = item.title ?? "Workspace entry";
    const body = document.createElement("p");
    body.textContent = item.body ?? "";
    card.append(heading, body);
    if (item.detail) {
      const detail = document.createElement("small");
      detail.textContent = item.detail;
      card.append(detail);
    }
    if (item.url && /^https?:\/\//i.test(item.url)) {
      const link = document.createElement("a");
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Open source";
      card.append(link);
    }
    root.append(card);
  }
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
  return state.config.agents.filter((agent) => agent.id !== "voxis");
}

function setCouncilBusy(busy) {
  submitButton.disabled = busy;
  submitButton.textContent = busy ? "Council Running..." : "Start Council Run";
  cancelButton.classList.toggle("hidden", !busy);
  cancelButton.disabled = !busy;
}

function syncModeUI() {
  ollamaNote.classList.toggle("hidden", modeSelect.value !== "ollama");
  runtimeMode.textContent = modeSelect.value
    ? `${modeSelect.value.toUpperCase()} mode`
    : "Saved seat assignments";
}

runForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = new FormData(runForm);
  const question = String(formData.get("question") ?? "").trim();
  const context = String(formData.get("context") ?? "").trim();
  const mode = String(formData.get("mode") ?? "");
  const lens = lensCode.checked ? "code" : "general";
  const research = Boolean(researchOn?.checked);
  const critiqueRounds = secondCritique?.checked ? 2 : 1;
  const workspace = Boolean(document.querySelector("#workspace-on")?.checked);
  const advisoryText = String(document.querySelector("#advisory-text")?.value ?? "").trim();
  const advisory = advisoryText ? {
    items: [{
      id: `operator-${Date.now()}`,
      sourceKind: "human",
      sourceRef: "council-run-form",
      author: "operator",
      content: advisoryText,
      trust: "user_supplied",
      receivedAt: new Date().toISOString(),
      voting: false,
      authority: "advisory_only"
    }],
    voting: false,
    authority: "advisory_only"
  } : undefined;

  if (question.length < 10) {
    addEventCard("Validation", "Use a question with at least 10 characters so the council has something real to work with.");
    return;
  }

  resetRunState();
  submitButton.disabled = true;
  submitButton.textContent = "Council Running...";
  cancelButton.classList.add("hidden");
  cancelButton.disabled = true;

  const response = await fetch("/api/runs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-COE-CSRF": "1"
    },
    body: JSON.stringify({ question, context, ...(mode ? { mode } : {}), lens, research, critiqueRounds, ...(workspace ? { workspace: true } : {}), ...(advisory ? { advisory } : {}) })
  });

  const body = await response.json();

  if (!response.ok) {
    addEventCard("Run rejected", body.message ?? "The council could not start.");
    setCouncilBusy(false);
    return;
  }

  state.runId = body.runId;
  setCouncilBusy(true);
  state.socket?.send(JSON.stringify({ type: "subscribe", runId: state.runId }));
  verdictTitle.textContent = "Deliberation in progress";
  verdictBody.innerHTML = "<p>The chamber is assembling proposals and preparing a single critique pass.</p>";
  verdictMeta.innerHTML = "";
});

cancelButton.addEventListener("click", async () => {
  if (!state.runId) return;
  cancelButton.disabled = true;
  try {
    await fetch(`/api/runs/${state.runId}/cancel`, {
      method: "POST",
      headers: {
        "X-COE-CSRF": "1"
      }
    });
  } catch {
    cancelButton.disabled = false;
  }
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
  void refreshWorkspace();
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
  if (event.type.startsWith("collaboration.") && !workspaceView.hidden) {
    clearTimeout(state.workspaceRefreshTimer);
    state.workspaceRefreshTimer = setTimeout(() => void refreshWorkspace(), 180);
  }

  switch (event.type) {
    case "route.selected":
      addEventCard("Route selected", `${event.payload.providers.map((provider) => `${seatDisplayName(provider.agentId)}:${provider.mode}`).join(" | ")}`);
      break;
    case "proposal.started":
      applySeatEvent(event.agentId, event);
      setExchange(event.agentId, null);
      addEventCard(`${seatDisplayName(event.agentId)} started`, `Preparing a proposal with ${event.payload.modelName}.`);
      break;
    case "proposal.delta":
      appendAgentCopy(event.agentId, event.payload.delta);
      break;
    case "proposal.completed":
      applySeatEvent(event.agentId, event);
      addEventCard(`${seatDisplayName(event.agentId)} proposed`, event.payload.proposal.summary);
      break;
    case "proposal.failed":
      applySeatEvent(event.agentId, event);
      addEventCard(`${seatDisplayName(event.agentId)} failed`, event.payload?.message || FAILED_COPY);
      break;
    case "critique.started":
      setExchange(event.agentId, event.payload.targetAgentId);
      addEventCard(`${seatDisplayName(event.agentId)} critiques`, `Pressure-testing ${seatDisplayName(event.payload.targetAgentId)}.`);
      break;
    case "critique.completed":
      clearExchange();
      addEventCard(`${seatDisplayName(event.agentId)} critique`, event.payload.critique.concerns[0]);
      break;
    case "critique.failed":
      clearExchange();
      applySeatEvent(event.agentId, event);
      addEventCard(`${seatDisplayName(event.agentId)} critique failed`, event.payload?.message || "Critique failed.");
      break;
    case "critique.round":
      addEventCard("Critique round", event.payload.reason || "The critique round was recorded.");
      break;
    case "synthesis.started":
      verdictTitle.textContent = "Synthesizing verdict";
      verdictBody.innerHTML = "<p>The chamber is compressing disagreements into a final answer.</p>";
      break;
    case "synthesis.completed":
      renderVerdict(event.payload.synthesis);
      speakAnswer(event.payload.synthesis.finalAnswer);
      addEventCard("Verdict completed", event.payload.synthesis.finalAnswer);
      break;
    case "run.completed":
      setCouncilBusy(false);
      addEventCard("Run completed", `Confidence band: ${event.payload.confidenceBand}.`);
      if (document.querySelector("#workspace-on")?.checked) void refreshWorkspace();
      break;
    case "run.failed":
      setCouncilBusy(false);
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
      .map((viewpoint) => `${seatDisplayName(viewpoint.agentId)}: ${viewpoint.primaryClaim}`)
      .join(" ")
    : "";
  const voteCopy = deliberation
    ? deliberation.voteRequired
      ? `Vote (${deliberation.votes.length} seats): ${deliberation.votes.map((vote) => `${vote.agentId}:${vote.ballot}`).join(" | ")}. Winner: ${deliberation.winningDisposition}.`
      : `Agreement reached without escalation vote. Winner: ${deliberation.winningDisposition}.`
    : "";

  verdictTitle.textContent = `Confidence: ${synthesis.confidenceBand.toUpperCase()}`;
  verdictBody.innerHTML = `
    <p>${synthesis.finalAnswer.replace(/\n/g, "<br>")}</p>
    ${deliberation ? `<p><strong>Viewpoints</strong></p><p>${viewpointsCopy}</p>` : ""}
    ${deliberation ? `<p><strong>Decision rule</strong></p><p>${voteCopy}</p><p>${deliberation.consensusSummary}</p>` : ""}
    ${decisionRationale ? `<p><strong>Why this decision</strong></p><p>${decisionRationale.summary}</p><p>${decisionRationale.keyFactors.join(" ")}</p>` : ""}
    <p><strong>Next actions</strong></p>
    <p>${synthesis.nextActions.join(" ")}</p>
  `;
  verdictMeta.innerHTML = "";
  if (synthesis.supportingClaims?.length) {
    const note = document.createElement("p");
    note.className = "status-line";
    note.textContent = "Claims retained for discussion. Proposal scores are model-reported estimates, not verified probabilities or evidence ratings.";
    verdictMeta.appendChild(note);
  }
  synthesis.supportingClaims.forEach((claim) => {
    const pill = document.createElement("span");
    pill.className = "pill";
    const trace = synthesis.resolutionTrace?.find((item) => item.statement === claim.statement);
    const disposition = trace ? `${trace.disposition} / ${trace.evidenceStatus}` : "status unavailable";
    pill.textContent = `${claim.statement} · proposal score ${Math.round(claim.confidence * 100)}/100 · ${disposition}`;
    verdictMeta.appendChild(pill);
  });
  renderResolutionTrace(synthesis.resolutionTrace);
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

function renderResolutionTrace(trace) {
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
    line.textContent = `${item.disposition} (${item.evidenceStatus}): ${item.statement}`;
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
    headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
    body: JSON.stringify({ caseId, scores, note: String(data.get("note") ?? "") })
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    addEventCard("Review rejected", body.message ?? "The blind scores were not saved.");
    return;
  }
  addEventCard("Review saved", "Blind scores were stored by position.");
}

async function loadSettings() {
  const [providerResponse, seatsResponse] = await Promise.all([
    fetch("/api/providers"),
    fetch("/api/seats")
  ]);
  if (!providerResponse.ok || !seatsResponse.ok) {
    if (providerCards) providerCards.textContent = "Settings could not be loaded.";
    return;
  }
  const providerBody = await providerResponse.json();
  const seatBody = await seatsResponse.json();
  state.providers = providerBody.providers ?? [];
  state.seats = seatBody.seats ?? [];
  renderProviderCards();
  renderSeatCards();
}

function renderProviderCards() {
  providerCards?.replaceChildren();
  const names = { openai: "OpenAI", anthropic: "Anthropic", xai: "xAI", groq: "Groq", nvidia: "NVIDIA", openrouter: "OpenRouter", cohere: "Cohere", cloudflare: "Cloudflare Workers AI", ollama: "Ollama" };
  for (const provider of state.providers) {
    const card = document.createElement("article");
    card.className = "provider-card";
    const title = document.createElement("h3");
    title.textContent = names[provider.providerId] ?? provider.providerId;
    const status = document.createElement("p");
    status.className = "status-line";
    status.textContent = providerStatusText(provider);
    const enabledLabel = document.createElement("label");
    enabledLabel.className = "check-row";
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = provider.enabled;
    enabledLabel.append(enabled, document.createTextNode("Enabled"));
    card.append(title, status, enabledLabel);

    const endpoint = document.createElement("input");
    endpoint.type = "url";
    endpoint.value = provider.endpoint;
    endpoint.setAttribute("aria-label", `${names[provider.providerId]} endpoint`);
    endpoint.placeholder = provider.providerId === "ollama"
      ? "http://localhost:11434"
      : "https://provider.example/v1";
    const endpointLabel = document.createElement("label");
    endpointLabel.textContent = provider.providerId === "ollama" ? "Local endpoint" : "API endpoint";
    endpointLabel.append(endpoint);
    card.append(endpointLabel);
    if (provider.providerId === "cloudflare") {
      const endpointHint = document.createElement("small");
      endpointHint.textContent = "Replace {account_id} with your Cloudflare account ID before testing or assigning this provider.";
      card.append(endpointHint);
    }

    let apiKey;
    if (provider.providerId !== "ollama") {
      apiKey = document.createElement("input");
      apiKey.type = "password";
      apiKey.autocomplete = "new-password";
      apiKey.placeholder = provider.hasCredential ? "Saved key is hidden; leave blank to keep it" : "Enter API key";
      apiKey.setAttribute("aria-label", `${names[provider.providerId]} API key`);
      const keyLabel = document.createElement("label");
      keyLabel.textContent = "API key";
      keyLabel.append(apiKey);
      card.append(keyLabel);
    }

    const modelsTitle = document.createElement("strong");
    modelsTitle.textContent = "Available models";
    const models = document.createElement("p");
    models.className = "model-list";
    models.textContent = provider.models?.length
      ? provider.models.join(", ")
      : "No model catalog yet. Test the connection to discover models.";
    const controls = document.createElement("div");
    controls.className = "provider-controls";
    const testButton = document.createElement("button");
    testButton.type = "button";
    testButton.className = "ghost-button";
    testButton.textContent = "Test connection";
    const saveButton = document.createElement("button");
    saveButton.type = "button";
    saveButton.textContent = "Save";
    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "ghost-button";
    removeButton.textContent = "Remove saved key";
    const result = document.createElement("p");
    result.className = "status-line";
    result.setAttribute("role", "status");
    controls.append(testButton, saveButton);
    if (provider.credentialSource === "saved") controls.append(removeButton);
    card.append(modelsTitle, models, controls, result);
    providerCards?.append(card);

    const providerEndpoint = () => endpoint?.value.trim() || provider.endpoint;
    testButton.addEventListener("click", async () => {
      if ((endpoint && providerEndpoint() !== provider.endpoint) || apiKey?.value.trim()) {
        result.textContent = "Save endpoint and API key changes before testing.";
        return;
      }
      testButton.disabled = true;
      result.textContent = "Testing connection...";
      try {
        const response = await fetch(`/api/providers/${provider.providerId}/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
          body: JSON.stringify({})
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.message ?? "Connection test failed.");
        provider.models = body.models;
        provider.connectionStatus = "connected";
        models.textContent = body.models.join(", ");
        status.textContent = providerStatusText(provider);
        result.textContent = `Connected. Discovered ${body.models.length} model${body.models.length === 1 ? "" : "s"}.`;
      } catch (error) {
        provider.connectionStatus = "failed";
        status.textContent = providerStatusText(provider);
        result.textContent = error instanceof Error ? error.message : "Connection test failed.";
      } finally {
        testButton.disabled = false;
      }
    });
    removeButton.addEventListener("click", async () => {
      if (!window.confirm("Remove the saved API key for this provider?")) return;
      removeButton.disabled = true;
      result.textContent = "Removing saved key...";
      try {
        const response = await fetch(`/api/providers/${provider.providerId}/credential`, {
          method: "DELETE",
          headers: { "X-COE-CSRF": "1" }
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.message ?? "Saved key could not be removed.");
        result.textContent = "Saved key removed.";
        await loadSettings();
      } catch (error) {
        result.textContent = error instanceof Error ? error.message : "Saved key could not be removed.";
      } finally {
        removeButton.disabled = false;
      }
    });
    saveButton.addEventListener("click", async () => {
      const requestBody = providerSaveRequest({
        provider,
        endpoint: providerEndpoint(),
        apiKey: apiKey?.value ?? "",
        enabled: enabled.checked,
        confirmEndpointReuse: () => window.confirm(
          "Change this endpoint and reuse the configured API key? The existing model list will be reset."
        )
      });
      if (!requestBody) {
        result.textContent = "Endpoint change canceled.";
        return;
      }
      saveButton.disabled = true;
      result.textContent = "Saving...";
      try {
        const response = await fetch(`/api/providers/${provider.providerId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
          body: JSON.stringify(requestBody)
        });
        const responseBody = await response.json();
        if (!response.ok) throw new Error(responseBody.message ?? "Provider settings could not be saved.");
        if (apiKey) apiKey.value = "";
        result.textContent = "Provider settings saved.";
        await loadSettings();
      } catch (error) {
        result.textContent = error instanceof Error ? error.message : "Provider settings could not be saved.";
      } finally {
        saveButton.disabled = false;
      }
    });
  }
}

function renderSeatCards() {
  seatCards?.replaceChildren();
  for (const seat of state.seats) {
    const card = document.createElement("article");
    card.className = "seat-setting-card";
    const heading = document.createElement("h3");
    heading.textContent = agentLabel(seat.seatId);
    const role = document.createElement("p");
    role.className = "status-line";
    role.textContent = seat.role;
    const competency = document.createElement("p");
    competency.className = "capability-note";
    competency.textContent = `Capability focus: ${(seat.competency ?? []).join(", ")}. Choose using the provider's declared model information; performance is not ranked.`;
    const providerLabel = document.createElement("label");
    providerLabel.textContent = "Provider";
    const providerSelect = document.createElement("select");
    providerSelect.dataset.seat = seat.seatId;
    const readyProviders = state.providers.filter((provider) => provider.configured && provider.enabled);
    addOption(providerSelect, "", readyProviders.length ? "Choose a configured provider" : "Configure a provider first");
    for (const provider of readyProviders) {
      addOption(providerSelect, provider.providerId, ({ xai: "xAI", nvidia: "NVIDIA", openrouter: "OpenRouter" }[provider.providerId] ?? provider.providerId[0].toUpperCase() + provider.providerId.slice(1)));
    }
    const modelLabel = document.createElement("label");
    modelLabel.textContent = "Model";
    const modelSelect = document.createElement("select");
    modelSelect.dataset.seatModel = seat.seatId;
    const recommendation = document.createElement("p");
    recommendation.className = "recommendation-note";
    providerLabel.append(providerSelect);
    modelLabel.append(modelSelect);
    card.append(heading, role, providerLabel, modelLabel, competency, recommendation);

    const binding = seat.modelBinding;
    if (binding && readyProviders.some((provider) => provider.providerId === binding.providerId)) {
      providerSelect.value = binding.providerId;
    }
    const updateModels = () => {
      const selected = state.providers.find((provider) => provider.providerId === providerSelect.value);
      modelSelect.replaceChildren();
      addOption(modelSelect, "", selected?.models?.length ? "Choose a model" : "Test connection to discover models");
      for (const model of selected?.models ?? []) addOption(modelSelect, model, model);
      const current = binding?.providerId === providerSelect.value ? binding.modelId : "";
      if (current && (selected?.models ?? []).includes(current)) modelSelect.value = current;
      const suggested = selected?.models?.[0];
      recommendation.textContent = suggested
        ? `Suggested starting point: ${suggested}. This is a catalog-based suggestion, not a proven performance ranking; override freely.`
        : "Recommendation appears after this provider's model catalog is discovered.";
    };
    providerSelect.addEventListener("change", updateModels);
    updateModels();
    seatCards?.append(card);
  }
}

function addOption(select, value, text) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = text;
  select.append(option);
}

function seatDisplayName(seatId) {
  return ({ gpt: "Architect", claude: "Contrarian", grok: "Catalyst" })[seatId] ?? seatId;
}

function agentLabel(seatId) {
  return seatDisplayName(seatId);
}

function providerStatusText(provider) {
  const configured = provider.configured
    ? provider.providerId === "ollama" ? "Endpoint configured" : `Configured via ${provider.credentialSource}`
    : "Not configured";
  const connection = ({ untested: "Not tested", connected: "Connected", failed: "Connection failed" })[provider.connectionStatus] ?? "Not tested";
  return `${configured} · ${connection}`;
}

saveSeatSettings?.addEventListener("click", async () => {
  const bindings = [...document.querySelectorAll("[data-seat]")].map((providerSelect) => {
    const seatId = providerSelect.dataset.seat;
    const modelSelect = document.querySelector(`[data-seat-model="${seatId}"]`);
    return {
      seatId,
      providerId: providerSelect.value,
      modelId: modelSelect?.value ?? ""
    };
  });
  saveSeatSettings.disabled = true;
  seatSettingsStatus.textContent = "Saving seat assignments...";
  try {
    const response = await fetch("/api/seats", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
      body: JSON.stringify({ bindings })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.message ?? "Seat assignments could not be saved.");
    state.seats = body.seats;
    renderSeatCards();
    seatSettingsStatus.textContent = "Seat assignments saved. New Council runs will use these models.";
  } catch (error) {
    seatSettingsStatus.textContent = error instanceof Error ? error.message : "Seat assignments could not be saved.";
  } finally {
    saveSeatSettings.disabled = false;
  }
});