import type { ConversationMessage, ConversationRecord } from "./schemas.js";

export const RECENT_MESSAGE_LIMIT = 8;
export const FOLD_CHAR_LIMIT = 1200;
export const MODEL_MESSAGE_CHAR_LIMIT = 2000;

export type ContextTurn = {
  role: "user" | "assistant";
  content: string;
};

export type PreparedContext = {
  summary: string;
  summaryThroughSeq: number | null;
  recent: ConversationMessage[];
  folded: ConversationMessage[];
  trimmed: number;
};

export function prepareContext(
  record: Pick<ConversationRecord, "messages" | "summary" | "summaryThroughSeq">,
  recentLimit = RECENT_MESSAGE_LIMIT
): PreparedContext {
  const split = splitRecent(record.messages, recentLimit);
  const folded = split.older.filter((message) => (
    record.summaryThroughSeq === null || message.seq > record.summaryThroughSeq
  ));
  const summary = folded.length > 0 ? foldSummary(record.summary, folded) : record.summary;
  const summaryThroughSeq = folded.length > 0
    ? folded[folded.length - 1].seq
    : record.summaryThroughSeq;
  let trimmed = 0;
  const recent = split.recent.map((message) => {
    const content = forModel(message.content);
    if (content !== message.content) trimmed += 1;
    return { ...message, content };
  });

  return { summary, summaryThroughSeq, recent, folded, trimmed };
}

export function foldSummary(existing: string, messages: ConversationMessage[]): string {
  const lines = messages.map((message) => {
    const speaker = message.role === "user" ? "User" : "Council";
    const text = message.content.replace(/\s+/g, " ").trim().slice(0, 240);
    return `${speaker}: ${text}`;
  });
  const combined = [existing.trim(), ...lines].filter(Boolean).join("\n");
  if (combined.length <= FOLD_CHAR_LIMIT) return combined;
  return combined.slice(combined.length - FOLD_CHAR_LIMIT);
}

export function toContextTurns(messages: ConversationMessage[]): ContextTurn[] {
  return coalesceTurns(messages.map((message) => ({
    role: message.role,
    content: message.content
  })));
}

export function coalesceTurns(messages: ContextTurn[]): ContextTurn[] {
  const turns: ContextTurn[] = [];

  for (const message of messages) {
    const content = message.content.trim();
    if (!content) continue;
    const last = turns.at(-1);
    if (last && last.role === message.role) {
      last.content = `${last.content}\n\n${content}`;
    } else {
      turns.push({ role: message.role, content });
    }
  }

  if (turns[0]?.role === "assistant") {
    turns.unshift({ role: "user", content: "Continue the conversation." });
  }

  return turns;
}

function splitRecent(messages: ConversationMessage[], recentLimit: number): {
  older: ConversationMessage[];
  recent: ConversationMessage[];
} {
  if (messages.length <= recentLimit) {
    return { older: [], recent: messages };
  }

  let start = messages.length - recentLimit;
  if (messages[start]?.role === "assistant" && start < messages.length - 1) {
    start += 1;
  }

  return {
    older: messages.slice(0, start),
    recent: messages.slice(start)
  };
}

function forModel(content: string): string {
  if (content.length <= MODEL_MESSAGE_CHAR_LIMIT) return content;
  return `…${content.slice(content.length - MODEL_MESSAGE_CHAR_LIMIT)}`;
}
