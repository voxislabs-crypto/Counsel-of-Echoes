import { mountCouncilLoop } from "./councilLoop.js";
import { mountConversation } from "./conversation.js";
import { providerSaveRequest } from "./providerSettings.js";
import { mountProjectGraphs } from "./projectGraphs.js";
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
  workspaceRefreshTimer: null,
  dashboardRefreshTimer: null,
  socketRetryTimer: null,
  socketRetryDelay: 1000,
  question: "",
  reviewSeat: null,
  selectedFindingId: null
};

const dashboardView = document.querySelector("#dashboard-view");
const projectGraphsView = document.querySelector("#project-graphs-view");
const projectGraphsUi = mountProjectGraphs();
const chamberView = document.querySelector("#chamber-view");
const conversationView = document.querySelector("#conversation-view");
const workspaceView = document.querySelector("#workspace-view");
const settingsView = document.querySelector("#settings-view");
const showDashboard = document.querySelector("#show-dashboard");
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
  },
  onDeliberation: (runId, question) => {
    followCouncilRun(runId, question);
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

mountCouncilLoop();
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
  const hashView = {
    "#overview": "dashboard",
    "#projects": "projects",
    "#chamber": "chamber",
    "#blackboard": "workspace",
    "#settings": "settings",
    "#council": "conversation"
  };
  showView(hashView[window.location.hash] ?? "conversation");
  if (hashView[window.location.hash] === "projects") projectGraphsUi.refresh();
  await refreshDashboard();
  state.dashboardRefreshTimer = setInterval(() => {
    if (!dashboardView?.hidden) void refreshDashboard();
  }, 15000);
}

document.querySelectorAll("[data-nav]").forEach((button) => {
  button.addEventListener("click", () => {
    const target = button.dataset.nav;
    showView(target);
    if (target === "dashboard") void refreshDashboard();
    if (target === "projects") projectGraphsUi.refresh();
    if (target === "workspace") void refreshWorkspace();
    if (target === "settings") {
      void loadSettings();
      showSettingsPage("providers");
    }
  });
});
workspaceSeat?.addEventListener("change", () => void refreshWorkspace());
document.querySelectorAll("[data-prompt]").forEach((button) => {
  button.addEventListener("click", () => {
    const field = document.querySelector("#conversation-text");
    if (!field) return;
    field.value = button.dataset.prompt ?? "";
    field.focus();
  });
});
document.querySelector("#toggle-providers")?.addEventListener("click", () => {
  renderProviderPicker();
  document.querySelector("#provider-picker")?.showModal();
});
document.querySelector("#picker-manage")?.addEventListener("click", () => {
  showView("settings");
  void loadSettings();
  showSettingsPage("providers");
});
document.querySelector("#close-provider-drawer")?.addEventListener("click", () => closeProviderDrawer());
document.querySelector("#refresh-dashboard")?.addEventListener("click", () => void refreshDashboard());
document.querySelector("#dashboard-settings")?.addEventListener("click", () => { showView("settings"); void loadSettings(); showSettingsPage("seats"); });
document.querySelector("#dashboard-chamber")?.addEventListener("click", () => showView("chamber"));
document.querySelector("#dashboard-conversation")?.addEventListener("click", () => showView("conversation"));
document.querySelector("#refresh-workspace")?.addEventListener("click", () => void refreshWorkspace());
showSettings?.addEventListener("click", () => {
  showView("settings");
  void loadSettings();
});
document.querySelector("#open-seat-settings")?.addEventListener("click", () => { showView("settings"); void loadSettings(); showSettingsPage("seats"); });
providerSettingsButton?.addEventListener("click", () => showSettingsPage("providers"));
seatSettingsButton?.addEventListener("click", () => showSettingsPage("seats"));

function showView(name) {
  const dashboard = name === "dashboard";
  const projects = name === "projects";
  const conversation = name === "conversation";
  const settings = name === "settings";
  const workspace = name === "workspace";
  dashboardView?.classList.toggle("hidden", !dashboard);
  if (dashboardView) dashboardView.hidden = !dashboard;
  projectGraphsView?.classList.toggle("hidden", !projects);
  if (projectGraphsView) projectGraphsView.hidden = !projects;
  chamberView?.classList.toggle("hidden", !(!dashboard && !projects && !conversation && !settings && !workspace));
  if (chamberView) chamberView.hidden = dashboard || projects || conversation || settings || workspace;
  workspaceView?.classList.toggle("hidden", !workspace);
  if (workspaceView) workspaceView.hidden = !workspace;
  conversationView?.classList.toggle("hidden", !conversation);
  if (conversationView) conversationView.hidden = !conversation;
  settingsView?.classList.toggle("hidden", !settings);
  if (settingsView) settingsView.hidden = !settings;
  showDashboard?.classList.toggle("active", dashboard);
  showChamber?.classList.toggle("active", name === "chamber");
  showWorkspace?.classList.toggle("active", workspace);
  showConversation?.classList.toggle("active", conversation);
  showSettings?.classList.toggle("active", settings);
  document.querySelectorAll("[data-nav]").forEach((tab) => tab.classList.toggle("active", tab.dataset.nav === name));
  const titles = {
    conversation: ["Counsil", "Three-seat deliberative counsil"],
    chamber: ["Deliberation", "A full pass across the three seats"],
    workspace: ["Blackboard", "Shared canvas for the open run"],
    dashboard: ["Activity", "Runs, threads, and findings"],
    projects: ["Projects", "Review and approve Council project proposals"],
    settings: ["Settings", "Providers and seat assignments"]
  };
  const [title, caption] = titles[name] ?? titles.conversation;
  const heading = document.querySelector("#top-heading");
  const sub = document.querySelector("#top-sub");
  if (heading) heading.textContent = title;
  if (sub) sub.textContent = caption;
  const nextHash = { dashboard: "#overview", projects: "#projects", chamber: "#chamber", workspace: "#blackboard", settings: "#settings", conversation: "#council" }[name] ?? "#council";
  if (window.location.hash !== nextHash) history.replaceState(null, "", nextHash);
}

