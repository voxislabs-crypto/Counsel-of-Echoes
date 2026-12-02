import { ZodError } from "zod";
import { synthesisSchema, type Synthesis } from "./schemas.js";

export type JudgeIssue = {
  path: string;
  code: string;
  expected: string;
  received: string;
  message: string;
};

export type JudgeFailureReason = "schema" | "invalid-json" | "request";

export type JudgeSchemaFailure = {
  judgeAgentId: string;
  modelName: string;
  reason: JudgeFailureReason;
  message: string;
  issues: JudgeIssue[];
  raw: unknown;
};

const ISSUE_LIMIT = 12;
const RAW_LIMIT = 4000;

export class JudgeSchemaError extends Error {
  readonly failure: JudgeSchemaFailure;

  constructor(failure: JudgeSchemaFailure) {
    super(failure.message);
    this.name = "JudgeSchemaError";
    this.failure = failure;
  }
}

export function describeJudgeFailure(input: {
  judgeAgentId: string;
  modelName: string;
  error: unknown;
  raw?: unknown;
  reason?: JudgeFailureReason;
}): JudgeSchemaFailure {
  if (input.error instanceof JudgeSchemaError) return input.error.failure;

  const issues = input.error instanceof ZodError ? zodIssues(input.error) : [];
  const reason = input.reason ?? (input.error instanceof ZodError ? "schema" : input.raw === undefined ? "request" : "invalid-json");
  const message = failureMessage(input.judgeAgentId, input.modelName, reason, issues, input.error);

  return {
    judgeAgentId: input.judgeAgentId,
    modelName: input.modelName,
    reason,
    message,
    issues,
    raw: boundRaw(input.raw)
  };
}

export function judgeFailureEventPayload(failure: JudgeSchemaFailure): Record<string, unknown> {
  return {
    judgeAgentId: failure.judgeAgentId,
    modelName: failure.modelName,
    source: "heuristic",
    reason: failure.reason,
    message: failure.message,
    issues: failure.issues,
    raw: failure.raw
  };
}

export function acceptJudgeSynthesis(
  raw: unknown,
  identity: { judgeAgentId: string; modelName: string }
): Synthesis {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new JudgeSchemaError(describeJudgeFailure({
      ...identity,
      error: new Error("Judge returned a value that is not an object"),
      raw,
      reason: "invalid-json"
    }));
  }

  const parsed = synthesisSchema.safeParse(raw);
  if (!parsed.success) {
    throw new JudgeSchemaError(describeJudgeFailure({
      ...identity,
      error: parsed.error,
      raw,
      reason: "schema"
    }));
  }

  return {
    ...parsed.data,
    provenance: {
      source: "model"
    }
  };
}

function zodIssues(error: ZodError): JudgeIssue[] {
  return error.issues.slice(0, ISSUE_LIMIT).map((issue) => ({
    path: issue.path.map(String).join(".") || "(root)",
    code: issue.code,
    expected: "expected" in issue ? String(issue.expected) : "",
    received: "received" in issue ? String(issue.received) : "",
    message: issue.message
  }));
}

function failureMessage(
  judgeAgentId: string,
  modelName: string,
  reason: JudgeFailureReason,
  issues: JudgeIssue[],
  error: unknown
): string {
  if (issues.length > 0) {
    const detail = issues.slice(0, 4).map((issue) => {
      const received = issue.received ? `, received ${issue.received}` : "";
      return `${issue.path} expected ${issue.expected || issue.message}${received}`;
    }).join("; ");
    return `schema validation failed for ${judgeAgentId} (${modelName}): ${detail}`;
  }

  const text = error instanceof Error ? error.message : String(error);
  return `${reason} failed for ${judgeAgentId} (${modelName}): ${text.slice(0, 300)}`;
}

function boundRaw(raw: unknown): unknown {
  if (raw === undefined) return null;
  try {
    const text = JSON.stringify(raw);
    if (text.length <= RAW_LIMIT) return JSON.parse(text) as unknown;
    return { truncated: true, preview: text.slice(0, RAW_LIMIT) };
  } catch {
    return { unserializable: true };
  }
}
