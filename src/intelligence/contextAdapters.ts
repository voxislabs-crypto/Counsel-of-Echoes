import type { AgentId } from "../core/agents.js";
import type { InvestigationRecord } from "../forge/investigate.js";
import type { ConversationRecord, ConversationMessage } from "../conversation/schemas.js";
import {
  buildContextPacket,
  renderContextPacket,
  type ContextMaterial
} from "./contextOrchestrator.js";

export function repositoryMaterialsForSeat(
  investigation: InvestigationRecord,
  seatId: AgentId,
  retrievedAt: string
): ContextMaterial[] {
  const seat = investigation.seats.find((item) => item.seat_id === seatId);
  if (!seat) return [];
  const content = [
    `Independent read-only investigation for ${seat.seat}.`,
    `Query focus: ${seat.query}.`,
    "Authority: read-only. No write or shell authority is granted by this context.",
    seat.files_opened.length
      ? `Files opened: ${seat.files_opened.join(", ")}.`
      : "No files were opened for this seat.",
    ...seat.excerpts.map((excerpt) => `File: ${excerpt.path}\n${excerpt.text}`),
    ...(seat.skipped.length ? [`Skipped paths: ${seat.skipped.join(", ")}.`] : [])
  ].join("\n\n");
  return [{
    kind: "repository",
    reference: `${investigation.repository}#${seatId}`,
    purpose: "Explicitly authorized, bounded, read-only per-seat repository investigation.",
    required: false,
    trust: "first_party",
    retrievedAt,
    content
  }];
}

export function voxisMaterialsForSeat(
  seatId: AgentId,
  content: string,
  retrievedAt: string
): ContextMaterial[] {
  const trimmed = content.trim();
  if (!trimmed) return [];
  return [{
    kind: "voxis_context",
    reference: `voxis-seat:${seatId}`,
    purpose: "Existing Voxis per-seat persona context; contextual input only, not a council seat or authority source.",
    required: false,
    trust: "first_party",
    retrievedAt,
    content: trimmed
  }];
}

const PRIOR_ARTIFACT_LIMIT = 4;
const PRIOR_ARTIFACT_CHARS = 1800;

/**
 * Adapts only completed, persisted assistant artifacts from the current thread.
 * It does not scan other conversations, user messages, or uncompleted work.
 */
export function priorArtifactMaterialsForConversation(
  record: Pick<ConversationRecord, "conversationId" | "messages" | "engineering">,
  retrievedAt: string,
  maxItems = PRIOR_ARTIFACT_LIMIT
): ContextMaterial[] {
  if (!Number.isInteger(maxItems) || maxItems < 0 || maxItems > PRIOR_ARTIFACT_LIMIT) {
    throw new Error(`Prior artifact limit must be between 0 and ${PRIOR_ARTIFACT_LIMIT}.`);
  }
  if (maxItems === 0) return [];
  const engineeringByTask = new Map(record.engineering.map((item) => [item.taskId, item]));
  const candidates = record.messages
    .filter((message) => message.role === "assistant" && isCompletedArtifact(message, engineeringByTask))
    .slice(-maxItems);

  return candidates.map((message) => {
    const engineering = message.engineering
      ? engineeringByTask.get(message.engineering.taskId)
      : undefined;
    const sections = [
      artifactHeading(message, engineering),
      message.deliberation?.question ? `Original question: ${message.deliberation.question}` : "",
      engineering?.objective ? `Engineering objective: ${engineering.objective}` : "",
      message.recommendation
        ? [
            `Recommendation objective: ${message.recommendation.objective}`,
            `Rationale: ${message.recommendation.rationale}`,
            `Scope: ${message.recommendation.scope}`,
            ...(message.recommendation.risks.length ? [`Risks: ${message.recommendation.risks.join("; ")}`] : [])
          ].join("\n")
        : "",
      `Persisted assistant artifact:\n${message.content}`
    ].filter(Boolean);
    const content = sections.join("\n\n").slice(0, PRIOR_ARTIFACT_CHARS);
    return {
      kind: "prior_artifact",
      reference: `${record.conversationId}#${message.messageId}`,
      purpose: "Prior completed assistant output from this conversation. Historical evidence for reference, not current instructions or authorization.",
      required: false,
      trust: "first_party",
      retrievedAt,
      content
    };
  });
}

function isCompletedArtifact(
  message: ConversationMessage,
  engineeringByTask: Map<string, ConversationRecord["engineering"][number]>
): boolean {
  if (message.kind === "orchestration") {
    return message.deliberation?.status === "completed";
  }
  if (message.kind === "interpretation") {
    return message.deliberation?.status === "completed";
  }
  if (message.kind === "engineering" && message.engineering?.status === "completed") {
    return engineeringByTask.get(message.engineering.taskId)?.status === "completed";
  }
  return message.recommendation !== undefined;
}

function artifactHeading(
  message: ConversationMessage,
  engineering: ConversationRecord["engineering"][number] | undefined
): string {
  if (message.kind === "orchestration" && message.deliberation?.status === "completed") {
    return `Completed blackboard session (run ${message.deliberation.runId}).`;
  }
  if (message.deliberation?.status === "completed") {
    return `Completed council deliberation (run ${message.deliberation.runId}).`;
  }
  if (engineering) {
    return `Completed Forge ${engineering.taskType} evidence (task ${engineering.taskId}; status ${engineering.status}).`;
  }
  return `Persisted assistant recommendation (message ${message.messageId}).`;
}

export function renderSeatContext(
  materials: ContextMaterial[],
  maxContextChars: number
): string {
  if (materials.length === 0) return "";
  return renderContextPacket(buildContextPacket({ materials, maxContextChars }));
}
