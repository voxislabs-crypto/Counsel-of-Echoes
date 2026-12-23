import type { AgentId } from "../core/agents.js";
import type { CouncilEvent } from "../core/schemas.js";
import { RunStore } from "../store/runStore.js";

export async function appendCursorStamped(
  store: RunStore,
  runId: string,
  event: {
    type: CouncilEvent["type"];
    payload: Record<string, unknown>;
    agentId?: AgentId;
  }
): Promise<CouncilEvent> {
  const page = await store.readEvents(runId, -1, 1);
  if (!page) throw new Error(`Unknown run: ${runId}`);
  const seq = page.headSeq + 1;
  const payload = structuredClone(event.payload);
  if (event.type === "collaboration.negotiation.thread.opened" && isRecord(payload.thread)) {
    payload.thread.lastEventSeq = seq;
  }
  if (event.type === "collaboration.negotiation.action.applied" && isRecord(payload.nextThread)) {
    payload.nextThread.lastEventSeq = seq;
  }
  const receipt = await store.appendEventWithReceipt(runId, {
    type: event.type,
    payload,
    ...(event.agentId ? { agentId: event.agentId } : {})
  }, { expectedLastSeq: page.headSeq });
  return receipt.event;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
