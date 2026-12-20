import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ArtifactManifest } from "./collaborationSchemas.js";

const id = z.string().trim().min(8).max(160);
const text = z.string().trim().min(1).max(4000);
const relativePath = z.string().trim().min(1).max(500)
  .refine((value) => !value.startsWith("/") && !/^[A-Za-z]:/.test(value)
    && !value.split(/[\\/]/).includes(".."), "Path must be repository-relative and traversal-free.");
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/i);

export const improvementRelationshipSchema = z.enum(["objective_related", "adjacent", "independent"]);
export const improvementCategorySchema = z.enum([
  "functionality", "architecture", "performance", "security", "reliability",
  "maintainability", "testing", "documentation", "usability", "correctness", "other"
]);
export const improvementLifecycleSchema = z.enum([
  "observed", "triaged", "investigating", "validated", "dismissed", "resolved"
]);

export const improvementLocationSchema = z.object({
  path: relativePath,
  startLine: z.number().int().positive().nullable(),
  endLine: z.number().int().positive().nullable(),
  symbol: z.string().trim().min(1).max(300).nullable()
}).strict().superRefine((location, context) => {
  if (location.startLine !== null && location.endLine !== null && location.endLine < location.startLine) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["endLine"], message: "End line cannot precede start line." });
  }
});

export const improvementEvidenceSchema = z.object({
  evidenceId: id,
  kind: z.enum(["artifact_location", "test_result", "profile", "dependency_record", "research_source", "council_reasoning", "user_context"]),
  description: text,
  sourceRef: id.nullable(),
  confidence: z.number().min(0).max(1)
}).strict();

export const improvementArtifactAnchorSchema = z.object({
  path: relativePath,
  sha256: digestSchema
}).strict();

export const improvementHistoryEntrySchema = z.object({
  eventId: id,
  fromStatus: improvementLifecycleSchema.nullable(),
  toStatus: improvementLifecycleSchema,
  actor: z.enum(["council", "user", "system", "forge"]),
  reason: text,
  occurredAt: z.string().datetime()
}).strict();

export const improvementRecordSchema = z.object({
  schemaVersion: z.literal(1),
  findingId: id,
  projectId: id,
  sessionId: id.nullable(),
  sourceRunId: id,
  investigationRunIds: z.array(id).max(100),
  contributingSeats: z.array(z.enum(["gpt", "claude", "grok"])).max(3),
  parentFindingId: id.nullable(),
  relatedFindingIds: z.array(id).max(100),
  proposalRefs: z.array(id).max(100),
  revisionRefs: z.array(id).max(100),
  objective: text,
  relationship: improvementRelationshipSchema,
  category: improvementCategorySchema,
  severity: z.enum(["critical", "high", "medium", "low", "informational"]),
  priority: z.enum(["urgent", "high", "normal", "low", "deferred"]),
  summary: text,
  rationale: text,
  suggestedNextStep: text,
  confidence: z.number().min(0).max(1),
  hypothesisOnly: z.boolean(),
  status: improvementLifecycleSchema,
  locations: z.array(improvementLocationSchema).max(100),
  evidence: z.array(improvementEvidenceSchema).max(200),
  sourceSnapshotId: id.nullable(),
  sourceRevision: z.string().trim().min(1).max(160).nullable(),
  sourceArtifacts: z.array(improvementArtifactAnchorSchema).max(500),
  staleness: z.object({
    state: z.enum(["unverified", "current", "stale"]),
    checkedAt: z.string().datetime().nullable(),
    changedPaths: z.array(relativePath).max(500)
  }).strict(),
  history: z.array(improvementHistoryEntrySchema).min(1).max(500),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict().superRefine((record, context) => {
  if (record.status === "validated" && (record.hypothesisOnly || record.evidence.length === 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["evidence"], message: "Validated findings require supporting evidence and cannot remain hypotheses." });
  }
  if (new Set(record.contributingSeats).size !== record.contributingSeats.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["contributingSeats"], message: "Contributing seats must be unique." });
  }
  const paths = record.sourceArtifacts.map((item) => item.path);
  if (new Set(paths).size !== paths.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["sourceArtifacts"], message: "Source artifact paths must be unique." });
  }
  if (record.parentFindingId === record.findingId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["parentFindingId"], message: "A finding cannot be its own parent." });
  }
});