function showSettingsPage(page) {
  const seats = page === "seats";
  if (providerSettings) {
    providerSettings.hidden = seats;
    providerSettings.classList.toggle("hidden", seats);
  }
  if (seatSettings) {
    seatSettings.hidden = !seats;
    seatSettings.classList.toggle("hidden", !seats);
  }
  providerSettingsButton?.classList.toggle("active", !seats);
  seatSettingsButton?.classList.toggle("active", seats);
}

async function refreshDashboard() {
  const updated = document.querySelector("#dashboard-updated");
  if (updated) updated.textContent = "Synchronizing...";
  const [runsResult, conversationsResult, improvementsResult] = await Promise.allSettled([
    fetch("/api/runs").then((response) => { if (!response.ok) throw new Error("Run ledger unavailable."); return response.json(); }),
    fetch("/api/conversations").then((response) => { if (!response.ok) throw new Error("Conversation store unavailable."); return response.json(); }),
    fetch("/api/improvements").then((response) => { if (!response.ok) throw new Error("Improvement registry unavailable."); return response.json(); })
  ]);
  const runs = runsResult.status === "fulfilled" ? (runsResult.value.runs ?? []) : [];
  const conversations = conversationsResult.status === "fulfilled" ? (conversationsResult.value.conversations ?? []) : [];
  const findings = improvementsResult.status === "fulfilled" ? (improvementsResult.value.improvements ?? []) : [];
  const activeRuns = runs.filter((run) => run.status === "pending" || run.status === "running");
  const openFindings = findings.filter((item) => !["resolved", "dismissed"].includes(item.status));
  const metrics = [
    ["Runs", runs.length],
    ["Active runs", activeRuns.length],
    ["Conversations", conversations.length],
    ["Open findings", openFindings.length]
  ];
  const metricsRoot = document.querySelector("#dashboard-metrics");
  metricsRoot?.replaceChildren(...metrics.map(([label, value]) => {
    const card = document.createElement("article");
    card.className = "metric-card";
    const number = document.createElement("strong");
    number.textContent = String(value);
    const caption = document.createElement("span");
    caption.textContent = label;
    card.append(number, caption);
    return card;
  }));
  renderDashboardSeats();
  renderDashboardRuns(runs);
  renderDashboardConversations(conversations);
  renderDashboardFindings(openFindings);
  renderDashboardActivity(runs);
  if (updated) {
    const failed = [runsResult, conversationsResult, improvementsResult].filter((result) => result.status === "rejected").length;
    updated.textContent = failed ? `Partial sync · ${failed} source${failed === 1 ? "" : "s"} unavailable` : `Synced ${new Date().toLocaleTimeString()}`;
  }
}

function renderOrchestrationSeats() {
  for (const seat of state.seats) {
    const model = document.querySelector(`#stage-model-${seat.seatId}`);
    if (!model) continue;
    const binding = seat.modelBinding;
    model.textContent = binding ? `${binding.providerId} · ${binding.modelId}` : "No provider assigned yet";
  }
}

function renderDashboardSeats() {
  const root = document.querySelector("#dashboard-seat-list");
  if (!root) return;
  root.replaceChildren();
  for (const seat of state.seats) {
    const card = document.createElement("article");
    card.className = "dashboard-seat";
    const heading = document.createElement("strong");
    heading.textContent = seatDisplayName(seat.seatId);
    const role = document.createElement("p");
    role.textContent = seat.role;
    const binding = document.createElement("small");
    const model = seat.modelBinding;
    binding.textContent = model ? `${model.providerId} · ${model.modelId}` : "No provider/model assignment";
    card.append(heading, role, binding);
    root.appendChild(card);
  }
  if (!state.seats.length) root.append(createDashboardEmpty("No seat assignments are configured."));
}

function renderDashboardRuns(runs) {
  const root = document.querySelector("#dashboard-runs");
  if (!root) return;
  root.replaceChildren();
  for (const run of runs.slice(0, 6)) {
    const latest = run.events?.at(-1);
    const detail = latest ? latest.type.replaceAll(".", " · ") : "No events recorded";
    appendDashboardRow(root, run.request?.question ?? "Untitled run", detail, `${run.status} · ${formatDashboardTime(run.updatedAt)} · ${run.events?.length ?? 0} events`, () => void openRun(run.runId));
  }
  if (!runs.length) root.append(createDashboardEmpty("No chamber runs yet. Start one from the Chamber when you are ready."));
}

