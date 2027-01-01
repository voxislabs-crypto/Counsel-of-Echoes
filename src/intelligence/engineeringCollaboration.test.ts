import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { RunStore } from "../store/runStore.js";
import { MockProvider } from "../providers/mockProvider.js";
import type { CouncilProvider } from "../providers/types.js";
import { EngineeringCollaborationService } from "./engineeringCollaboration.js";
import { RunStoreBlackboardAdapter } from "./collaborationBlackboard.js";
import { ImprovementRegistry } from "./improvementRegistry.js";
import type { EngineeringScopeContract } from "./collaborationSchemas.js";

const exec = promisify(execFile);

async function git(repository: string, args: string[]): Promise<string> {
  const result = await exec("git", ["-C", repository, ...args], { windowsHide: true });
  return result.stdout.trim();
}

function approvedScope(head: string): EngineeringScopeContract {
  return {
    schemaVersion: 1, scopeId: "scope_engineering_001",
    objective: "Review the task scheduling implementation for correctness and reliability.",
    taskClass: "review",
    repository: { repositoryId: "fixture-project", rootAlias: "fixture", branch: "main", baseCommit: head },
    deliverables: [{ kind: "findings", description: "Evidence-backed engineering findings", required: true }],
    artifactScope: { includePaths: ["src"], excludePaths: [], maxFiles: 20, maxBytes: 100000, allowPartial: false },
    loops: [{ loopId: "independent_review", rationale: "Independent first pass by all seats.", required: true }, { loopId: "peer_challenge", rationale: "Cross-seat adversarial review.", required: true }, { loopId: "rebuttal", rationale: "Originating seat responds to challenges.", required: true }],
    seatDispositions: [
      { seatId: "gpt", focus: "Architecture and execution sequencing", questions: ["Are invariants preserved?"], expectedContribution: "Architecture review" },
      { seatId: "claude", focus: "Correctness and evidence", questions: ["What can fail?"], expectedContribution: "Correctness review" },
      { seatId: "grok", focus: "Adversarial edge cases", questions: ["What breaks under stress?"], expectedContribution: "Adversarial review" }
    ],
    capabilityRequirements: ["repository_read"],
    constraints: ["No writes or execution."],
    authorization: { readRepository: true, externalResearch: false, createCandidatePatch: false, applyPatchToWorkspace: false, runTests: false, promoteOrDeploy: false },
    budgets: { maxRounds: 2, maxCallsPerSeat: 3, maxProviderCalls: 9, maxOutputCharsPerCall: 8000, maxTotalOutputChars: 30000, maxDurationMs: 60000, maxArtifactBytes: 100000, maxResearchRequests: 0 },
    acceptanceCriteria: [],
    stoppingPolicy: { stopAfterNoProgressRounds: 1, maxCandidateRevisions: 0, maxCrossReviewCycles: 0 },
    assumptions: [], scopeStatus: "approved",
    createdAt: "2026-12-19T12:00:00.000Z", approvedAt: "2026-12-19T12:01:00.000Z", approvedBy: "user"
  };
}

