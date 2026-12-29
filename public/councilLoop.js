const seatName = {
  model_a: "Architect",
  model_b: "Contrarian",
  model_c: "Catalyst",
  judge: "Judge",
  user: "You"
};

export const seatTone = {
  model_a: "architect",
  model_b: "contrarian",
  model_c: "catalyst",
  gpt: "architect",
  claude: "contrarian",
  grok: "catalyst",
  judge: "judge",
  user: "user"
};

export function seatActionLabel(move, urgency = 0) {
  if (move === "thinking") return "Thinking";
  if (move === "opening") return "Opening";
  if (move === "extend") return urgency >= 5 ? "Building" : "Agreeing";
  if (move === "branch") return "Branch";
  if (move === "challenge") return urgency >= 6 ? "Interruption" : "Pushing back";
  if (move === "concede") return "Concede";
  if (move === "ask_user") return "Asking";
  if (move === "pass") return "Pass";
  if (move === "interjection") return "Interjection";
  if (move === "question") return "Question";
  if (move === "talking") return "Talking";
  if (move === "aside") return "Aside";
  return move ? String(move) : "";
}

let startCouncil = async () => {};

export function mountCouncilLoop() {
  const panel = document.querySelector("#council-transcript-panel");
  const status = document.querySelector("#conversation-status");
  const title = document.querySelector("#conversation-title");
  const log = document.querySelector("#transcript");
  const start = document.querySelector("#council-loop-start");
  const stop = document.querySelector("#council-loop-stop");
  const reply = document.querySelector("#council-loop-reply");
  const recover = document.querySelector("#council-loop-recover");
  const text = document.querySelector("#conversation-text");
  if (!panel || !status || !log || !start || !text) return;

  let poll = null;
  let latestStatus = "idle";
  const renderedTurnIds = new Set();
  const renderedLogKeys = new Set();
  const form = document.querySelector("#conversation-form");
  const mode = document.querySelector("#conversation-mode");
  const newConversation = document.querySelector("#new-conversation");

  // In Council mode, New conversation clears only the active workspace. The
  // previous run remains in RunStore and available through run history.
  newConversation?.addEventListener("click", (event) => {
    if (mode?.value !== "council") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void resetCouncilWorkspace();
  }, true);

  // The ordinary Send action enters the three-seat Council by default.
  // Single-model mode deliberately falls through to conversation.js.
  form?.addEventListener("submit", (event) => {
    if (mode?.value !== "council") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void submitToCouncil();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.target !== text || mode?.value !== "council" || event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void submitToCouncil();
  }, true);

  start.addEventListener("click", () => {
    void begin();
  });
  stop?.addEventListener("click", () => {
    void stopLoop();
  });
  reply?.addEventListener("click", () => {
    void interject();
  });
  recover?.addEventListener("click", () => {
    void recoverPrevious();
  });
  void loadRecoverable();
  // Hydrate the in-memory routing state before the first Send click. The panel
  // may be showing a persisted/live session from a prior page load.
  const initialSync = refresh();

  async function loadRecoverable() {
    if (!recover) return;
    try {
      const response = await fetch("/api/council-loop/recoverable");
      if (!response.ok) return;
      const body = await response.json();
      const runs = Array.isArray(body.runs) ? body.runs : [];
      if (!runs.length) return;
      const latest = runs[0];
      recover.hidden = false;
      recover.textContent = `Recover previous Counsil session · ${latest.question.slice(0, 72)}`;
      recover.dataset.runId = latest.runId;
    } catch {
      // Recovery discovery is best-effort; normal Council use remains available.
    }
  }

  async function recoverPrevious() {
    const runId = recover?.dataset.runId;
    if (!runId) return;
    recover.disabled = true;
    try {
      const response = await fetch(`/api/council-loop/${encodeURIComponent(runId)}/recover`, {
        method: "POST",
        headers: { "X-COE-CSRF": "1" }
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "The Counsil session could not be recovered.");
      recover.hidden = true;
      render(body);
      text.value = "";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "The Counsil session could not be recovered.";
      recover.disabled = false;
    }
  }

  async function resetCouncilWorkspace() {
    if (poll) {
      clearInterval(poll);
      poll = null;
    }
    status.textContent = "Starting a new Counsil conversation...";
    try {
      const response = await fetch("/api/council-loop/reset", {
        method: "POST",
        headers: { "X-COE-CSRF": "1" }
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "The Counsil workspace could not be reset.");
      renderedTurnIds.clear();
      renderedLogKeys.clear();
      log.replaceChildren();
      text.value = "";
      if (title) title.textContent = "The Counsil is ready.";
      status.textContent = "Ask a question, propose an idea, or request analysis.";
      latestStatus = "idle";
      panel.hidden = false;
      start.disabled = false;
      if (stop) stop.hidden = true;
      if (reply) reply.hidden = true;
      updateSeatCards(body);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "The Counsil workspace could not be reset.";
    }
  }

  async function submitToCouncil() {
    if (!text.value.trim()) return;
    await initialSync;
    if (latestStatus === "running" || latestStatus === "paused") {
      await interject();
      return;
    }
    await begin();
  }

  async function begin(route) {
    const question = text.value.trim();
    if (!question) {
      panel.hidden = false;
      status.textContent = "Write a question in the message box, then run the counsil loop.";
      return;
    }
    if (latestStatus !== "running" && latestStatus !== "paused") {
      renderedTurnIds.clear();
      renderedLogKeys.clear();
      log.replaceChildren();
    }
    start.disabled = true;
    status.textContent = "Starting the counsil loop...";
    panel.hidden = false;
    try {
      const response = await fetch("/api/council-loop", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
        body: JSON.stringify({ question, ...(route ? { route } : {}) })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "The counsil loop could not start.");
      if (body.status !== "review") text.value = "";
      render(body);
      if (body.status === "running") watch();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "The counsil loop could not start.";
      start.disabled = false;
    }
  }

  async function interject() {
    const message = text.value.trim();
    if (!message) {
      status.textContent = "Write a message in the message box, then send it into the loop.";
      return;
    }
    // The current composer is the primary reply control. The older dedicated
    // reply button is optional and is not present in every Council layout.
    const actionButton = reply ?? form?.querySelector('button[type="submit"]');
    if (actionButton) actionButton.disabled = true;
    try {
      const response = await fetch("/api/council-loop/message", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
        body: JSON.stringify({ text: message })
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "The message could not enter the loop.");
      text.value = "";
      render(body);
      watch();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "The message could not enter the loop.";
    } finally {
      if (actionButton) actionButton.disabled = false;
    }
  }

  async function stopLoop() {
    if (stop) stop.disabled = true;
    try {
      const response = await fetch("/api/council-loop/stop", {
        method: "POST",
        headers: { "X-COE-CSRF": "1" }
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? "The counsil loop could not be stopped.");
      render(body);
      if (poll) {
        clearInterval(poll);
        poll = null;
      }
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "The counsil loop could not be stopped.";
    } finally {
      if (stop) stop.disabled = false;
    }
  }

  function watch() {
    if (poll) clearInterval(poll);
    poll = setInterval(() => {
      void refresh();
    }, 400);
  }

  async function refresh() {
    try {
      const response = await fetch("/api/council-loop");
      if (!response.ok) return;
      const body = await response.json();
      render(body);
      if (!shouldWatch(body) && poll) {
        clearInterval(poll);
        poll = null;
      }
    } catch {
      status.textContent = "The counsil loop status could not be read.";
    }
  }

  function render(snapshot) {
    latestStatus = snapshot.status ?? "idle";
    panel.hidden = false;
    start.disabled = snapshot.status === "running" || snapshot.judgeMode === "conversing";
    if (stop) stop.hidden = snapshot.status !== "running" && snapshot.status !== "paused";
    if (reply) reply.hidden = snapshot.status !== "paused";
    if (title) title.textContent = snapshot.question || "The Counsil is ready.";
    status.textContent = statusText(snapshot);
    updateSeatCards(snapshot);
    applyTheatrics(snapshot);
    renderRouting(snapshot);
    renderDebug(snapshot);
    const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const dialogue = Array.isArray(snapshot.dialogue) ? snapshot.dialogue : [];
    const paintAside = (afterId) => {
      for (const line of dialogue) {
        if (!line || renderedTurnIds.has(line.id) || (line.afterTurnId ?? "question") !== afterId) continue;
        renderedTurnIds.add(line.id);
        const seat = line.role === "judge" ? "judge" : "user";
        const action = line.role === "judge" ? "talking" : "aside";
        appendMessage(messageCard(seat, seatActionLabel(action), line.text));
      }
    };
    if (snapshot.question && !renderedLogKeys.has("question")) {
      renderedLogKeys.add("question");
      appendMessage(messageCard("user", seatActionLabel("question"), snapshot.question));
    }
    paintAside("question");
    for (const turn of snapshot.transcript ?? []) {
      if (!renderedTurnIds.has(turn.id)) {
        renderedTurnIds.add(turn.id);
        const move = turn.seat === "user" ? "interjection" : turn.move;
        appendMessage(messageCard(turn.seat, seatActionLabel(move, turn.urgency ?? 0), turn.text));
      }
      paintAside(turn.id);
    }
    paintAside("question");
    renderLive(snapshot);
    if (snapshot.status === "routed" && !renderedLogKeys.has("routed")) {
      renderedLogKeys.add("routed");
      const card = document.createElement("article");
      card.className = "message";
      const speaker = document.createElement("strong");
      speaker.textContent = "Routing";
      const body = document.createElement("p");
      body.textContent = "Routed to the coding workspace. The Counsil stopped. That workspace is not built yet.";
      card.append(speaker, body);
      log.append(card);
    }
    if (snapshot.report && !renderedLogKeys.has("end-report")) {
      renderedLogKeys.add("end-report");
      const report = document.createElement("article");
      report.className = "message";
      const reportTitle = document.createElement("strong");
      reportTitle.textContent = "End report";
      const body = document.createElement("p");
      body.className = "loop-report";
      body.textContent = snapshot.report;
      report.append(reportTitle, body);
      if (Array.isArray(snapshot.judgeNotes) && snapshot.judgeNotes.length) {
        const judge = document.createElement("p");
        judge.className = "loop-report";
        judge.textContent = `Judge\n${snapshot.judgeNotes.join("\n")}`;
        report.append(judge);
      }
      log.append(report);
    }
    if (follow) log.scrollTop = log.scrollHeight;
  }

  function messageCard(seat, action, text) {
    const card = document.createElement("article");
    const tone = seatTone[seat] ?? "user";
    card.className = seat === "user" ? `message user seat-${tone}` : `message seat-${tone}`;
    card.dataset.seat = seat;
    const speaker = document.createElement("strong");
    const name = document.createElement("span");
    name.className = "seat-name";
    name.textContent = seatName[seat] ?? seat;
    const act = document.createElement("span");
    act.className = "message-action";
    act.textContent = action;
    speaker.append(name, act);
    const body = document.createElement("p");
    body.textContent = text;
    card.append(speaker, body);
    return card;
  }

  function appendMessage(card) {
    const anchor = log.querySelector("[data-live-seat]");
    if (anchor) log.insertBefore(card, anchor);
    else log.append(card);
  }

  function renderLive(snapshot) {
    const wanted = new Map();
    const lines = Array.isArray(snapshot.liveLines) ? snapshot.liveLines : [];
    if (lines.length) {
      for (const line of lines) wanted.set(line.seat, line.text ?? "");
    } else if (snapshot.status === "running" && snapshot.activeSeat) {
      wanted.set(snapshot.activeSeat, snapshot.streamingText ?? "");
    }
    for (const node of [...log.querySelectorAll("[data-live-seat]")]) {
      const seat = node.dataset.liveSeat;
      if (!wanted.has(seat)) {
        node.remove();
        continue;
      }
      const body = node.querySelector("p");
      if (body) body.textContent = wanted.get(seat);
      wanted.delete(seat);
    }
    for (const [seat, text] of wanted) {
      const card = messageCard(seat, seatActionLabel("thinking"), text);
      card.dataset.liveSeat = seat;
      log.append(card);
    }
  }

  startCouncil = begin;
}

function updateSeatCards(snapshot) {
  const seats = [
    ["model_a", "gpt"],
    ["model_b", "claude"],
    ["model_c", "grok"]
  ];
  const pending = new Set((snapshot.pendingBids ?? []).map((bid) => bid.seat));
  const failed = new Set(snapshot.failedSeats ?? []);
  for (const [seat, key] of seats) {
    const card = document.querySelector(`#stage-seat-${key}`);
    const pill = document.querySelector(`#stage-state-${key}`);
    if (!card || !pill) continue;
    card.classList.remove("working", "review", "done", "failed");
    let label = "Standby";
    if (failed.has(seat)) {
      card.classList.add("failed");
      label = "Seat issue";
    } else if (snapshot.judgeMode === "conversing") {
      label = "Paused";
    } else if (snapshot.status === "running") {
      if (snapshot.activeSeat === seat) {
        card.classList.add("working");
        label = "Speaking";
      } else if (pending.has(seat)) {
        card.classList.add("review");
        label = "Ready";
      } else {
        card.classList.add("working");
        label = "Thinking";
      }
    } else if (snapshot.status === "paused") {
      label = pending.has(seat) ? "Awaiting response" : "Waiting";
      if (pending.has(seat)) card.classList.add("review");
    } else if (snapshot.status === "stopped" || snapshot.status === "completed") {
      card.classList.add("done");
      label = "Complete";
    } else if (snapshot.status === "error") {
      card.classList.add("failed");
      label = "Error";
    }
    pill.textContent = label;
    const bottom = document.querySelector(`#status-${key}`);
    if (bottom) bottom.textContent = label;
  }
  const judgePill = document.querySelector("#stage-state-judge");
  const judgeCard = document.querySelector("#stage-seat-judge");
  const judgeLabel = judgeStatus(snapshot);
  if (judgePill) judgePill.textContent = judgeLabel;
  const judgeBottom = document.querySelector("#status-judge");
  if (judgeBottom) judgeBottom.textContent = judgeLabel;
  judgeCard?.classList.toggle("scoring", snapshot.judgeMode !== "conversing" && snapshot.status === "running");
  judgeCard?.classList.toggle("working", snapshot.judgeMode === "conversing");
}

function judgeStatus(snapshot) {
  if (snapshot.judgeMode === "conversing") return "Talking";
  if (snapshot.status === "running") return "Scoring";
  if (snapshot.status === "paused" || snapshot.status === "review") return "Observing";
  if (snapshot.report) return "Reported";
  return "Standby";
}

function applyTheatrics(snapshot) {
  const row = document.querySelector("#orchestration-seats");
  const cluster = snapshot.theatrics?.cluster ?? "none";
  row?.classList.remove("cluster-opposed", "cluster-nodding");
  if (cluster === "opposed" || cluster === "nodding") row?.classList.add(`cluster-${cluster}`);
  const seats = { model_a: "gpt", model_b: "claude", model_c: "grok", judge: "judge" };
  for (const [seat, key] of Object.entries(seats)) {
    const card = document.querySelector(`#stage-seat-${key}`);
    const label = document.querySelector(`#expr-${key}`);
    const expression = snapshot.theatrics?.seats?.[seat];
    if (!card) continue;
    for (const className of [...card.classList]) {
      if (className.startsWith("expr-")) card.classList.remove(className);
    }
    if (!expression) continue;
    card.classList.add(expression.cssClass);
    if (expression.frozen) card.classList.add("expr-frozen");
    card.dataset.expression = expression.id;
    if (label) label.textContent = `${expression.emoji} ${expression.label}`;
  }
}

function renderRouting(snapshot) {
  const banner = document.querySelector("#routing-banner");
  if (!banner) return;
  banner.replaceChildren();
  const routing = snapshot.routing;
  if (snapshot.status === "review" && routing?.needsOverride) {
    banner.hidden = false;
    const copy = document.createElement("p");
    copy.textContent = `Low confidence. This looks ${routing.lane}. ${routing.reasons.join("; ")}`;
    const actions = document.createElement("div");
    actions.className = "routing-actions";
    actions.append(routeButton("Keep in Counsil", "conversational"), routeButton("Route to coding", "coding"));
    banner.append(copy, actions);
    return;
  }
  if (snapshot.status === "routed") {
    banner.hidden = false;
    const copy = document.createElement("p");
    copy.textContent = "Routed to the coding workspace. Counsil flow stopped.";
    banner.append(copy);
    return;
  }
  banner.hidden = true;
}

function routeButton(label, route) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", () => {
    void startCouncil(route);
  });
  return button;
}

