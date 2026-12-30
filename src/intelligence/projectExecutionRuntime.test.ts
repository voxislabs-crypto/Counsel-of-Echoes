import assert from "node:assert/strict";
import test from "node:test";
import { RunStore } from "../store/runStore.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { ProjectAutonomyLedger } from "./projectAutonomyLedger.js";
import { ProjectExecutionGraphStore } from "./projectExecutionGraph.js";
import { ProjectExecutionScheduler } from "./projectExecutionScheduler.js";
import { createProjectExecutionRuntime, DEFAULT_PROJECT_AUTONOMY_POLICY } from "./projectExecutionRuntime.js";

test("production project runtime composes graph store, durable ledger, and scheduler with a fail-closed host policy", () => {
  const board = new RunStoreBlackboardAdapter(new RunStore());
  const runtime = createProjectExecutionRuntime(board);

  assert.ok(runtime.graphStore instanceof ProjectExecutionGraphStore);
  assert.ok(runtime.autonomyLedger instanceof ProjectAutonomyLedger);
  assert.ok(runtime.scheduler instanceof ProjectExecutionScheduler);
  assert.equal(runtime.policy.enabled, false);
  assert.equal(runtime.policy.requireMilestoneReview, true);
  assert.deepEqual(runtime.policy.autoApproveCategories, [
    "investigation",
    "research",
    "testing",
    "verification",
    "documentation"
  ]);
  assert.equal(DEFAULT_PROJECT_AUTONOMY_POLICY.enabled, false);
});
