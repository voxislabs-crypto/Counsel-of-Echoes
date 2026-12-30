import assert from "node:assert/strict";
import test from "node:test";
import type { SessionLifecycleEventRecord } from "../store/runStore.js";
import { classifySessionLifecycleEvent } from "./sessionReactivePolicy.js";

const base: SessionLifecycleEventRecord = {
  sessionId: "12345678-1234-4234-8234-123456789abc",
  eventId: "event_12345678",
  seq: 2,
  occurredAt: "2026-12-29T08:00:00.000Z",
  type: "conversation.session.activity",
  payload: {
    schemaVersion: 1, personalityId: 42,
    createdAt: "2026-12-29T07:00:00.000Z",
    lastActivityAt: "2026-12-29T08:00:00.000Z",
    absoluteExpiresAt: "2026-12-30T07:00:00.000Z",
    expiredAt: null, expiryReason: null
  }
};

test("session creation makes context available without scheduling work", () => {
  const decision = classifySessionLifecycleEvent({ ...base, type: "conversation.session.created", seq: 0 });
  assert.equal(decision.disposition, "context_available");
  assert.equal(decision.workClass, "none");
  assert.equal(decision.wakeCouncil, false);
  assert.equal(decision.wakeAvmr, false);
});

test("accepted-turn activity is observed but never wakes Council or AVMR", () => {
  const decision = classifySessionLifecycleEvent(base);
  assert.equal(decision.disposition, "activity_observed");
  assert.equal(decision.workClass, "none");
  assert.equal(decision.coalesceKey, base.sessionId);
  assert.equal(decision.wakeCouncil, false);
  assert.equal(decision.wakeAvmr, false);
});

test("session expiry creates only a deferred AVMR consolidation candidate", () => {
  const decision = classifySessionLifecycleEvent({
    ...base, type: "conversation.session.expired", seq: 3,
    payload: { ...base.payload, expiredAt: "2026-12-29T08:00:00.000Z", expiryReason: "idle_timeout" }
  });
  assert.equal(decision.disposition, "session_closed");
  assert.equal(decision.workClass, "deferred_avmr_consolidation");
  assert.equal(decision.wakeCouncil, false);
  assert.equal(decision.wakeAvmr, false);
});

test("decision identity is deterministic for the same source event", () => {
  const first = classifySessionLifecycleEvent(base);
  const second = classifySessionLifecycleEvent(base);
  assert.equal(first.decisionId, second.decisionId);
  assert.equal(first.sourceEventId, second.sourceEventId);
});