test("three seats independently review the same immutable snapshot and persist attributed findings", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "coe-collaboration-"));
  const repository = path.join(root, "repo");
  await mkdir(path.join(repository, "src"), { recursive: true });
  await writeFile(path.join(repository, "src", "scheduler.ts"), "export function schedule() { return undefined; }\n", "utf8");
  await git(repository, ["init", "-q", "-b", "main"]);
  await git(repository, ["config", "user.email", "coe-test@example.com"]);
  await git(repository, ["config", "user.name", "CoE Test"]);
  await git(repository, ["add", "-A"]);
  await git(repository, ["commit", "-q", "-m", "fixture"]);
  const head = await git(repository, ["rev-parse", "HEAD"]);
  const store = new RunStore(path.join(root, "runs"));
  const registry = new ImprovementRegistry({ baseDir: path.join(root, "improvements") });
  await store.initialize();
  await registry.initialize();

  const prompts: string[] = [];
  const providers = (["gpt", "claude", "grok"] as const).map((seat) => {
    const provider = new MockProvider(seat);
    let call = 0;
    provider.respond = async (prompt: string) => {
      prompts.push(prompt);
      call += 1;
      if (call === 1) return JSON.stringify({
        position: seat + " independent review",
        rationale: "The source was inspected directly.",
        assumptions: [], risks: ["A lifecycle edge case needs further analysis."],
        confidence: 0.8,
        findings: [{
          relationship: "objective_related", category: "reliability", severity: "medium", summary: seat + " finding",
          rationale: "The scheduling path has an unhandled edge case.",
          confidence: 0.8, path: "src/scheduler.ts", startLine: 1, endLine: 1,
          symbol: "schedule", suggestedAction: "Inspect the lifecycle transition.", hypothesisOnly: false
        }]
      });
      if (call === 2) {
        const match = prompt.match(/Peer contributions:\s*([\s\S]*?)\s*Peer findings:/);
        assert.ok(match);
        const peers = JSON.parse(match[1]) as Array<{ contributionId: string; findingIds: string[] }>;
        return JSON.stringify({ challenges: [{
          targetContributionId: peers[0].contributionId, targetFindingIds: [peers[0].findingIds[0]],
          category: "evidence", objection: "The conclusion needs stronger evidence.",
          rationale: "The stated edge case is not demonstrated by the cited line.",
          requestedEvidenceOrCorrection: "Identify the control path that reaches the edge case.",
          severity: "medium", confidence: 0.7
        }] });
      }
      const match = prompt.match(/Challenges:\s*([\s\S]*?)\s*Shared immutable artifact snapshot:/);
      assert.ok(match);
      const challenges = JSON.parse(match[1]) as Array<{ challengeId: string }>;
      return JSON.stringify({ rebuttals: challenges.map((challenge) => ({
        challengeId: challenge.challengeId, response: "The objection is valid; the finding needs narrower wording.",
        disposition: "partially_accepted", evidenceRefs: []
      })) });
    };
    return provider as CouncilProvider;
  });
  try {
    const service = new EngineeringCollaborationService(store, registry, () => providers);
    const result = await service.run({
      repository, projectId: "project-fixture-001", scope: approvedScope(head)
    });
    assert.equal(prompts.length, 8);
    assert.ok(prompts.every((prompt) => prompt.includes("FILE: src/scheduler.ts")));
    assert.ok(prompts.every((prompt) => prompt.includes("confidence") && prompt.includes("0.0 to 1.0 inclusive")));
    assert.equal(result.contributions.length, 3);
    assert.equal(result.findings.length, 3);
    assert.equal(result.challenges.length, 3);
    assert.ok(result.challenges.every((challenge) => challenge.disposition === "partially_accepted"));
    assert.deepEqual(registry.list({ projectId: "project-fixture-001" }).map((item) => item.contributingSeats[0]).sort(), ["claude", "gpt", "grok"]);
    const artifactSections = prompts.slice(0, 3).map((prompt) => prompt.match(/--- FILE: src\/scheduler\.ts \(sha256 [a-f0-9]{64}\) ---/g)?.[0]);
    assert.equal(new Set(artifactSections).size, 1);
    const run = store.getRun(result.runId)!;
    assert.equal(run.status, "completed");
    assert.equal(run.events.filter((event) => event.type === "collaboration.seat.completed").length, 3);
    assert.equal(run.events.filter((event) => event.type === "collaboration.finding.recorded").length, 3);
    assert.equal(run.events.filter((event) => event.type === "collaboration.challenge.recorded").length, 3);
    assert.equal(run.events.filter((event) => event.type === "collaboration.rebuttal.recorded").length, 3);
    assert.equal(run.events.filter((event) => event.type === "collaboration.negotiation.thread.opened").length, 3);
    assert.equal(run.events.filter((event) => event.type === "collaboration.negotiation.action.applied").length, 3);
    assert.equal(run.events.filter((event) => event.type === "collaboration.work.queued").length, 3);
    assert.equal(run.events.filter((event) => event.type === "collaboration.work.started").length, 3);
    assert.equal(run.events.filter((event) => event.type === "collaboration.work.completed").length, 3);
    const board = new RunStoreBlackboardAdapter(store);
    const snapshot = await board.readSnapshot({ runId: result.runId });
    assert.equal(snapshot.negotiationThreads.length, 3);
    assert.ok(snapshot.negotiationThreads.every((thread) => thread.status === "unresolved"));
    assert.equal(snapshot.queuedWorkItems.length, 0);
    assert.equal(run.events.some((event) => event.type === "collaboration.completed"), true);
    assert.equal(run.events.some((event) => event.type === "collaboration.revision.created"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("authorized candidate patch is cross-reviewed by all three seats and remains unapplied", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "coe-patch-collaboration-"));
  const repository = path.join(root, "repo");
  await mkdir(path.join(repository, "src"), { recursive: true });
  await writeFile(path.join(repository, "src", "scheduler.ts"), "export function schedule() { return undefined; }\n", "utf8");
  await git(repository, ["init", "-q", "-b", "main"]);
  await git(repository, ["config", "user.email", "coe-test@example.com"]);
  await git(repository, ["config", "user.name", "CoE Test"]);
  await git(repository, ["add", "-A"]);
  await git(repository, ["commit", "-q", "-m", "fixture"]);
  const head = await git(repository, ["rev-parse", "HEAD"]);
  const store = new RunStore(path.join(root, "runs"));
  const registry = new ImprovementRegistry({ baseDir: path.join(root, "improvements") });
  await store.initialize();
  await registry.initialize();

  const scope = approvedScope(head);
  scope.authorization.createCandidatePatch = true;
  scope.loops.push(
    { loopId: "patch_construction", rationale: "Create an unapplied candidate.", required: true },
    { loopId: "cross_review", rationale: "Require independent review of the candidate.", required: true }
  );
  scope.budgets.maxProviderCalls = 15;
  scope.budgets.maxCallsPerSeat = 5;
  scope.budgets.maxTotalOutputChars = 100000;
  scope.stoppingPolicy.maxCandidateRevisions = 1;

  const prompts: Record<string, string[]> = { gpt: [], claude: [], grok: [] };
  const providers = (["gpt", "claude", "grok"] as const).map((seat) => {
    const provider = new MockProvider(seat);
    let call = 0;
    provider.respond = async (prompt: string) => {
      prompts[seat].push(prompt);
      call += 1;
      if (call === 1) return JSON.stringify({
        position: seat + " independent review", rationale: "Direct source review.",
        assumptions: [], risks: [], confidence: 0.9,
        findings: [{
          relationship: "objective_related", category: "reliability", severity: "medium",
          summary: seat + " lifecycle finding", rationale: "The lifecycle path needs a guard.",
          confidence: 0.9, path: "src/scheduler.ts", startLine: 1, endLine: 1,
          symbol: "schedule", suggestedAction: "Add a lifecycle guard.", hypothesisOnly: false
        }]
      });
      if (call === 2) {
        const match = prompt.match(/Peer contributions:\s*([\s\S]*?)\s*Peer findings:/);
        assert.ok(match);
        const peers = JSON.parse(match[1]) as Array<{ contributionId: string; findingIds: string[] }>;
        return JSON.stringify({ challenges: [{
          targetContributionId: peers[0].contributionId, targetFindingIds: [peers[0].findingIds[0]],
          category: "evidence", objection: "Need stronger evidence.", rationale: "The control path is not fully traced.",
          requestedEvidenceOrCorrection: "Trace the lifecycle guard.", severity: "low", confidence: 0.6
        }] });
      }
      if (seat === "gpt" && call === 4) {
        const match = prompt.match(/Findings: (\[[\s\S]*?\])\n\nChallenges and rebuttals:/);
        assert.ok(match);
        const findings = JSON.parse(match[1]) as Array<{ findingId: string; hypothesisOnly: boolean }>;
        const finding = findings.find((item) => !item.hypothesisOnly)!;
        return JSON.stringify({
          rationale: "Add a defensive lifecycle guard based on the recorded finding.",
          files: [{ path: "src/scheduler.ts", content: "export function schedule() {\n  return undefined;\n}\n", sourceFindingIds: [finding.findingId] }]
        });
      }
      if ((seat === "gpt" && call === 5) || (seat === "claude" && call === 4) || (seat === "grok" && call === 3)) {
        const marker = "Candidate patch: ";
        const patch = JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length)) as { patchHash: string; sourceFindingIds: string[] };
        return JSON.stringify({
          patchHash: patch.patchHash, findingIds: patch.sourceFindingIds, acceptedCorrections: [],
          unresolvedConcerns: [], confidence: 0.9, reviewStatus: "approve"
        });
      }
      if (call === 3 && prompt.includes("Challenges:")) {
        const match = prompt.match(/Challenges:\s*([\s\S]*?)\s*Shared immutable artifact snapshot:/);
        assert.ok(match);
        const challenges = JSON.parse(match[1]) as Array<{ challengeId: string }>;
        return JSON.stringify({ rebuttals: challenges.map((challenge) => ({
          challengeId: challenge.challengeId, response: "Partially accepted; clarify the guard.",
          disposition: "partially_accepted", evidenceRefs: []
        })) });
      }
      throw new Error("Unexpected provider call " + call + " for " + seat);
    };
    return provider as CouncilProvider;
  });

  try {
    const service = new EngineeringCollaborationService(store, registry, () => providers);
    const result = await service.run({ repository, projectId: "project-patch-fixture", scope });
    assert.ok(result.candidatePatch);
    assert.ok(result.revision);
    assert.equal(result.crossReviews.length, 3);
    assert.equal(result.candidatePatch.executionStatus, "not_applied");
    assert.equal(result.candidatePatch.verificationStatus, "not_run");
    assert.equal(result.revision.validationState, "unvalidated");
    assert.ok(result.crossReviews.every((review) => review.reviewStatus === "approve"));
    for (const seat of ["gpt", "claude", "grok"] as const) {
      const crossPrompt = prompts[seat].at(-1)!;
      assert.ok(crossPrompt.includes(result.candidatePatch.patchHash));
      assert.ok(crossPrompt.includes("export function schedule()"));
    }
    const run = store.getRun(result.runId)!;
    assert.equal(run.status, "completed");
    const candidateEvent = run.events.find((event) => event.type === "collaboration.patch.candidate.created");
    assert.ok(candidateEvent);
    assert.equal((candidateEvent!.payload as any).candidate.executionStatus, "not_applied");
    assert.equal((candidateEvent!.payload as any).candidate.verificationStatus, "not_run");
    const crossEvent = run.events.find((event) => event.type === "collaboration.cross_review.completed");
    assert.ok(crossEvent);
    assert.equal((crossEvent!.payload as any).handoffEligible, false);
    assert.equal(run.events.some((event) => event.type === "collaboration.revision.created"), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("candidate patch authorization is refused when the approved call budget is insufficient", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "coe-patch-budget-"));
  try {
    const store = new RunStore(path.join(root, "runs"));
    const registry = new ImprovementRegistry({ baseDir: path.join(root, "improvements") });
    await store.initialize();
    await registry.initialize();
    const scope = approvedScope("a".repeat(40));
    scope.authorization.createCandidatePatch = true;
    scope.loops.push(
      { loopId: "patch_construction", rationale: "Candidate construction.", required: true },
      { loopId: "cross_review", rationale: "Three-seat cross-review.", required: true }
    );
    scope.budgets.maxProviderCalls = 14;
    scope.budgets.maxCallsPerSeat = 5;
    scope.stoppingPolicy.maxCandidateRevisions = 1;
    let providerResolutionCalled = false;
    const service = new EngineeringCollaborationService(store, registry, () => {
      providerResolutionCalled = true;
      return [];
    });
    await assert.rejects(
      service.run({ repository: root, projectId: "project-budget-fixture", scope }),
      /require budgets for up to 15 provider calls/
    );
    assert.equal(providerResolutionCalled, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