function renderDebug() {
  const body = document.querySelector("#council-debug-body");
  if (!body) return;
  body.textContent = "Private seat notes, Judge working notes, bids, and orchestration rationale are kept outside the public conversation view.";
}

function shouldWatch(snapshot) {
  return snapshot.status === "running" || snapshot.judgeMode === "conversing";
}

function statusText(snapshot) {
  if (snapshot.judgeMode === "conversing") return "The Judge is talking with you. The three seats are paused.";
  if (snapshot.status === "running") {
    const seat = snapshot.activeSeat ? seatName[snapshot.activeSeat] : "A seat";
    return `${seat} is working. Turns so far: ${snapshot.transcript?.length ?? 0}.`;
  }
  if (snapshot.status === "paused") return snapshot.pauseReason ?? "Waiting for you.";
  if (snapshot.status === "review") return snapshot.pauseReason ?? "Choose Counsil or the coding workspace.";
  if (snapshot.status === "routed") return snapshot.stopReason ?? "Routed to the coding workspace.";
  if (snapshot.status === "stopped") return snapshot.stopReason ?? "The counsil loop stopped.";
  if (snapshot.status === "error") return snapshot.error ?? "The counsil loop failed.";
  return "The counsil loop is ready.";
}

function logLine(entry) {
  if (entry.kind === "failure") {
    return `Provider failure · ${seatName[entry.seat] ?? entry.seat} during ${entry.phase} · ${entry.message}`;
  }
  if (entry.kind === "bid") {
    return `Bid · ${seatName[entry.bid.seat] ?? entry.bid.seat} ${entry.bid.move} urgency ${entry.bid.urgency} · ${entry.bid.why}`;
  }
  if (entry.kind === "selection") {
    const assigned = entry.protocolAssigned ? "Moderator assigned it. " : "";
    return `Moderator · ${assigned}${entry.reason}`;
  }
  if (entry.kind === "pause") return `Paused · ${entry.reason}`;
  return `Stopped · ${entry.reason}`;
}
