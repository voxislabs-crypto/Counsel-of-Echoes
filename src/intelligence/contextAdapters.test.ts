import assert from "node:assert/strict";
import test from "node:test";
import type { InvestigationRecord } from "../forge/investigate.js";
import {
  renderSeatContext,
  repositoryMaterialsForSeat,
  voxisMaterialsForSeat,
  priorArtifactMaterialsForConversation
} from "./contextAdapters.js";

const investigation: InvestigationRecord = {
  schema_version: 1,
  repository: "X:/repo",
  authority: "read-only",
  write_authority: false,
  shell_authority: false,
  errors: [],
  seats: [{
    seat_id: "gpt",
    seat: "The Strategist",
    query: "documentation",
    files_opened: ["README.md"],
    excerpts: [{ path: "README.md", text: "Project overview." }],
    skipped: [],
    authority: "read-only"
  }, {
    seat_id: "claude",
    seat: "The Analyst",
    query: "tests",
    files_opened: [],
    excerpts: [],
    skipped: [],
    authority: "read-only"
  }, {
    seat_id: "grok",
    seat: "Ara",
    query: "implementation",
    files_opened: [],
    excerpts: [],
    skipped: [],
    authority: "read-only"
  }]
};

test("repository adapter preserves per-seat scope and read-only provenance", () => {
  const materials = repositoryMaterialsForSeat(investigation, "gpt", "2026-12-13T12:00:00.000Z");
  assert.equal(materials.length, 1);
  assert.equal(materials[0].kind, "repository");
  assert.equal(materials[0].trust, "first_party");
  assert.equal(materials[0].reference, "X:/repo#gpt");
  assert.match(materials[0].content, /README\.md/);
  assert.match(materials[0].content, /no write or shell authority/i);
  assert.deepEqual(repositoryMaterialsForSeat(investigation, "claude", "2026-12-13T12:00:00.000Z").length, 1);
  assert.doesNotMatch(
    repositoryMaterialsForSeat(investigation, "claude", "2026-12-13T12:00:00.000Z")[0].content,
    /Project overview/
  );
});

test("Voxis adapter remains seat-specific and omits empty sidecar context", () => {
  const materials = voxisMaterialsForSeat("grok", "  Persona mood: focused  ", "2026-12-13T12:00:00.000Z");
  assert.equal(materials.length, 1);
  assert.equal(materials[0].kind, "voxis_context");
  assert.equal(materials[0].reference, "voxis-seat:grok");
  assert.match(materials[0].purpose, /not a council seat/i);
  assert.equal(voxisMaterialsForSeat("gpt", "  ", "2026-12-13T12:00:00.000Z").length, 0);
});

test("rendered adapter context carries provenance and respects the packet budget", () => {
  const materials = repositoryMaterialsForSeat(investigation, "gpt", "2026-12-13T12:00:00.000Z");
  const rendered = renderSeatContext(materials, 2000);
  assert.match(rendered, /Context packet/);
  assert.match(rendered, /repository/);
  assert.match(rendered, /read-only/);
  assert.ok(rendered.length > 0);
  assert.ok(renderSeatContext(materials, 40).length < rendered.length);
});

