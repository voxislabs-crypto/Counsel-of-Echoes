import { initialConversationView, reduceConversation } from "./conversationState.js";

export function mountConversation({ openRun, providerMode }) {
  const list = document.querySelector("#conversation-list");
  const title = document.querySelector("#conversation-title");
  const status = document.querySelector("#conversation-status");
  const transcript = document.querySelector("#transcript");
  const form = document.querySelector("#conversation-form");
  const text = document.querySelector("#conversation-text");
  const send = document.querySelector("#conversation-send");
  const mode = document.querySelector("#conversation-mode");
  const newer = document.querySelector("#new-conversation");
  if (!list || !transcript || !form || !text || !send) return { setProviderMode() {} };

  let view = initialConversationView();
  let poll = null;
  let epoch = 0;

  newer?.addEventListener("click", () => {
    void createConversation();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendMessage();
  });

  if (providerMode && mode) mode.value = providerMode;
  void refreshCatalog();
  render();

  return {
    setProviderMode(next) {
      if (mode && next) mode.value = next;
    }
  };

  function apply(action) {
    view = reduceConversation(view, action);
    render();
    syncPoll();
  }

  function render() {
    if (title) title.textContent = view.title || "Start a thread";
    if (status) status.textContent = view.statusText;
    send.disabled = view.status === "sending";
    send.textContent = view.status === "sending" ? "Replying..." : "Send";
    if (text.value !== view.draft && document.activeElement !== text) text.value = view.draft;
    renderCatalog();
    renderTranscript();
  }

  function renderCatalog() {
    list.replaceChildren();
    if (view.conversations.length === 0) {
      const empty = document.createElement("p");
      empty.className = "status-line";
      empty.textContent = "No conversations yet.";
      list.appendChild(empty);
      return;
    }

    for (const item of view.conversations) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `thread-link${item.conversationId === view.activeId ? " active" : ""}`;
      button.textContent = item.title;
      button.addEventListener("click", () => {
        void openConversation(item.conversationId);
      });
      list.appendChild(button);
    }
  }

  function renderTranscript() {
    transcript.replaceChildren();
    if (!view.activeId) {
      const empty = document.createElement("p");
      empty.className = "status-line";
      empty.textContent = "Start a conversation. Ordinary questions stay here. Ask to run the council when you want the chamber.";
      transcript.appendChild(empty);
      return;
    }

    for (const message of view.transcript) {
      const card = document.createElement("article");
      card.className = `message ${message.role} ${message.kind}`;
      const speaker = document.createElement("strong");
      speaker.textContent = message.role === "user" ? "You" : speakerFor(message.kind);
      const body = document.createElement("p");
      body.textContent = message.content;
      card.append(speaker, body);

      if (message.recommendation) {
        card.appendChild(renderRecommendation(message.recommendation));
      }

      if (message.deliberation?.runId) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "ghost-button";
        button.textContent = message.kind === "orchestration"
          ? "Open blackboard run"
          : message.deliberation.status === "running" ? "Chamber running" : "Open in chamber";
        button.addEventListener("click", () => openRun(message.deliberation.runId));
        card.appendChild(button);
      }

      transcript.appendChild(card);
    }
    transcript.scrollTop = transcript.scrollHeight;
  }

  async function refreshCatalog() {
    const response = await fetch("/api/conversations");
    if (!response.ok) {
      apply({ type: "connection_lost", message: "The conversation list could not be loaded." });
      return;
    }
    const body = await response.json();
    apply({ type: "catalog", conversations: body.conversations });
  }

  async function createConversation() {
    const response = await fetch("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
      body: "{}"
    });
    const body = await response.json();
    if (!response.ok) {
      apply({ type: "send_failed", message: body.message ?? "Could not start a conversation.", draft: text.value });
      return;
    }
    apply({ type: "open", conversation: body });
    await refreshCatalog();
  }

  async function openConversation(conversationId) {
    const token = epoch;
    const response = await fetch(`/api/conversations/${conversationId}`);
    if (token !== epoch) return;
    if (!response.ok) {
      apply({ type: "connection_lost", message: "The conversation could not be loaded." });
      return;
    }
    apply({ type: "open", conversation: await response.json() });
  }

  async function sendMessage() {
    const draft = text.value.trim();
    if (!draft) return;
    const token = ++epoch;
    apply({ type: "sending", draft });
    try {
      let conversationId = view.activeId;
      if (!conversationId) {
        const created = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
          body: "{}"
        });
        const createdBody = await created.json();
        if (!created.ok) throw new Error(createdBody.message ?? "Could not start a conversation.");
        conversationId = createdBody.conversationId;
        apply({ type: "open", conversation: createdBody });
        apply({ type: "sending", draft });
      }

      const response = await fetch(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-COE-CSRF": "1" },
        body: JSON.stringify({ text: draft, mode: mode?.value || "mock" })
      });
      const body = await response.json();
      if (token !== epoch) return;
      if (!response.ok) throw new Error(body.message ?? "Could not send the message.");
      text.value = "";
      apply({ type: "turn", conversation: body.conversation, turn: body.turn });
      await refreshCatalog();
    } catch (error) {
      if (token !== epoch) return;
      text.value = draft;
      const message = error instanceof TypeError
        ? "Connection interrupted. The saved thread is unchanged."
        : error.message;
      apply({
        type: error instanceof TypeError ? "connection_lost" : "send_failed",
        message,
        draft
      });
    }
  }

  function syncPoll() {
    const running = view.deliberations.some((item) => item.status === "running")
      || (view.engineering ?? []).some((item) => item.status === "running")
      || (view.orchestrations ?? []).some((item) => item.status === "running");
    if (running && !poll) {
      poll = setInterval(() => {
        if (view.status === "sending" || !view.activeId) return;
        void openConversation(view.activeId);
      }, 2000);
    }
    if (!running && poll) {
      clearInterval(poll);
      poll = null;
    }
  }
}

function speakerFor(kind) {
  if (kind === "engineering") return "Forge";
  if (kind === "orchestration") return "Blackboard";
  if (kind === "deliberation" || kind === "interpretation") return "Chamber";
  if (kind === "error") return "Council";
  if (kind === "offer") return "Council";
  return "Council";
}

function renderRecommendation(recommendation) {
  const block = document.createElement("div");
  block.className = "recommendation";
  const heading = document.createElement("strong");
  heading.textContent = "Recommendation";
  block.appendChild(heading);
  for (const [label, value] of [
    ["Objective", recommendation.objective],
    ["Rationale", recommendation.rationale],
    ["Scope", recommendation.scope]
  ]) {
    const line = document.createElement("p");
    line.textContent = `${label}: ${value}`;
    block.appendChild(line);
  }
  if (recommendation.risks?.length) {
    const risks = document.createElement("p");
    risks.textContent = `Risks: ${recommendation.risks.join(" ")}`;
    block.appendChild(risks);
  }
  const note = document.createElement("p");
  note.textContent = "This is a recommendation. It does not change the repository.";
  block.appendChild(note);
  return block;
}