function renderDashboardConversations(conversations) {
  const root = document.querySelector("#dashboard-conversations");
  if (!root) return;
  root.replaceChildren();
  for (const item of conversations.slice(0, 6)) {
    appendDashboardRow(root, item.title || "Untitled conversation", `${item.messageCount} messages`, `${item.running ? `${item.running} active task(s)` : "Idle"} · ${formatDashboardTime(item.updatedAt)}`, () => {
      showView("conversation");
      void conversationUi.openConversation(item.conversationId);
    });
  }
  if (!conversations.length) root.append(createDashboardEmpty("No conversations yet. Start a thread from Conversation."));
}

function renderDashboardFindings(findings) {
  const root = document.querySelector("#dashboard-findings");
  const count = document.querySelector("#dashboard-findings-count");
  if (!root) return;
  root.replaceChildren();
  if (count) count.textContent = `${findings.length} active`;
  for (const item of findings.slice(0, 12)) {
    appendDashboardRow(root, item.summary, item.suggestedNextStep, `${item.status} · ${item.severity} · ${item.category} · ${Math.round((item.confidence ?? 0) * 100)}% confidence`, () => void openFinding(item.findingId));
  }
  if (!findings.length) root.append(createDashboardEmpty("No open improvement findings. New findings will appear here."));
}