test("prior artifact adapter includes only completed persisted assistant outputs from this thread", () => {
  const record = {
    conversationId: "00000000-0000-4000-8000-000000000001",
    engineering: [{
      taskId: "forge-task-1",
      taskType: "audit" as const,
      objective: "Audit the storage boundary.",
      reason: "Explicit request.",
      status: "completed" as const,
      startedAt: "2026-12-13T11:00:00.000Z",
      completedAt: "2026-12-13T11:02:00.000Z"
    }],
    messages: [
      {
        messageId: "user-1", seq: 0, role: "user" as const, kind: "chat" as const,
        content: "User-supplied note must not be treated as an assistant artifact.",
        createdAt: "2026-12-13T10:00:00.000Z"
      },
      {
        messageId: "delib-open", seq: 1, role: "assistant" as const, kind: "deliberation" as const,
        content: "Still running.",
        createdAt: "2026-12-13T10:01:00.000Z",
        deliberation: { runId: "run-open", status: "running" as const, question: "Should we use the event store?" }
      },
      {
        messageId: "delib-done", seq: 2, role: "assistant" as const, kind: "interpretation" as const,
        content: "Verdict: retain the append-only event store.",
        createdAt: "2026-12-13T10:10:00.000Z",
        deliberation: { runId: "run-done", status: "completed" as const, question: "Should we use the event store?" }
      },
      {
        messageId: "forge-done", seq: 3, role: "assistant" as const, kind: "engineering" as const,
        content: "Forge evidence: the store writes atomically.",
        createdAt: "2026-12-13T11:02:00.000Z",
        engineering: { taskId: "forge-task-1", taskType: "audit" as const, status: "completed" as const, reason: "Explicit request." }
      },
      {
        messageId: "forge-failed", seq: 4, role: "assistant" as const, kind: "engineering" as const,
        content: "Failed investigation.",
        createdAt: "2026-12-13T11:03:00.000Z",
        engineering: { taskId: "forge-task-2", taskType: "audit" as const, status: "failed" as const, reason: "Failed." }
      },
      {
        messageId: "recommendation", seq: 5, role: "assistant" as const, kind: "chat" as const,
        content: "Use a narrow read-only adapter.",
        createdAt: "2026-12-13T11:04:00.000Z",
        recommendation: {
          objective: "Preserve read-only boundaries.",
          rationale: "Do not broaden data access.",
          scope: "Current conversation only.",
          risks: ["Stale context."]
        }
      }
    ]
  } satisfies Pick<import("../conversation/schemas.js").ConversationRecord, "conversationId" | "messages" | "engineering">;

  const materials = priorArtifactMaterialsForConversation(record, "2026-12-13T12:00:00.000Z");
  assert.equal(materials.length, 3);
  assert.deepEqual(materials.map((item) => item.reference), [
    "00000000-0000-4000-8000-000000000001#delib-done",
    "00000000-0000-4000-8000-000000000001#forge-done",
    "00000000-0000-4000-8000-000000000001#recommendation"
  ]);
  assert.ok(materials.every((item) => item.kind === "prior_artifact" && item.trust === "first_party" && !item.required));
  assert.match(materials[0].content, /retain the append-only event store/);
  assert.match(materials[1].content, /Audit the storage boundary/);
  assert.match(materials[2].content, /Preserve read-only boundaries/);
  assert.ok(materials.every((item) => item.purpose.includes("not current instructions")));
  assert.equal(priorArtifactMaterialsForConversation(record, "2026-12-13T12:00:00.000Z", 0).length, 0);
  assert.equal(priorArtifactMaterialsForConversation(record, "2026-12-13T12:00:00.000Z", 1)[0].reference?.endsWith("#recommendation"), true);
});

test("a completed blackboard summary is a prior artifact and a private seat note is not", () => {
  const record = {
    conversationId: "00000000-0000-4000-8000-000000000003",
    engineering: [],
    messages: [{
      messageId: "board-done",
      seq: 0,
      role: "assistant" as const,
      kind: "orchestration" as const,
      content: "Blackboard session run-9 finished. Forge was not invoked.",
      createdAt: "2026-12-22T00:00:00.000Z",
      deliberation: { runId: "run-9", status: "completed" as const, question: "Plan the harbor vote receipts." }
    }]
  } satisfies Pick<import("../conversation/schemas.js").ConversationRecord, "conversationId" | "messages" | "engineering">;
  const materials = priorArtifactMaterialsForConversation(record, "2026-12-22T01:00:00.000Z");
  assert.equal(materials.length, 1);
  assert.match(materials[0]?.content ?? "", /Completed blackboard session \(run run-9\)/);
  assert.match(materials[0]?.content ?? "", /Forge was not invoked/);
});

test("prior artifact adapter bounds each artifact and never reaches across conversation records", () => {
  const record = {
    conversationId: "00000000-0000-4000-8000-000000000002",
    engineering: [],
    messages: [{
      messageId: "large-recommendation", seq: 0, role: "assistant" as const, kind: "chat" as const,
      content: "x".repeat(8000),
      createdAt: "2026-12-13T10:00:00.000Z",
      recommendation: {
        objective: "Keep it bounded.",
        rationale: "Large output.",
        scope: "One thread.",
        risks: []
      }
    }]
  } satisfies Pick<import("../conversation/schemas.js").ConversationRecord, "conversationId" | "messages" | "engineering">;
  const materials = priorArtifactMaterialsForConversation(record, "2026-12-13T12:00:00.000Z");
  assert.equal(materials.length, 1);
  assert.ok(materials[0].content.length <= 1800);
  assert.equal(materials[0].reference?.startsWith(record.conversationId), true);
});
