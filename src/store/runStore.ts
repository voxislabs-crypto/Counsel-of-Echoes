import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import path from "node:path";
import {
  councilEventSchema,
  type CouncilEvent,
  type Critique,
  type Proposal,
  type RunRecord,
  type RunRequest,
  type RunStatus,
  type Synthesis
} from "../core/schemas.js";
import type { EvidenceBundle } from "../research/schemas.js";

export type RunStorePersistence = {
  writeAndSync: (filePath: string, content: string) => Promise<void>;
  replace: (source: string, destination: string) => Promise<void>;
  remove: (filePath: string) => Promise<void>;
};

export type AppendEventOptions = {
  idempotencyKey?: string;
  expectedLastSeq?: number;
};

export type AppendEventReceipt = {
  event: CouncilEvent;
  duplicate: boolean;
};

export type RunEventPage = {
  events: CouncilEvent[];
  headSeq: number;
  hasMore: boolean;
  nextAfterSeq: number | null;
};

export type SessionLifecycleEventType = "conversation.session.created" | "conversation.session.activity" | "conversation.session.expired";

export type SessionLifecycleEventInput = {
  sessionId: string;
  type: SessionLifecycleEventType;
  occurredAt: string;
  payload: {
    schemaVersion: 1;
    personalityId: number;
    createdAt: string;
    lastActivityAt: string;
    absoluteExpiresAt: string;
    expiredAt: string | null;
    expiryReason: "idle_timeout" | "absolute_lifetime" | null;
  };
};

export type SessionLifecycleEventRecord = SessionLifecycleEventInput & {
  eventId: string;
  seq: number;
};

export type SessionLifecycleEventReceipt = {
  event: SessionLifecycleEventRecord;
  duplicate: boolean;
};

