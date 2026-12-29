import { initialConversationView, reduceConversation } from "./conversationState.js";

export function mountConversation({ openRun, providerMode, onDeliberation }) {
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
  let streamingText = "";
  let streamingTarget = "";
  let typewriterTimer = null;
  let singleProviderMode = providerMode ?? "mock";

  newer?.addEventListener("click", () => {
    void createConversation();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void sendMessage();
  });

  text.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!send.disabled) void sendMessage();
    }
  });

  if (providerMode) singleProviderMode = providerMode;
  void refreshCatalog();
  render();

  return {
    setProviderMode(next) {
      if (next) singleProviderMode = next;
    },
    openConversation(conversationId) {
      return openConversation(conversationId);
    }
  };

  function apply(action) {
    view = reduceConversation(view, action);
    render();
    syncPoll();
  }

  function render() {
    if (title) title.textContent = view.activeId ? (view.title || "Thread") : "The Counsil is ready.";
    if (status) status.textContent = view.statusText;
    send.disabled = view.status === "sending";
    send.textContent = view.status === "sending" ? "Replying..." : "Send";
    if (text.value !== view.draft && document.activeElement !== text) text.value = view.draft;
    renderCatalog();
    renderTranscript();
    const running = (view.deliberations ?? []).find((item) => item.status === "running");
    if (running?.runId) onDeliberation?.(running.runId, running.question);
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
      const empty = document.createElement("div");
      empty.className = "empty-ready";
      const mark = document.createElement("div");
      mark.className = "empty-mark";
      mark.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M32 10c8 8 8 14 0 22-8-8-8-14 0-22Z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M22 28c6 2 14 2 20 0 2 8-2 16-10 20-8-4-12-12-10-20Z" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
      const heading = document.createElement("strong");
      heading.textContent = "The Counsil is ready.";
      const copy = document.createElement("p");
      copy.className = "status-line";
      copy.textContent = "Ask a question, propose an idea, or request analysis to begin.";
      empty.append(mark, heading, copy);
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
    if (streamingText) {
      const live = document.createElement("article");
      live.className = "message assistant chat streaming";
      const speaker = document.createElement("strong");
      speaker.textContent = "Counsil";
      const body = document.createElement("p");
      body.textContent = streamingText;
      live.append(speaker, body);
      transcript.appendChild(live);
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
        headers: { "Content-Type": "application/json", "X-COE-CSRF": "1", "Accept": "text/event-stream" },
        body: JSON.stringify({ text: draft, ...(mode?.value === "single" && singleProviderMode !== "mock" ? { mode: singleProviderMode } : {}) })
      });
      if (!response.ok || !response.body) {
        const failure = await response.json().catch(() => ({}));
        throw new Error(failure.message ?? "Could not start the streaming response.");
      }
      streamingText = "";
      streamingTarget = "";
      stopTypewriter();
      renderTranscript();
      let completed = null;
      let streamError = null;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const handleEvent = (raw) => {
        const lines = raw.split(/\r?\n/);
        const eventName = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
        if (!data) return;
        const payload = JSON.parse(data);
        if (eventName === "token") {
          streamingTarget += payload.token ?? "";
          startTypewriter();
        } else if (eventName === "complete") completed = payload;
        else if (eventName === "error") streamError = payload.message ?? "The response failed.";
      };
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        for (const raw of events) handleEvent(raw);
        if (done) break;
      }
      if (buffer.trim()) handleEvent(buffer);
      await drainTypewriter(token);
      streamingText = "";
      streamingTarget = "";
      stopTypewriter();
      if (token !== epoch) return;
      if (streamError) throw new Error(streamError);
      if (!completed) throw new Error("The response stream ended before completion was saved.");
      text.value = "";
      apply({ type: "turn", conversation: completed.conversation, turn: completed.turn });
      await refreshCatalog();
    } catch (error) {
      if (token !== epoch) return;
      streamingText = "";
      streamingTarget = "";
      stopTypewriter();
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

  function startTypewriter() {
    if (typewriterTimer) return;
    typewriterTimer = setInterval(() => {
      if (streamingText.length >= streamingTarget.length) {
        stopTypewriter();
        return;
      }
      // Reveal one character per tick. Provider chunks remain intact on the
      // wire; this is purely a presentation cadence for the live transcript.
      streamingText += streamingTarget.slice(streamingText.length, streamingText.length + 1);
      renderTranscript();
    }, 22);
  }

  function stopTypewriter() {
    if (typewriterTimer) clearInterval(typewriterTimer);
    typewriterTimer = null;
  }

  async function drainTypewriter(token) {
    while (token === epoch && streamingText.length < streamingTarget.length) {
      startTypewriter();
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    stopTypewriter();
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
  if (kind === "error") return "Counsil";
  if (kind === "offer") return "Counsil";
  return "Counsil";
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
