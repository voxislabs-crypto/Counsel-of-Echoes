import type { CollaborationBlackboard } from "./collaborationFabricContracts.js";

export type ReceiptState = "provider_started" | "artifacts_persisted" | "verification_passed" | "completed" | "failed";
export type WorkerReceipt = {
  projectId: string; taskId: string; dispatchId: string; workerId: string; attempt: number;
  state: ReceiptState; providerId: "gpt" | "claude" | "grok" | null;
  artifacts: Array<{ contractId: string; artifactRef: string; sha256: string }>;
  reason: string | null; recordedAt: string; seq: number;
};
const transitions: Record<ReceiptState, ReceiptState[]> = {
  provider_started: ["artifacts_persisted", "failed"],
  artifacts_persisted: ["verification_passed", "failed"],
  verification_passed: ["completed", "failed"],
  completed: [], failed: []
};

export class ProjectWorkerReceiptStore {
  constructor(private readonly board: CollaborationBlackboard) {}

  async readDispatch(runId: string, dispatchId: string): Promise<WorkerReceipt[]> {
    const out: WorkerReceipt[] = [];
    let afterSeq = -1;
    while (true) {
      const page = await this.board.readEvents({ runId, afterSeq, limit: 1000 });
      for (const event of page.events) {
        if (event.type === "collaboration.project.worker.receipt.recorded") {
          const payload = event.payload as Omit<WorkerReceipt, "seq">;
          if (payload.dispatchId === dispatchId) out.push({ ...payload, seq: event.seq });
        }
      }
      if (!page.hasMore) return out;
      if (page.nextSeq === null || page.nextSeq <= afterSeq) throw Error("Worker receipt replay cursor did not advance.");
      afterSeq = page.nextSeq;
    }
  }

  async append(runId: string, receipt: Omit<WorkerReceipt, "seq">): Promise<{ receipt: WorkerReceipt; duplicate: boolean }> {
    const history = await this.readDispatch(runId, receipt.dispatchId);
    const previous = history.at(-1);
    if (previous) {
      if (previous.projectId !== receipt.projectId || previous.taskId !== receipt.taskId ||
          previous.workerId !== receipt.workerId || previous.attempt !== receipt.attempt ||
          previous.providerId !== receipt.providerId) throw Error("Dispatch receipt identity changed.");
      if (previous.state === receipt.state) {
        if (JSON.stringify({ artifacts: previous.artifacts, reason: previous.reason }) !==
            JSON.stringify({ artifacts: receipt.artifacts, reason: receipt.reason })) {
          throw Error("Duplicate receipt state conflicts with its committed content.");
        }
        return { receipt: previous, duplicate: true };
      }
      if (!transitions[previous.state].includes(receipt.state)) throw Error("Illegal receipt transition.");
    } else if (receipt.state !== "provider_started") {
      throw Error("Receipt must begin at provider_started.");
    }

    const headSeq = await this.readHeadSeq(runId);
    const appended = await this.board.append({
      runId,
      expectedLastSeq: headSeq,
      idempotencyKey: "project-worker:" + receipt.dispatchId + ":" + receipt.state,
      event: { type: "collaboration.project.worker.receipt.recorded", payload: { schemaVersion: 1, ...receipt } }
    });
    const committed = appended.event.payload as Omit<WorkerReceipt, "seq">;
    return { receipt: { ...committed, seq: appended.event.seq }, duplicate: appended.duplicate };
  }

  async begin(runId: string, receipt: Omit<WorkerReceipt, "seq" | "state" | "artifacts" | "reason">):
    Promise<"started" | "already_started" | "completed" | "failed"> {
    const history = await this.readDispatch(runId, receipt.dispatchId);
    const last = history.at(-1);
    if (last) {
      if (last.projectId !== receipt.projectId || last.taskId !== receipt.taskId ||
          last.workerId !== receipt.workerId || last.attempt !== receipt.attempt ||
          last.providerId !== receipt.providerId) throw Error("Dispatch identity mismatch.");
      if (last.state === "completed" || last.state === "failed") return last.state;
      return "already_started";
    }
    try {
      const started = await this.append(runId, { ...receipt, state: "provider_started", artifacts: [], reason: null });
      return started.duplicate ? "already_started" : "started";
    } catch (error) {
      // Two callers can both observe an empty journal. If the competing append
      // won the sequence race, replay the journal before deciding whether this
      // caller may invoke the provider.
      const replay = await this.readDispatch(runId, receipt.dispatchId);
      const committed = replay.at(-1);
      if (committed?.state === "provider_started" &&
          committed.projectId === receipt.projectId &&
          committed.taskId === receipt.taskId &&
          committed.workerId === receipt.workerId &&
          committed.attempt === receipt.attempt &&
          committed.providerId === receipt.providerId) {
        return "already_started";
      }
      throw error;
    }
  }

  private async readHeadSeq(runId: string): Promise<number> {
    let afterSeq = -1;
    while (true) {
      const page = await this.board.readEvents({ runId, afterSeq, limit: 1000 });
      if (!page.hasMore) return page.events.at(-1)?.seq ?? (page.cursor.seq === 0 ? -1 : page.cursor.seq);
      if (page.nextSeq === null || page.nextSeq <= afterSeq) throw Error("Run event head replay cursor did not advance.");
      afterSeq = page.nextSeq;
    }
  }
}
