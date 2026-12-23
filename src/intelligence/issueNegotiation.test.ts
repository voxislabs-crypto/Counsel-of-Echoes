import assert from "node:assert/strict";
import test from "node:test";
import { negotiationThreadSchema, type NegotiationAction, type NegotiationThread } from "./collaborationFabricContracts.js";
import { ISSUE_PROTOCOL_ID, ISSUE_PROTOCOL_VERSION, IssueNegotiationProtocol } from "./issueNegotiation.js";

const at = "2026-12-22T12:00:00.000Z";

function thread(overrides: Partial<NegotiationThread> = {}): NegotiationThread {
  return negotiationThreadSchema.parse({
    schemaVersion: 1,
    threadId: "thread_12345678",
    runId: "run_12345678",
    scopeId: "scope_12345678",
    protocolId: ISSUE_PROTOCOL_ID,
    protocolVersion: ISSUE_PROTOCOL_VERSION,
    modeId: "research_deliberation",
    subject: { kind: "contribution", id: "contrib_12345678", revision: null },
    participantSeatIds: ["gpt", "claude", "grok"],
    openedBySeatId: "gpt",
    responsibleSeatId: "gpt",
    expectedResponderSeatId: "claude",
    status: "awaiting_response",
    exchangeCount: 0,
    maxExchanges: 4,
    version: 0,
    lastEventSeq: 3,
    createdAt: at,
    updatedAt: at,
    ...overrides
  });
}

function action(kind: NegotiationAction["kind"], actorSeatId: NegotiationAction["actorSeatId"]): NegotiationAction {
  return {
    schemaVersion: 1,
    actionId: "action_12345678",
    threadId: "thread_12345678",
    protocolId: ISSUE_PROTOCOL_ID,
    protocolVersion: ISSUE_PROTOCOL_VERSION,
    actorSeatId,
    kind,
    subject: { kind: "contribution", id: "contrib_12345678", revision: null },
    targetActionId: null,
    body: "The contribution still needs a source.",
    rationale: "The shared workspace does not show support for the claim.",
    evidenceRefs: [],
    position: "disagree",
    confidence: 0.62,
    expectedThreadVersion: 0,
    basedOnBoardSeq: 3,
    createdAt: "2026-12-22T12:01:00.000Z"
  };
}

test("issue negotiation opens claims and refuses patch authority", () => {
  const protocol = new IssueNegotiationProtocol();
  assert.equal(protocol.canOpen({
    modeId: "council_chamber",
    subject: { kind: "claim", id: "claim_12345678", revision: null }
  }).accepted, true);
  assert.equal(protocol.canOpen({
    modeId: "research_deliberation",
    subject: { kind: "candidate_patch", id: "patch_12345678", revision: null }
  }).accepted, false);
});

test("a challenge stays recorded when the thread is marked unresolved", () => {
  const protocol = new IssueNegotiationProtocol();
  const open = thread();
  const challenged = protocol.applyAction({ thread: open, action: action("challenge", "claude"), currentBoardSeq: 4 });
  assert.equal(challenged.accepted, true);
  assert.equal(challenged.nextThread?.status, "under_review");
  assert.equal(challenged.nextThread?.subject.id, open.subject.id);
  assert.equal(challenged.nextThread?.version, 1);

  const unresolved = protocol.applyAction({
    thread: challenged.nextThread!,
    action: { ...action("mark_unresolved", "gpt"), expectedThreadVersion: 1, createdAt: "2026-12-22T12:02:00.000Z" },
    currentBoardSeq: 5
  });
  assert.equal(unresolved.accepted, true);
  assert.equal(unresolved.nextThread?.status, "unresolved");
  assert.equal(unresolved.nextThread?.subject.id, "contrib_12345678");
  assert.equal(protocol.applyAction({
    thread: unresolved.nextThread!,
    action: { ...action("accept", "claude"), expectedThreadVersion: 2 },
    currentBoardSeq: 6
  }).accepted, false);
});