export type ImprovementRecord = z.infer<typeof improvementRecordSchema>;
export type ImprovementCreateInput = Omit<ImprovementRecord,
  "schemaVersion" | "findingId" | "status" | "staleness" | "history" | "createdAt" | "updatedAt"
>;
export type ImprovementFilter = {
  projectId?: string;
  sessionId?: string;
  status?: z.infer<typeof improvementLifecycleSchema>;
  relationship?: z.infer<typeof improvementRelationshipSchema>;
  category?: z.infer<typeof improvementCategorySchema>;
};

const transitions: Record<ImprovementRecord["status"], ReadonlySet<ImprovementRecord["status"]>> = {
  observed: new Set(["triaged", "investigating", "dismissed"]),
  triaged: new Set(["investigating", "dismissed"]),
  investigating: new Set(["triaged", "validated", "dismissed"]),
  validated: new Set(["investigating", "resolved", "dismissed"]),
  dismissed: new Set(["investigating"]),
  resolved: new Set(["investigating"])
};

export class ImprovementRegistryError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "DUPLICATE" | "INVALID_TRANSITION" | "INVALID_INPUT" | "CAPACITY", message: string) {
    super(message);
    this.name = "ImprovementRegistryError";
  }
}

export class ImprovementRegistry {
  private readonly records = new Map<string, ImprovementRecord>();
  private readonly baseDir: string;
  private readonly maxRecords: number;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: { baseDir?: string; maxRecords?: number } = {}) {
    this.baseDir = options.baseDir ?? path.resolve(process.cwd(), "data", "improvements");
    this.maxRecords = options.maxRecords ?? 5000;
    if (!Number.isInteger(this.maxRecords) || this.maxRecords < 1 || this.maxRecords > 100_000) {
      throw new TypeError("Improvement registry maxRecords must be between 1 and 100000.");
    }
  }

  async initialize(): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
    const entries = await readdir(this.baseDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/i.test(entry.name)) continue;
      try {
        const parsed = improvementRecordSchema.parse(JSON.parse(await readFile(path.join(this.baseDir, entry.name), "utf8")));
        if (this.fileName(parsed.findingId) === entry.name.toLowerCase()) this.records.set(parsed.findingId, parsed);
      } catch (error) {
        console.error(`Skipped unreadable improvement record ${entry.name}:`, error);
      }
    }
  }

  async create(input: ImprovementCreateInput): Promise<ImprovementRecord> {
    return this.exclusive(async () => {
      if (this.records.size >= this.maxRecords) throw new ImprovementRegistryError("CAPACITY", "Improvement registry is at capacity.");
      const now = new Date().toISOString();
      if (input.parentFindingId) {
        const parent = this.records.get(input.parentFindingId);
        if (!parent || parent.projectId !== input.projectId) {
          throw new ImprovementRegistryError("INVALID_INPUT", "Parent finding must exist in the same project.");
        }
      }
      for (const relatedId of input.relatedFindingIds) {
        const related = this.records.get(relatedId);
        if (!related || related.projectId !== input.projectId) {
          throw new ImprovementRegistryError("INVALID_INPUT", "Related findings must exist in the same project.");
        }
      }
      const findingId = randomUUID();
      const record = improvementRecordSchema.parse({
        ...input,
        schemaVersion: 1,
        findingId,
        status: "observed",
        staleness: { state: "unverified", checkedAt: null, changedPaths: [] },
        history: [{ eventId: randomUUID(), fromStatus: null, toStatus: "observed", actor: "council", reason: "Finding recorded during engineering discovery.", occurredAt: now }],
        createdAt: now,
        updatedAt: now
      });
      await this.persist(record);
      this.records.set(findingId, record);
      return structuredClone(record);
    });
  }

  get(findingId: string): ImprovementRecord | undefined {
    const record = this.records.get(findingId);
    return record ? structuredClone(record) : undefined;
  }

  list(filter: ImprovementFilter = {}): ImprovementRecord[] {
    return [...this.records.values()]
      .filter((record) => (!filter.projectId || record.projectId === filter.projectId)
        && (filter.sessionId === undefined || record.sessionId === filter.sessionId)
        && (!filter.status || record.status === filter.status)
        && (!filter.relationship || record.relationship === filter.relationship)
        && (!filter.category || record.category === filter.category))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((record) => structuredClone(record));
  }

  async transition(
    findingId: string,
    nextStatus: ImprovementRecord["status"],
    actor: ImprovementHistoryEntryActor,
    reason: string
  ): Promise<ImprovementRecord> {
    return this.mutate(findingId, (record) => {
      if (!transitions[record.status].has(nextStatus)) {
        throw new ImprovementRegistryError("INVALID_TRANSITION", `Transition from ${record.status} to ${nextStatus} is not permitted.`);
      }
      if (nextStatus === "validated" && (record.hypothesisOnly || record.evidence.length === 0)) {
        throw new ImprovementRegistryError("INVALID_TRANSITION", "Validation requires a non-hypothesis finding with supporting evidence.");
      }
      this.appendHistory(record, nextStatus, actor, reason);
    });
  }

  async link(findingId: string, relatedFindingId: string): Promise<ImprovementRecord> {
    return this.mutate(findingId, (record) => {
      if (findingId === relatedFindingId) throw new ImprovementRegistryError("INVALID_INPUT", "A finding cannot link to itself.");
      const related = this.records.get(relatedFindingId);
      if (!related) throw new ImprovementRegistryError("NOT_FOUND", "Related finding was not found.");
      if (related.projectId !== record.projectId) {
        throw new ImprovementRegistryError("INVALID_INPUT", "Related findings must belong to the same project.");
      }
      if (!record.relatedFindingIds.includes(relatedFindingId)) record.relatedFindingIds.push(relatedFindingId);
    });
  }

  async revalidateAgainstSnapshot(findingId: string, snapshot: ArtifactManifest): Promise<ImprovementRecord> {
    return this.mutate(findingId, (record) => {
      const current = new Map(snapshot.files.map((file) => [file.path, file.sha256.toLowerCase()]));
      const changedPaths = record.sourceArtifacts
        .filter((artifact) => current.get(artifact.path) !== artifact.sha256.toLowerCase())
        .map((artifact) => artifact.path);
      const state = record.sourceArtifacts.length === 0 ? "unverified" : changedPaths.length ? "stale" : "current";
      record.staleness = { state, checkedAt: new Date().toISOString(), changedPaths };
    });
  }

  private async mutate(findingId: string, mutation: (record: ImprovementRecord) => void): Promise<ImprovementRecord> {
    return this.exclusive(async () => {
      const current = this.records.get(findingId);
      if (!current) throw new ImprovementRegistryError("NOT_FOUND", "Improvement finding was not found.");
      const record = structuredClone(current);
      mutation(record);
      record.updatedAt = new Date().toISOString();
      const parsed = improvementRecordSchema.parse(record);
      await this.persist(parsed);
      this.records.set(findingId, parsed);
      return structuredClone(parsed);
    });
  }

  private appendHistory(record: ImprovementRecord, nextStatus: ImprovementRecord["status"], actor: ImprovementHistoryEntryActor, reason: string): void {
    const parsedReason = text.parse(reason);
    const previous = record.status;
    record.status = nextStatus;
    record.history.push({
      eventId: randomUUID(),
      fromStatus: previous,
      toStatus: nextStatus,
      actor,
      reason: parsedReason,
      occurredAt: new Date().toISOString()
    });
  }

  private fileName(findingId: string): string {
    return createHash("sha256").update(findingId).digest("hex") + ".json";
  }

  private async persist(record: ImprovementRecord): Promise<void> {
    const target = path.join(this.baseDir, this.fileName(record.findingId));
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(record, null, 2), { encoding: "utf8", flag: "wx" });
    try {
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.queue;
    this.queue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

type ImprovementHistoryEntryActor = ImprovementRecord["history"][number]["actor"];
