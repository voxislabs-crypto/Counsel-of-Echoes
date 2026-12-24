import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  conversationRecordSchema,
  type ConversationRecord,
  type ConversationSummary
} from "./schemas.js";

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type StoreOptions = {
  now?: () => string;
  createId?: () => string;
  writer?: (target: string, contents: string) => Promise<void>;
};

export class ConversationStore {
  private readonly records = new Map<string, ConversationRecord>();
  private readonly byRun = new Map<string, string>();
  private readonly now: () => string;
  private readonly createId: () => string;
  private readonly writer: (target: string, contents: string) => Promise<void>;

  constructor(
    private readonly baseDir = path.resolve(process.cwd(), "data", "conversations"),
    options: StoreOptions = {}
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.createId = options.createId ?? randomUUID;
    this.writer = options.writer ?? writeAtomic;
  }

  async initialize(): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
    const entries = await readdir(this.baseDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const conversationId = path.basename(entry.name, ".json");
      if (!CONVERSATION_ID.test(conversationId)) continue;

      try {
        const content = await readFile(path.join(this.baseDir, entry.name), "utf8");
        const parsed = conversationRecordSchema.parse(JSON.parse(content));
        if (parsed.conversationId !== conversationId) continue;
        this.records.set(parsed.conversationId, parsed);
        this.indexRuns(parsed);
      } catch (error) {
        console.error(`skipped unreadable conversation ${entry.name}`, error);
      }
    }
  }

  async create(metadata: Record<string, string> = {}): Promise<ConversationRecord> {
    const timestamp = this.now();
    const conversationId = this.createId();
    const record: ConversationRecord = {
      schemaVersion: 1,
      conversationId,
      title: "New conversation",
      createdAt: timestamp,
      updatedAt: timestamp,
      metadata,
      summary: "",
      summaryThroughSeq: null,
      pendingDeliberation: null,
      messages: [],
      deliberations: [],
      engineering: [],
      orchestrations: [],
      events: [{
        eventId: this.createId(),
        seq: 0,
        ts: timestamp,
        type: "conversation.created",
        payload: {}
      }]
    };

    return this.commit(record);
  }

  get(conversationId: string): ConversationRecord | undefined {
    if (!CONVERSATION_ID.test(conversationId)) return undefined;
    const record = this.records.get(conversationId);
    return record ? structuredClone(record) : undefined;
  }

  list(): ConversationSummary[] {
    return [...this.records.values()]
      .map((record) => ({
        conversationId: record.conversationId,
        title: record.title,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        messageCount: record.messages.length,
        running: record.deliberations.filter((item) => item.status === "running").length
          + record.orchestrations.filter((item) => item.status === "running").length
      }))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  conversationIdForRun(runId: string): string | undefined {
    return this.byRun.get(runId);
  }

  async commit(record: ConversationRecord): Promise<ConversationRecord> {
    const parsed = conversationRecordSchema.parse(record);
    const target = path.join(this.baseDir, `${parsed.conversationId}.json`);
    await this.writer(target, JSON.stringify(parsed, null, 2));
    this.records.set(parsed.conversationId, parsed);
    this.indexRuns(parsed);
    return structuredClone(parsed);
  }

  private indexRuns(record: ConversationRecord): void {
    for (const deliberation of record.deliberations) {
      this.byRun.set(deliberation.runId, record.conversationId);
    }
  }
}

export async function writeAtomic(target: string, contents: string): Promise<void> {
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, contents, "utf8");

  try {
    await rename(temporary, target);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (code !== "EEXIST" && code !== "EPERM") {
      await rm(temporary, { force: true });
      throw error;
    }

    await rm(target, { force: true });
    await rename(temporary, target);
  }
}
