export function initialConversationView() {
  return {
    conversations: [],
    activeId: null,
    title: "",
    transcript: [],
    deliberations: [],
    engineering: [],
    orchestrations: [],
    pending: false,
    status: "idle",
    statusText: "Ask the council something. The chamber stays closed until you ask for it.",
    error: null,
    draft: ""
  };
}

export function reduceConversation(state, action) {
  switch (action.type) {
    case "catalog":
      return { ...state, conversations: action.conversations ?? [] };
    case "open":
      return {
        ...state,
        ...viewFrom(action.conversation),
        error: null,
        draft: state.draft
      };
    case "sending":
      return {
        ...state,
        status: "sending",
        statusText: "Council is replying.",
        error: null,
        draft: action.draft ?? state.draft
      };
    case "turn":
      return {
        ...state,
        ...viewFrom(action.conversation, action.turn),
        draft: ""
      };
    case "send_failed":
      return {
        ...state,
        status: "failed",
        statusText: action.message,
        error: action.message,
        draft: action.draft ?? state.draft,
        transcript: state.transcript
      };
    case "connection_lost":
      return {
        ...state,
        status: "failed",
        statusText: "Connection interrupted. The saved thread is unchanged.",
        error: action.message ?? "connection interrupted",
        transcript: state.transcript
      };
    default:
      return state;
  }
}

export function transcriptLines(state) {
  return state.transcript.map((message) => ({
    seq: message.seq,
    role: message.role,
    kind: message.kind,
    runId: message.deliberation?.runId ?? null,
    runStatus: message.deliberation?.status ?? null
  }));
}

function viewFrom(conversation, turn) {
  const transcript = conversation.messages ?? [];
  const deliberations = conversation.deliberations ?? [];
  const engineering = conversation.engineering ?? [];
  const orchestrations = conversation.orchestrations ?? [];
  const status = viewStatus(conversation, turn);
  return {
    activeId: conversation.conversationId,
    title: conversation.title,
    transcript,
    deliberations,
    engineering,
    orchestrations,
    pending: Boolean(conversation.pendingDeliberation),
    status,
    statusText: viewStatusText(conversation, status),
    error: status === "failed" ? viewStatusText(conversation, status) : null
  };
}

function viewStatus(conversation, turn) {
  const deliberations = conversation.deliberations ?? [];
  if (turn?.status === "deliberating" || deliberations.some((item) => item.status === "running")) {
    return "deliberating";
  }
  if ((conversation.engineering ?? []).some((item) => item.status === "running")) {
    return "engineering";
  }

  const last = conversation.messages?.at(-1);
  if (last?.role === "user") return "incomplete";
  if (turn?.status === "failed" || last?.kind === "error") return "failed";
  return "idle";
}

function viewStatusText(conversation, status) {
  if (status === "deliberating") return "The chamber is deliberating. The thread stays open.";
  if (status === "engineering") return "Forge is working. The result comes back as evidence. The chamber has not decided.";
  if (status === "incomplete") return "The last message has no reply yet. Send again to retry.";
  if (status === "failed") {
    return conversation.messages?.at(-1)?.kind === "error"
      ? conversation.messages.at(-1).content
      : "The last reply failed. You can send again.";
  }
  if (conversation.pendingDeliberation?.kind === "blackboard") {
    return "The seats can coordinate on the blackboard if you confirm. Nothing is running.";
  }
  if (conversation.pendingDeliberation) return "The chamber is available if you confirm. Nothing is running.";
  if (conversation.messages?.at(-1)?.kind === "orchestration") {
    return "The blackboard session is in the thread. Forge was not invoked.";
  }
  return "The thread is open.";
}