async function openFinding(findingId) {
  const root = document.querySelector("#finding-detail");
  if (!root) return;
  root.hidden = false;
  root.replaceChildren(createDashboardEmpty("Loading finding details..."));
  try {
    const response = await fetch(`/api/improvements/${encodeURIComponent(findingId)}`);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.message ?? "Finding could not be loaded.");
    const item = body.improvement;
    state.selectedFindingId = item.findingId;
    root.replaceChildren();

    const heading = document.createElement("h3");
    heading.textContent = item.summary;
    const rationale = document.createElement("p");
    rationale.textContent = item.rationale;
    const meta = document.createElement("p");
    meta.className = "status-line";
    meta.textContent = `${item.status} · ${item.severity} · ${item.category} · ${item.relationship} · ${Math.round(item.confidence * 100)}% confidence`;
    const next = document.createElement("p");
    next.textContent = `Suggested next step: ${item.suggestedNextStep}`;
    const history = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = `History (${item.history?.length ?? 0})`;
    const historyBody = document.createElement("div");
    for (const entry of item.history ?? []) {
      const line = document.createElement("p");
      line.textContent = `${entry.fromStatus ?? "created"} → ${entry.toStatus} · ${entry.actor} · ${entry.reason}`;
      historyBody.append(line);
    }
    history.append(summary, historyBody);

    const locations = document.createElement("p");
    locations.textContent = item.locations?.length
      ? `Locations: ${item.locations.map((location) => `${location.path}${location.startLine ? `:${location.startLine}` : ""}`).join(", ")}`
      : "No source locations attached.";
    const evidence = document.createElement("p");
    evidence.textContent = item.evidence?.length
      ? `Evidence: ${item.evidence.map((entry) => entry.description).join(" · ")}`
      : "No supporting evidence attached.";

    const controls = document.createElement("div");
    controls.className = "finding-controls";
    const statusLabel = document.createElement("label");
    statusLabel.textContent = "Move to status";
    const status = document.createElement("select");
    for (const value of ["observed", "triaged", "investigating", "validated", "dismissed", "resolved"]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      option.selected = value === item.status;
      status.append(option);
    }
    statusLabel.append(status);
    const reasonLabel = document.createElement("label");
    reasonLabel.textContent = "Transition rationale (required)";
    const reason = document.createElement("textarea");
    reason.rows = 3;
    reason.maxLength = 4000;
    reason.placeholder = "Record why this lifecycle transition is appropriate.";
    reasonLabel.append(reason);
    const save = document.createElement("button");
    save.type = "button";
    save.className = "ghost-button";
    save.textContent = "Save lifecycle transition";
    save.disabled = true;
    status.addEventListener("change", () => { save.disabled = status.value === item.status || !reason.value.trim(); });
    reason.addEventListener("input", () => { save.disabled = status.value === item.status || !reason.value.trim(); });
    save.addEventListener("click", async () => {
      save.disabled = true;
      save.textContent = "Saving...";
      try {
        const result = await fetch(`/api/improvements/${encodeURIComponent(item.findingId)}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
          body: JSON.stringify({ status: status.value, reason: reason.value.trim() })
        });
        const payload = await result.json().catch(() => ({}));
        if (!result.ok) throw new Error(payload.message ?? "Lifecycle transition failed.");
        await refreshDashboard();
        await openFinding(item.findingId);
      } catch (error) {
        const message = document.createElement("p");
        message.className = "status-line";
        message.textContent = error instanceof Error ? error.message : "Lifecycle transition failed.";
        root.append(message);
        save.disabled = false;
        save.textContent = "Save lifecycle transition";
      }
    });
    controls.append(statusLabel, reasonLabel, save);
    root.append(heading, meta, rationale, next, locations, evidence, history, controls);
  } catch (error) {
    root.replaceChildren(createDashboardEmpty(error instanceof Error ? error.message : "Finding could not be loaded."));
  }
}

function renderDashboardActivity(runs) {
  const root = document.querySelector("#dashboard-activity");
  if (!root) return;
  root.replaceChildren();
  const events = runs.flatMap((run) => (run.events ?? []).slice(-4).map((event) => ({ ...event, question: run.request?.question })))
    .sort((left, right) => String(right.ts ?? "").localeCompare(String(left.ts ?? "")))
    .slice(0, 8);
  for (const event of events) {
    appendDashboardRow(root, event.type.replaceAll(".", " · "), event.question ?? "Counsil event", formatDashboardTime(event.ts));
  }
  if (!events.length) root.append(createDashboardEmpty("No recent activity. Run events will populate this ledger."));
}

function appendDashboardRow(root, titleText, detailText, metaText, onClick) {
  const row = document.createElement(onClick ? "button" : "article");
  row.className = onClick ? "dashboard-row dashboard-row-button" : "dashboard-row";
  if (onClick) row.type = "button";
  const title = document.createElement("strong");
  title.textContent = String(titleText ?? "Untitled");
  const detail = document.createElement("p");
  detail.textContent = String(detailText ?? "");
  const meta = document.createElement("small");
  meta.textContent = String(metaText ?? "");
  row.append(title, detail, meta);
  if (onClick) row.addEventListener("click", onClick);
  root.appendChild(row);
}

function createDashboardEmpty(message) {
  const empty = document.createElement("p");
  empty.className = "workspace-empty";
  empty.textContent = message;
  return empty;
}

function formatDashboardTime(value) {
  if (!value) return "Time unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString();
}

async function refreshWorkspace() {
  if (!state.runId) {
    workspaceStatus.textContent = "No run selected. Start a run with Blackboard mirroring enabled, or open a run from the Chamber.";
    return;
  }
  workspaceStatus.textContent = "Reading durable workspace projection...";
  const seatId = workspaceSeat?.value ?? "gpt";
  if (!state.question) {
    try {
      const runResponse = await fetch(`/api/runs/${state.runId}`);
      if (runResponse.ok) {
        const run = await runResponse.json();
        state.question = run.request?.question ?? "";
      }
    } catch {
      // The board still renders when the question line cannot be loaded.
    }
  }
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
  for (const id of ["workspace-metrics", "workspace-contributions", "workspace-evidence", "workspace-challenges", "workspace-dissent", "workspace-private", "workspace-history", "workspace-open", "board-assumptions"]) {
    document.getElementById(id)?.replaceChildren();
  }
  const question = document.querySelector("#board-question");
  if (question) question.textContent = "Open a deliberation to place a question on the board.";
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
  renderBoardFace(board);
  renderWorkspaceItems("workspace-contributions", board.contributions, (item) => ({
    title: `${seatDisplayName(item.seatId)} · ${item.stage}`,
    body: item.position,
    detail: item.rationale,
    tone: item.seatId
  }));
  renderWorkspaceItems("workspace-evidence", board.evidence, (item) => ({
    title: item.title,
    body: item.excerpt,
    detail: item.sourceKind,
    url: item.url
  }));
  renderWorkspaceItems("workspace-challenges", [
    ...board.challenges.map((item) => ({ title: `${seatDisplayName(item.challengerSeatId)} · ${item.severity}`, body: item.objection, detail: item.disposition, tone: item.challengerSeatId })),
    ...board.negotiationThreads.map((item) => ({ title: `Negotiation · v${item.version}`, body: item.subject, detail: item.status }))
  ], (item) => item);
  renderWorkspaceItems("workspace-open", (board.findings ?? []).filter((item) => item.disposition === "open"), (item) => ({
    title: item.seatId ? seatDisplayName(item.seatId) : "Open finding",
    body: item.summary,
    detail: item.risk,
    tone: item.seatId
  }));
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
    body: item.private ? "Private event — contents withheld from shared activity view." : (item.agentId ? `Seat: ${item.agentId}` : "Counsil event"),
    detail: item.private ? "PRIVATE" : "PUBLISHED / SHARED",
    private: item.private
  }));
}

function renderBoardFace(board) {
  const question = document.querySelector("#board-question");
  if (question) question.textContent = state.question || "Open a deliberation to place a question on the board.";
  const root = document.querySelector("#board-assumptions");
  if (!root) return;
  const assumptions = [...new Set(
    (board.contributions ?? [])
      .flatMap((item) => item.assumptions ?? [])
      .map((item) => String(item).trim())
      .filter((item) => item && item !== "Stated on the shared workspace.")
  )];
  root.replaceChildren();
  if (!assumptions.length) {
    const empty = document.createElement("p");
    empty.className = "workspace-empty";
    empty.textContent = "Shared assumptions appear after a seat publishes them.";
    root.append(empty);
    return;
  }
  for (const text of assumptions.slice(0, 6)) {
    const row = document.createElement("p");
    row.textContent = text;
    root.append(row);
  }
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
    card.className = `workspace-item${item.private ? " private-item" : ""}${item.tone ? ` tone-${item.tone}` : ""}`;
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
  submitButton.textContent = busy ? "Counsil Running..." : "Start Counsil Run";
  cancelButton.classList.toggle("hidden", !busy);
  cancelButton.disabled = !busy;
  setPresence(busy ? "In session" : "Standby", busy);
  const sessionStatus = document.querySelector("#session-status");
  if (sessionStatus) sessionStatus.textContent = busy ? "Deliberating" : "Ready";
  if (!busy) clearStageSeats();
}

function setPresence(label, live) {
  const pill = document.querySelector("#session-standby");
  if (!pill) return;
  pill.textContent = label;
  pill.classList.toggle("live", live);
}

function paintRunId() {
  const node = document.querySelector("#session-run");
  if (node) node.textContent = state.runId ? state.runId.slice(0, 8) : "—";
}

function paintStage(seatId, phase, detail) {
  if (!seatId) return;
  for (const node of [document.querySelector(`#stage-seat-${seatId}`), document.querySelector(`#flow-${seatId}`)]) {
    if (!node) continue;
    node.classList.toggle("working", phase === "working");
    node.classList.toggle("review", phase === "review");
    node.classList.toggle("failed", phase === "failed");
    node.classList.toggle("done", phase === "done");
  }
  const label = document.querySelector(`#stage-state-${seatId}`);
  const flowLabel = document.querySelector(`#flow-label-${seatId}`);
  if (label) label.textContent = detail;
  if (flowLabel) flowLabel.textContent = detail;
}

function clearStageSeats() {
  state.reviewSeat = null;
  for (const seatId of ["gpt", "claude", "grok"]) paintStage(seatId, "standby", "Standby");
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

  state.question = question;
  if (question.length < 10) {
    addEventCard("Validation", "Use a question with at least 10 characters so the counsil has something real to work with.");
    return;
  }

  resetRunState();
  setPresence("In session", true);
  submitButton.disabled = true;
  submitButton.textContent = "Counsil Running...";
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
    addEventCard("Run rejected", body.message ?? "The counsil could not start.");
    setCouncilBusy(false);
    return;
  }

  state.runId = body.runId;
  paintRunId();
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
  const socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
  state.socket = socket;

  socket.addEventListener("open", () => {
    state.socketRetryDelay = 1000;
    const connection = document.querySelector("#dashboard-connection");
    if (connection) connection.textContent = "Run event transport connected · run-scoped";
    const councilConnection = document.querySelector("#orchestration-connection");
    if (councilConnection) councilConnection.textContent = "Live run transport ready";
    addEventCard("System", "Run-scoped WebSocket transport connected. Global operational coverage is not yet implemented.");
    if (state.runId) socket.send(JSON.stringify({ type: "subscribe", runId: state.runId }));
  });

  socket.addEventListener("message", (message) => {
    const event = JSON.parse(message.data);
    if (!event.type || !state.runId || event.runId !== state.runId) {
      return;
    }

    handleEvent(event);
  });

  socket.addEventListener("close", () => {
    const connection = document.querySelector("#dashboard-connection");
    if (connection) connection.textContent = `Run event transport disconnected · retrying in ${Math.round(state.socketRetryDelay / 1000)}s`;
    const councilConnection = document.querySelector("#orchestration-connection");
    if (councilConnection) councilConnection.textContent = "Reconnecting";
    addEventCard("System", "WebSocket disconnected. Reconnecting automatically.");
    clearTimeout(state.socketRetryTimer);
    const retryDelay = state.socketRetryDelay;
    state.socketRetryDelay = Math.min(state.socketRetryDelay * 2, 15000);
    state.socketRetryTimer = setTimeout(connectSocket, retryDelay);
  });
  socket.addEventListener("error", () => socket.close());
}

function renderAgentCards(agents) {
  agentsElement.innerHTML = "";

  for (const agent of agents) {
    const seat = initialSeatCard();
    state.agents.set(agent.id, seat);
    const card = document.createElement("article");
    const tone = { gpt: "architect", claude: "contrarian", grok: "catalyst" }[agent.id] ?? "";
    card.className = `agent-card ${tone}`;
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

function followCouncilRun(runId, question) {
  if (!runId || state.runId === runId) return;
  state.runId = runId;
  if (question) state.question = question;
  paintRunId();
  setPresence("In session", true);
  const sessionStatus = document.querySelector("#session-status");
  if (sessionStatus) sessionStatus.textContent = "Deliberating";
  void catchUpRun(runId);
}

async function catchUpRun(runId) {
  const response = await fetch(`/api/runs/${runId}`);
  if (!response.ok || state.runId !== runId) return;
  const run = await response.json();
  state.question = run.request?.question ?? state.question;
  for (const event of run.events ?? []) handleEvent(event, { replay: true });
  state.socket?.send(JSON.stringify({ type: "subscribe", runId }));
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
  state.question = run.request?.question ?? state.question;
  paintRunId();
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
  if (["run.completed", "run.failed", "synthesis.completed"].includes(event.type) && !dashboardView.hidden) {
    void refreshDashboard();
  }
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
      setPresence("Seat working", true);
      const sessionStatus = document.querySelector("#session-status");
      if (sessionStatus) sessionStatus.textContent = "Deliberating";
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
      state.reviewSeat = event.payload.targetAgentId;
      setExchange(event.agentId, event.payload.targetAgentId);
      paintStage(event.agentId, "working", "Critiquing");
      paintStage(state.reviewSeat, "review", "In review");
      setPresence("Seat working", true);
      addEventCard(`${seatDisplayName(event.agentId)} critiques`, `Pressure-testing ${seatDisplayName(event.payload.targetAgentId)}.`);
      break;
    case "critique.completed":
      clearExchange();
      paintStage(event.agentId, "done", "Ready");
      if (state.reviewSeat) paintStage(state.reviewSeat, "done", "Ready");
      state.reviewSeat = null;
      addEventCard(`${seatDisplayName(event.agentId)} critique`, event.payload.critique.concerns[0]);
      break;
    case "critique.failed":
      clearExchange();
      applySeatEvent(event.agentId, event);
      paintStage(event.agentId, "failed", "Critique failed");
      if (state.reviewSeat) paintStage(state.reviewSeat, "done", "Ready");
      state.reviewSeat = null;
      addEventCard(`${seatDisplayName(event.agentId)} critique failed`, event.payload?.message || "Critique failed.");
      break;
    case "critique.round":
      addEventCard("Critique round", event.payload.reason || "The critique round was recorded.");
      break;
    case "synthesis.started":
      setPresence("Synthesizing", true);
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
  if (next.active) paintStage(agentId, "working", "Proposing");
  else if (next.failed) paintStage(agentId, "failed", "Failed");
  else paintStage(agentId, "done", "Ready");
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
  clearStageSeats();
  paintRunId();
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
  replay.textContent = "Replay counsil run";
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
  const providerCount = document.querySelector("#provider-count");
  if (providerCount) {
    const ready = state.providers.filter((provider) => provider.configured && provider.enabled).length;
    providerCount.textContent = `${ready} / ${state.providers.length}`;
  }
  const seatCount = document.querySelector("#settings-seat-count");
  if (seatCount) seatCount.textContent = `${state.seats.length || 3} deliberative seats. Architect, Contrarian, and Catalyst stay the council.`;
  renderProviderCards();
  renderSeatCards();
  renderOrchestrationSeats();
}

function closeProviderDrawer() {
  const drawer = document.querySelector("#provider-drawer");
  if (drawer) drawer.hidden = true;
  document.querySelector("#provider-drawer-body")?.replaceChildren();
  document.querySelectorAll(".provider-row").forEach((row) => row.classList.remove("selected"));
}

function renderProviderPicker() {
  const list = document.querySelector("#provider-picker-list");
  if (!list) return;
  list.replaceChildren();
  if (!state.providers.length) {
    list.textContent = "Provider list is still loading.";
    return;
  }
  for (const provider of state.providers) {
    const card = document.createElement("article");
    card.className = "picker-card";
    const title = document.createElement("strong");
    title.textContent = providerLabel(provider.providerId);
    const status = document.createElement("p");
    status.textContent = providerStatusText(provider);
    const models = document.createElement("small");
    models.textContent = provider.models?.length
      ? `${provider.models.length} models in the catalog`
      : "Test the connection to discover models";
    card.append(title, status, models);
    list.append(card);
  }
}

function providerLabel(providerId) {
  return {
    openai: "OpenAI",
    anthropic: "Anthropic",
    xai: "xAI",
    groq: "Groq",
    nvidia: "NVIDIA",
    openrouter: "OpenRouter",
    cohere: "Cohere",
    cloudflare: "Cloudflare Workers AI",
    ollama: "Ollama"
  }[providerId] ?? providerId;
}

function renderProviderCards() {
  closeProviderDrawer();
  providerAttachmentNodes.clear();
  providerCards?.replaceChildren();
  for (const provider of state.providers) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "provider-row";
    row.dataset.providerId = provider.providerId;
    const name = document.createElement("span");
    name.className = "provider-name";
    const nameTitle = document.createElement("strong");
    nameTitle.textContent = providerLabel(provider.providerId);
    const host = document.createElement("small");
    try {
      host.textContent = new URL(provider.endpoint).host;
    } catch {
      host.textContent = provider.providerId;
    }
    name.append(nameTitle, host);
    const rowStatus = document.createElement("span");
    const dot = document.createElement("span");
    dot.className = `status-dot${provider.connectionStatus === "connected" ? " on" : ""}`;
    const rowStatusText = document.createElement("span");
    rowStatusText.textContent = providerStatusText(provider);
    rowStatus.append(dot, rowStatusText);
    const modelCount = document.createElement("span");
    modelCount.textContent = provider.models?.length ? String(provider.models.length) : "—";
    const affordance = document.createElement("span");
    affordance.setAttribute("aria-hidden", "true");
    affordance.textContent = "›";
    row.append(name, rowStatus, modelCount, affordance);
    providerCards?.append(row);

    const card = document.createElement("div");
    card.className = "provider-form";
    const status = document.createElement("p");
    status.className = "status-line";
    status.textContent = providerStatusText(provider);
    const enabledLabel = document.createElement("label");
    enabledLabel.className = "check-row";
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = provider.enabled;
    enabledLabel.append(enabled, document.createTextNode("Enabled"));
    card.append(status, enabledLabel);

    const endpoint = document.createElement("input");
    endpoint.type = "url";
    endpoint.value = provider.endpoint;
    endpoint.setAttribute("aria-label", `${providerLabel(provider.providerId)} endpoint`);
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
      apiKey.setAttribute("aria-label", `${providerLabel(provider.providerId)} API key`);
      const keyLabel = document.createElement("label");
      keyLabel.textContent = "API key";
      keyLabel.append(apiKey);
      card.append(keyLabel);
    }

    const modelsTitle = document.createElement("strong");
    modelsTitle.textContent = "Available models";
    const models = document.createElement("div");
    models.className = "model-chips";
    const paintModels = (list) => {
      models.replaceChildren();
      const names = Array.isArray(list) ? list : [];
      if (!names.length) {
        const empty = document.createElement("p");
        empty.className = "model-list";
        empty.textContent = "No model catalog yet. Test the connection to discover models.";
        models.append(empty);
        return;
      }
      for (const name of names.slice(0, 12)) {
        const chip = document.createElement("span");
        chip.className = "pill";
        chip.textContent = name;
        models.append(chip);
      }
      if (names.length > 12) {
        const more = document.createElement("p");
        more.className = "status-line";
        more.textContent = `${names.length - 12} more`;
        models.append(more);
      }
    };
    paintModels(provider.models);
    const attachment = document.createElement("div");
    attachment.className = "seat-attachment";
    attachment.dataset.providerAttachment = provider.providerId;
    providerAttachmentNodes.set(provider.providerId, attachment);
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
    card.append(modelsTitle, models, controls, result, attachment);
    const syncRow = () => {
      rowStatusText.textContent = providerStatusText(provider);
      dot.className = `status-dot${provider.connectionStatus === "connected" ? " on" : ""}`;
      modelCount.textContent = provider.models?.length ? String(provider.models.length) : "—";
    };
    row.addEventListener("click", () => {
      const drawer = document.querySelector("#provider-drawer");
      const drawerBody = document.querySelector("#provider-drawer-body");
      const drawerTitle = document.querySelector("#provider-drawer-title");
      if (!drawer || !drawerBody) return;
      paintProviderAttachment(provider, attachment);
      if (drawerTitle) drawerTitle.textContent = providerLabel(provider.providerId);
      drawer.hidden = false;
      drawerBody.replaceChildren(card);
      document.querySelectorAll(".provider-row").forEach((item) => item.classList.toggle("selected", item === row));
    });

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
        paintModels(body.models);
        paintProviderAttachment(provider, attachment);
        status.textContent = providerStatusText(provider);
        syncRow();
        result.textContent = `Connected. Discovered ${body.models.length} model${body.models.length === 1 ? "" : "s"}.`;
      } catch (error) {
        provider.connectionStatus = "failed";
        status.textContent = providerStatusText(provider);
        syncRow();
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

const providerAttachmentNodes = new Map();
const seatOrder = ["gpt", "claude", "grok", "judge"];

function bindingsFromState() {
  return seatOrder.flatMap((seatId) => {
    const binding = state.seats.find((seat) => seat.seatId === seatId)?.modelBinding;
    return [{
      seatId,
      providerId: binding?.providerId ?? "",
      modelId: binding?.modelId ?? ""
    }];
  });
}

async function persistSeatBindings(bindings, source) {
  const response = await fetch("/api/seats", {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
    body: JSON.stringify({ bindings })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message ?? "Seat assignments could not be saved.");
  state.seats = body.seats ?? state.seats;
  renderSeatCards();
  renderOrchestrationSeats();
  renderDashboardSeats();
  refreshProviderAttachments();
  if (source !== "seats" && seatSettingsStatus) {
    seatSettingsStatus.textContent = "Seat assignments updated from the provider panel. All four seats, including the mandatory non-voting Judge, share these assignments.";
  }
}

function refreshProviderAttachments() {
  for (const [providerId, node] of providerAttachmentNodes) {
    if (!node.isConnected) continue;
    const provider = state.providers.find((item) => item.providerId === providerId);
    if (provider) paintProviderAttachment(provider, node);
  }
}

function paintProviderAttachment(provider, root) {
  root.replaceChildren();
  const heading = document.createElement("strong");
  heading.textContent = "Attach to a seat";
  const intro = document.createElement("p");
  intro.className = "status-line";
  intro.textContent = "Same assignments as the Seats tab. All four seats require a provider and model; the Judge supervises and does not vote.";
  root.append(heading, intro);
  if (!provider.configured || !provider.enabled) {
    const blocked = document.createElement("p");
    blocked.className = "status-line";
    blocked.textContent = "Save this provider and leave it enabled before attaching it to a seat.";
    root.append(blocked);
    return;
  }
  if (!provider.models?.length) {
    const blocked = document.createElement("p");
    blocked.className = "status-line";
    blocked.textContent = "Test the connection to discover models, then attach one to a seat.";
    root.append(blocked);
    return;
  }
  for (const seatId of seatOrder) {
    const binding = state.seats.find((seat) => seat.seatId === seatId)?.modelBinding;
    const row = document.createElement("div");
    row.className = "seat-attach-row";
    const name = document.createElement("strong");
    name.textContent = seatDisplayName(seatId);
    const current = document.createElement("p");
    current.className = "status-line";
    if (binding?.providerId === provider.providerId) {
      current.textContent = `Using ${binding.modelId}`;
    } else if (binding?.providerId) {
      current.textContent = `Currently ${providerLabel(binding.providerId)} · ${binding.modelId}`;
    } else {
      current.textContent = "Unassigned";
    }
    const ownsSeat = binding?.providerId === provider.providerId;
    const catalog = provider.models.map((model) => String(model));
    const retainedModel = ownsSeat && binding.modelId && !catalog.includes(binding.modelId) ? binding.modelId : "";
    const modelLabel = document.createElement("label");
    modelLabel.textContent = "Model";
    const modelSelect = document.createElement("select");
    modelSelect.setAttribute("aria-label", `${seatDisplayName(seatId)} model from ${providerLabel(provider.providerId)}`);
    const paintModelOptions = (query = "") => {
      const selected = modelSelect.value;
      const needle = query.trim().toLowerCase();
      const pool = retainedModel ? [retainedModel, ...catalog] : catalog;
      const matches = pool.filter((model) => !needle || model.toLowerCase().includes(needle));
      modelSelect.replaceChildren();
      addOption(modelSelect, "", matches.length ? "Choose a model" : "No models match that filter");
      for (const model of matches) addOption(modelSelect, model, model);
      if (selected && matches.includes(selected)) modelSelect.value = selected;
      else if (!needle && ownsSeat && matches.includes(binding.modelId)) modelSelect.value = binding.modelId;
    };
    paintModelOptions();
    modelLabel.append(modelSelect);
    const attach = document.createElement("button");
    attach.type = "button";
    attach.className = "primary-button";
    attach.textContent = ownsSeat ? "Update seat" : "Attach";
    const note = document.createElement("p");
    note.className = "status-line";
    note.setAttribute("role", "status");
    attach.addEventListener("click", async () => {
      if (!modelSelect.value) {
        note.textContent = "Choose a model for this seat.";
        return;
      }
      const bindings = bindingsFromState();
      const target = bindings.find((item) => item.seatId === seatId);
      if (!target) return;
      target.providerId = provider.providerId;
      target.modelId = modelSelect.value;
      if (bindings.some((item) => !item.providerId || !item.modelId)) {
        note.textContent = "Every Council seat, including the mandatory Judge, needs a provider and model. Complete the remaining assignments on the Seats tab.";
        return;
      }
      attach.disabled = true;
      note.textContent = "Saving seat assignment...";
      try {
        await persistSeatBindings(bindings, "provider");
      } catch (error) {
        note.textContent = error instanceof Error ? error.message : "Seat assignments could not be saved.";
        attach.disabled = false;
      }
    });
    row.append(name, current);
    if (retainedModel) {
      const stale = document.createElement("p");
      stale.className = "status-line";
      stale.textContent = "This model is not in the latest catalog. You can keep it, or choose a discovered model.";
      row.append(stale);
    }
    if (provider.models.length > 12) {
      const filter = document.createElement("input");
      filter.type = "search";
      filter.placeholder = "Filter models";
      filter.setAttribute("aria-label", `Filter ${providerLabel(provider.providerId)} models for ${seatDisplayName(seatId)}`);
      filter.addEventListener("input", () => paintModelOptions(filter.value));
      row.append(filter);
    }
    row.append(modelLabel, attach, note);
    root.append(row);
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
      const catalog = selected?.models ?? [];
      const current = binding?.providerId === providerSelect.value ? binding.modelId : "";
      const retained = current && !catalog.includes(current);
      modelSelect.replaceChildren();
      addOption(modelSelect, "", catalog.length || retained ? "Choose a model" : "Test connection to discover models");
      if (retained) addOption(modelSelect, current, current);
      for (const model of catalog) addOption(modelSelect, model, model);
      if (current && (retained || catalog.includes(current))) modelSelect.value = current;
      const suggested = catalog[0];
      recommendation.textContent = retained
        ? `${current} is not in the latest catalog. You can keep it, or choose a discovered model.`
        : suggested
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
  return ({ gpt: "Architect", claude: "Contrarian", grok: "Catalyst", judge: "Judge" })[seatId] ?? seatId;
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
  const bindings = [...document.querySelectorAll("#seat-cards [data-seat]")].flatMap((providerSelect) => {
    const seatId = providerSelect.dataset.seat;
    const modelSelect = document.querySelector(`#seat-cards [data-seat-model="${seatId}"]`);
    const providerId = providerSelect.value;
    const modelId = modelSelect?.value ?? "";
    return [{ seatId, providerId, modelId }];
  });
  saveSeatSettings.disabled = true;
  seatSettingsStatus.textContent = "Saving seat assignments...";
  try {
    await persistSeatBindings(bindings, "seats");
    seatSettingsStatus.textContent = "All four seat assignments saved. The Judge is mandatory, supervises the Council, and does not vote.";
  } catch (error) {
    seatSettingsStatus.textContent = error instanceof Error ? error.message : "Seat assignments could not be saved.";
  } finally {
    saveSeatSettings.disabled = false;
  }
});