const filePersistence: RunStorePersistence = {
  async writeAndSync(filePath, content) {
    const file = await open(filePath, "wx", 0o600);
    try {
      await file.writeFile(content, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
  },
  replace: rename,
  remove: unlink
};

type Mutation<T> = () => Promise<T>;

type SessionEventJournalRecord = { sessionId: string; events: SessionLifecycleEventRecord[]; idempotency: Record<string, string> };

export class RunStore {
  private readonly runs = new Map<string, RunRecord>();
  private readonly sessionEvents = new Map<string, SessionEventJournalRecord>();
  private readonly listeners = new Set<(event: CouncilEvent) => void>();
  private readonly sessionListeners = new Set<(event: SessionLifecycleEventRecord) => void>();
  private readonly mutationQueues = new Map<string, Promise<void>>();
  private readonly baseDir: string;

  constructor(
    baseDir = path.resolve(process.cwd(), "data", "runs"),
    private readonly persistence: RunStorePersistence = filePersistence
  ) {
    this.baseDir = baseDir;
  }

  async initialize(): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
    const entries = await readdir(this.baseDir, { withFileTypes: true });
    const records = entries
      .filter((entry) => entry.isFile() && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i.test(entry.name))
      .sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of records) {
      const runId = entry.name.slice(0, -5);
      if (this.runs.has(runId)) continue;
      try {
        const content = await readFile(path.join(this.baseDir, entry.name), "utf8");
        const parsed: unknown = JSON.parse(content);
        if (!isRunRecord(parsed, runId)) {
          process.emitWarning(`Ignoring invalid persisted Council run record: ${entry.name}`);
          continue;
        }
        this.runs.set(runId, parsed);
      } catch {
        process.emitWarning(`Ignoring unreadable persisted Council run record: ${entry.name}`);
      }
    }

    const sessionDir = path.join(this.baseDir, "session-events");
    await mkdir(sessionDir, { recursive: true });
    const sessionEntries = await readdir(sessionDir, { withFileTypes: true });
    for (const entry of sessionEntries.filter((item) => item.isFile() && /^[0-9a-f-]{36}\.json$/i.test(item.name))) {
      try {
        const parsed = JSON.parse(await readFile(path.join(sessionDir, entry.name), "utf8")) as SessionEventJournalRecord;
        if (!isSessionJournal(parsed, entry.name.slice(0, -5))) {
          process.emitWarning(`Ignoring invalid persisted session event journal: ${entry.name}`);
          continue;
        }
        this.sessionEvents.set(parsed.sessionId, parsed);
      } catch {
        process.emitWarning(`Ignoring unreadable session event journal: ${entry.name}`);
      }
    }
  }

  createRun(
    request: RunRequest,
    configurationSnapshot?: RunRecord["configurationSnapshot"]
  ): RunRecord {
    const runId = randomUUID();
    const now = new Date().toISOString();
    const record: RunRecord = {
      runId,
      request,
      ...(configurationSnapshot ? { configurationSnapshot } : {}),
      status: "pending",
      createdAt: now,
      updatedAt: now,
      events: [],
      proposals: [],
      critiques: [],
      eventIdempotency: {}
    };

    this.runs.set(runId, record);
    return record;
  }

  getRun(runId: string): RunRecord | undefined {
    return this.runs.get(runId);
  }

  async readRun(runId: string): Promise<RunRecord | undefined> {
    if (!isUuid(runId)) return undefined;

    const cached = this.runs.get(runId);
    if (cached) return cached;

    try {
      const content = await readFile(path.join(this.baseDir, `${runId}.json`), "utf8");
      const parsed = JSON.parse(content) as RunRecord;
      if (!isRunRecord(parsed, runId)) return undefined;
      this.runs.set(runId, parsed);
      return parsed;
    } catch {
      return undefined;
    }
  }

  async readEvents(
    runId: string,
    afterSeq = -1,
    limit = 100
  ): Promise<RunEventPage | undefined> {
    if (!Number.isInteger(afterSeq) || afterSeq < -1) {
      throw new Error("Event replay cursor must be an integer greater than or equal to -1.");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new Error("Event replay page size must be between 1 and 1000.");
    }

    const record = await this.readRun(runId);
    if (!record) return undefined;

    const available = record.events.filter((event) => event.seq > afterSeq);
    const events = available.slice(0, limit);
    return {
      events,
      headSeq: record.events.at(-1)?.seq ?? -1,
      hasMore: available.length > events.length,
      nextAfterSeq: events.at(-1)?.seq ?? null
    };
  }

  async appendSessionEventWithReceipt(
    input: SessionLifecycleEventInput,
    options: { idempotencyKey?: string } = {}
  ): Promise<SessionLifecycleEventReceipt> {
    validateSessionEventInput(input);
    const idempotencyKey = normalizeIdempotencyKey(options.idempotencyKey);
    return this.enqueueMutation(`session:${input.sessionId}`, async () => {
      const current = this.sessionEvents.get(input.sessionId) ?? {
        sessionId: input.sessionId,
        events: [],
        idempotency: {}
      };
      const digest = createHash("sha256").update(canonicalJson({
        type: input.type,
        occurredAt: input.occurredAt,
        payload: input.payload
      })).digest("hex");
      if (idempotencyKey) {
        const existingDigest = current.idempotency[idempotencyKey];
        if (existingDigest) {
          if (existingDigest !== digest) throw new Error("Session event idempotency key was reused with different content.");
          const existing = current.events.find((event) => event.type === input.type &&
            event.occurredAt === input.occurredAt &&
            createHash("sha256").update(canonicalJson({ type: event.type, occurredAt: event.occurredAt, payload: event.payload })).digest("hex") === digest);
          if (!existing) throw new Error("Session event idempotency receipt references a missing event.");
          return { event: existing, duplicate: true };
        }
      }
      const lastEvent = current.events.at(-1);
      if (!lastEvent && input.type !== "conversation.session.created") {
        throw new Error("A session journal must begin with conversation.session.created.");
      }
      if (lastEvent?.type === "conversation.session.expired") {
        throw new Error("An expired session cannot accept additional lifecycle events.");
      }
      if (lastEvent && input.type === "conversation.session.created") {
        throw new Error("A session journal can contain only one creation event.");
      }

      const event: SessionLifecycleEventRecord = {
        ...input,
        eventId: randomUUID(),
        seq: current.events.length
      };
      const next: SessionEventJournalRecord = {
        sessionId: current.sessionId,
        events: [...current.events, event],
        idempotency: {
          ...current.idempotency,
          ...(idempotencyKey ? { [idempotencyKey]: digest } : {})
        }
      };
      const directory = path.join(this.baseDir, "session-events");
      await mkdir(directory, { recursive: true });
      const target = path.join(directory, `${input.sessionId}.json`);
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
      let replaced = false;
      try {
        await this.persistence.writeAndSync(temporary, JSON.stringify(next, null, 2));
        await this.persistence.replace(temporary, target);
        replaced = true;
      } catch (error) {
        throw new Error(`Session ${input.sessionId} event could not be persisted.`, { cause: error });
      } finally {
        if (!replaced) {
          try { await this.persistence.remove(temporary); } catch { /* no temporary file remains */ }
        }
      }
      this.sessionEvents.set(input.sessionId, next);
      for (const listener of [...this.sessionListeners]) {
        try { listener(event); } catch { process.emitWarning("A session event subscriber threw after commit."); }
      }
      return { event, duplicate: false };
    });
  }

  async appendSessionEvent(input: SessionLifecycleEventInput, options: { idempotencyKey?: string } = {}): Promise<SessionLifecycleEventRecord> {
    return (await this.appendSessionEventWithReceipt(input, options)).event;
  }

  readSessionEvents(sessionId: string, afterSeq = -1, limit = 100): {
    events: SessionLifecycleEventRecord[];
    headSeq: number;
    hasMore: boolean;
    nextAfterSeq: number | null;
  } | undefined {
    if (!isUuid(sessionId)) return undefined;
    if (!Number.isInteger(afterSeq) || afterSeq < -1) throw new Error("Session event cursor must be an integer greater than or equal to -1.");
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("Session event page size must be between 1 and 1000.");
    const record = this.sessionEvents.get(sessionId);
    if (!record) return { events: [], headSeq: -1, hasMore: false, nextAfterSeq: null };
    const available = record.events.filter((event) => event.seq > afterSeq);
    const events = available.slice(0, limit);
    return {
      events,
      headSeq: record.events.at(-1)?.seq ?? -1,
      hasMore: available.length > events.length,
      nextAfterSeq: events.at(-1)?.seq ?? null
    };
  }

  subscribeSessionEvents(listener: (event: SessionLifecycleEventRecord) => void): () => void {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }

  listRuns(): RunRecord[] {
    return [...this.runs.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  subscribe(listener: (event: CouncilEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async setEvidence(runId: string, evidence: EvidenceBundle): Promise<void> {
    return this.enqueueMutation(runId, async () => {
      const current = this.requireRun(runId);
      const next = cloneRunRecord(current);
      next.evidence = evidence;
      next.updatedAt = new Date().toISOString();
      await this.persist(next);
      Object.assign(current, next);
    });
  }

  async setStatus(runId: string, status: RunStatus, error?: string): Promise<void> {
    return this.enqueueMutation(runId, async () => {
      const current = this.requireRun(runId);
      const next = cloneRunRecord(current);
      next.status = status;
      next.error = error;
      next.updatedAt = new Date().toISOString();
      await this.persist(next);
      Object.assign(current, next);
    });
  }

  async appendEvent(
    runId: string,
    event: Omit<CouncilEvent, "eventId" | "seq" | "ts" | "runId"> & { runId?: string }
  ): Promise<CouncilEvent> {
    const receipt = await this.appendEventWithReceipt(runId, event);
    return receipt.event;
  }

  async appendEventWithReceipt(
    runId: string,
    event: Omit<CouncilEvent, "eventId" | "seq" | "ts" | "runId"> & { runId?: string },
    options: AppendEventOptions = {}
  ): Promise<AppendEventReceipt> {
    return this.enqueueMutation(runId, async () => {
      const current = this.runs.get(runId) ?? await this.readRun(runId);
      if (!current) throw new Error(`Unknown run: ${runId}`);
      if (event.runId && event.runId !== runId) {
        throw new Error("Event runId does not match the target run.");
      }

      const idempotencyKey = normalizeIdempotencyKey(options.idempotencyKey);
      const digest = eventDigest(event);
      if (idempotencyKey) {
        const existing = current.eventIdempotency?.[idempotencyKey];
        if (existing) {
          if (existing.digest !== digest) {
            throw new Error("Idempotency key was already used for a different event.");
          }
          const existingEvent = current.events.find((candidate) => candidate.eventId === existing.eventId);
          if (!existingEvent) {
            throw new Error("Run event idempotency receipt references a missing event.");
          }
          return { event: existingEvent, duplicate: true };
        }
      }

      const lastSeq = current.events.at(-1)?.seq ?? -1;
      if (options.expectedLastSeq !== undefined) {
        if (!Number.isInteger(options.expectedLastSeq) || options.expectedLastSeq < -1) {
          throw new Error("Expected event sequence must be an integer greater than or equal to -1.");
        }
        if (options.expectedLastSeq !== lastSeq) {
          throw new Error(`Run event sequence conflict: expected ${options.expectedLastSeq}, current head is ${lastSeq}.`);
        }
      }

      const next = cloneRunRecord(current);
      const fullEvent = councilEventSchema.parse({
        ...event,
        eventId: randomUUID(),
        runId,
        seq: lastSeq + 1,
        ts: new Date().toISOString()
      });

      next.events.push(fullEvent);
      next.updatedAt = fullEvent.ts;

      if (fullEvent.type === "proposal.completed") {
        next.proposals.push(fullEvent.payload.proposal as Proposal);
      }
      if (fullEvent.type === "critique.completed") {
        next.critiques.push(fullEvent.payload.critique as Critique);
      }
      if (fullEvent.type === "synthesis.completed") {
        next.synthesis = fullEvent.payload.synthesis as Synthesis;
      }
      if (idempotencyKey) {
        next.eventIdempotency ??= {};
        next.eventIdempotency[idempotencyKey] = {
          digest,
          eventId: fullEvent.eventId,
          seq: fullEvent.seq
        };
      }

      // Commit the durable record before publishing a notification or changing cached state.
      await this.persist(next);
      Object.assign(current, next);

      for (const listener of [...this.listeners]) {
        try {
          listener(fullEvent);
        } catch {
          process.emitWarning("A RunStore event subscriber threw after the event was committed.");
        }
      }

      return { event: fullEvent, duplicate: false };
    });
  }

  private requireRun(runId: string): RunRecord {
    const record = this.runs.get(runId);
    if (!record) throw new Error(`Unknown run: ${runId}`);
    return record;
  }

  private enqueueMutation<T>(runId: string, mutation: Mutation<T>): Promise<T> {
    const previous = this.mutationQueues.get(runId) ?? Promise.resolve();
    const operation = previous.then(mutation);
    const settled = operation.then(() => undefined, () => undefined);
    this.mutationQueues.set(runId, settled);

    void settled.then(() => {
      if (this.mutationQueues.get(runId) === settled) {
        this.mutationQueues.delete(runId);
      }
    });

    return operation;
  }

  private async persist(record: RunRecord): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
    const target = path.join(this.baseDir, `${record.runId}.json`);
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    let replaced = false;

    try {
      await this.persistence.writeAndSync(temporary, JSON.stringify(record, null, 2));
      await this.persistence.replace(temporary, target);
      replaced = true;
    } catch (error) {
      throw new Error(`Run ${record.runId} could not be persisted.`, { cause: error });
    } finally {
      if (!replaced) {
        try {
          await this.persistence.remove(temporary);
        } catch {
          // The temporary file may not exist or may already have been removed.
        }
      }
    }
  }
}

function cloneRunRecord(record: RunRecord): RunRecord {
  return {
    ...record,
    events: [...record.events],
    proposals: [...record.proposals],
    critiques: [...record.critiques],
    ...(record.eventIdempotency
      ? { eventIdempotency: { ...record.eventIdempotency } }
      : { eventIdempotency: {} })
  };
}

function eventDigest(event: Omit<CouncilEvent, "eventId" | "seq" | "ts" | "runId"> & { runId?: string }): string {
  const canonical = canonicalJson({
    type: event.type,
    agentId: event.agentId ?? null,
    payload: event.payload
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(",")}}`;
}

function normalizeIdempotencyKey(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const key = value.trim();
  if (!key || key.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new Error("Idempotency key must be 1-200 safe characters.");
  }
  return key;
}

function validateSessionEventInput(input: SessionLifecycleEventInput): void {
  if (!isUuid(input.sessionId)) throw new Error("Session lifecycle event requires a UUID sessionId.");
  if (input.type !== "conversation.session.created" && input.type !== "conversation.session.activity" && input.type !== "conversation.session.expired") {
    throw new Error("Unsupported session lifecycle event type.");
  }
  if (!Number.isInteger(input.payload?.personalityId) || input.payload.personalityId <= 0) {
    throw new Error("Session lifecycle event requires a positive personalityId.");
  }
  for (const [label, value] of [
    ["occurredAt", input.occurredAt],
    ["createdAt", input.payload.createdAt],
    ["lastActivityAt", input.payload.lastActivityAt],
    ["absoluteExpiresAt", input.payload.absoluteExpiresAt]
  ] as const) {
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
      throw new Error(`Session lifecycle event ${label} must be a valid timestamp.`);
    }
  }
  if (input.type !== "conversation.session.expired" &&
      (input.payload.expiredAt !== null || input.payload.expiryReason !== null)) {
    throw new Error("Session creation event cannot contain expiry details.");
  }
  if (input.type === "conversation.session.expired" &&
      (!input.payload.expiredAt || !Number.isFinite(Date.parse(input.payload.expiredAt)) ||
       (input.payload.expiryReason !== "idle_timeout" && input.payload.expiryReason !== "absolute_lifetime"))) {
    throw new Error("Session expiry event requires a valid expiry time and reason.");
  }
}

function isSessionJournal(value: unknown, sessionId: string): value is SessionEventJournalRecord {
  if (!isUuid(sessionId) || !value || typeof value !== "object") return false;
  const record = value as Partial<SessionEventJournalRecord>;
  if (record.sessionId !== sessionId || !Array.isArray(record.events) ||
      !record.idempotency || typeof record.idempotency !== "object" || Array.isArray(record.idempotency)) return false;
  try {
    for (const [index, event] of record.events.entries()) {
      validateSessionEventInput(event);
      if (event.sessionId !== sessionId || event.seq !== index ||
          typeof event.eventId !== "string" || !event.eventId.trim()) return false;
      if ((index === 0 && event.type !== "conversation.session.created") ||
          (index > 0 && event.type === "conversation.session.created") ||
          (index > 0 && record.events[index - 1]?.type === "conversation.session.expired")) return false;
    }
    return Object.values(record.idempotency).every((digest) => typeof digest === "string" && /^[a-f0-9]{64}$/i.test(digest));
  } catch {
    return false;
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function isRunRecord(value: unknown, runId: string): value is RunRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<RunRecord>;
  if (record.runId !== runId || !record.request || !Array.isArray(record.events) ||
      !Array.isArray(record.proposals) || !Array.isArray(record.critiques)) {
    return false;
  }
  try {
    for (const [index, event] of record.events.entries()) {
      const parsed = councilEventSchema.parse(event);
      if (parsed.runId !== runId || parsed.seq !== index) return false;
    }
    if (record.eventIdempotency !== undefined &&
        (!record.eventIdempotency || typeof record.eventIdempotency !== "object" || Array.isArray(record.eventIdempotency))) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
