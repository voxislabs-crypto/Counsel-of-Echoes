import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ForgeBridge, ForgeBridgeError, redact, runForgeProcess, scrubEnv, type ForgeRunResult } from "./bridge.js";
import { decideEngineering } from "./orchestration.js";

async function layout() {
  const root = await mkdtemp(path.join(os.tmpdir(), "coe-forge-"));
  const forgeRoot = path.join(root, "forge");
  const repo = path.join(root, "repo");
  const store = path.join(root, "store");
  await mkdir(forgeRoot, { recursive: true });
  await mkdir(repo, { recursive: true });
  await writeFile(path.join(forgeRoot, "forge.py"), "# forge\n", "utf8");
  return { root, forgeRoot, repo, store };
}

function successRunner(forgeRoot: string, outcome: string): {
  calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }>;
  runner: (invocation: { args: string[]; env: NodeJS.ProcessEnv }) => Promise<ForgeRunResult>;
} {
  const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];
  return {
    calls,
    runner: async (invocation) => {
      calls.push({ args: invocation.args, env: invocation.env });
      const taskText = invocation.args.at(-1) ?? "";
      const taskDir = path.join(forgeRoot, "workspace", "tasks", "task-1");
      await mkdir(path.join(taskDir, "outputs"), { recursive: true });
      await writeFile(path.join(taskDir, "task.txt"), taskText, "utf8");
      await writeFile(path.join(taskDir, "state.json"), JSON.stringify({
        final_outcome: outcome,
        verification_status: outcome === "investigation_complete" ? "not_run" : "passed",
        task: taskText
      }), "utf8");
      await writeFile(path.join(taskDir, "outputs", "synthesis.md"), "Evidence from the repository.\n", "utf8");
      return {
        code: 0,
        signal: null,
        stdout: `FORGE_TASK_METADATA: ${JSON.stringify({
          task_id: "task-1",
          task_dir: taskDir,
          state_path: path.join(taskDir, "state.json")
        })}`,
        stderr: "OPENAI_API_KEY=sk-supersecretvalue",
        timedOut: false,
        cancelled: false
      };
    }
  };
}

test("ordinary technical talk does not invoke forge", () => {
  assert.equal(decideEngineering("How does the architecture of this chamber actually work?").action, "none");
  assert.equal(decideEngineering("run the council on the routing change").action, "none");
  const held = decideEngineering("Please refactor the router before the next release.");
  assert.equal(held.action, "hold");
  const named = decideEngineering("ask forge");
  assert.equal(named.action, "needs_objective");
  const audit = decideEngineering("ask forge to audit the repository layout");
  assert.equal(audit.action, "invoke");
  if (audit.action !== "invoke") return;
  assert.equal(audit.taskType, "audit");
  assert.match(audit.objective, /repository layout/);
});

test("a read-only audit stays on the local investigate path", async () => {
  const paths = await layout();
  const fake = successRunner(paths.forgeRoot, "investigation_complete");
  const bridge = new ForgeBridge({
    forgeRoot: paths.forgeRoot,
    allowedRepositories: [paths.repo],
    storeDir: paths.store,
    runner: fake.runner,
    env: { ...process.env, OPENAI_API_KEY: "sk-supersecretvalue", PATH: process.env.PATH }
  });
  try {
    const record = await bridge.submit({
      objective: "Audit the repository layout",
      taskType: "audit",
      repository: paths.repo,
      reason: "Explicit request to invoke Forge."
    });
    assert.equal(record.status, "completed");
    assert.equal(record.forge_outcome, "investigation_complete");
    assert.equal(record.promotion_performed, false);
    assert.equal(record.execution_mode, "investigation");
    assert.equal(record.execution_backend, "local");
    assert.match(record.evidence_excerpt, /Evidence from the repository/);
    assert.equal(fake.calls.length, 1);
    assert.deepEqual(
      fake.calls[0].args.filter((item) => item.startsWith("--") && item !== "--"),
      ["--repo", "--investigate", "--local", "--developer-provider"]
    );
    assert.equal(fake.calls[0].args.at(-2), "--");
    assert.match(fake.calls[0].args.at(-1) ?? "", /Audit the repository layout/);
    assert.equal(fake.calls[0].env.OPENAI_API_KEY, undefined);
    assert.doesNotMatch(record.failure ?? "", /sk-supersecretvalue/);
    const saved = JSON.parse(await readFile(path.join(paths.store, `${record.task_id}.json`), "utf8"));
    assert.equal(saved.promotion_performed, false);
  } finally {
    await rm(paths.root, { recursive: true, force: true });
  }
});

test("implementation, cloud, other repositories, and shell tests do not launch", async () => {
  const paths = await layout();
  let calls = 0;
  const bridge = new ForgeBridge({
    forgeRoot: paths.forgeRoot,
    allowedRepositories: [paths.repo],
    storeDir: paths.store,
    runner: async () => {
      calls += 1;
      throw new Error("runner should not be called");
    }
  });
  try {
    await assert.rejects(
      () => bridge.submit({
        objective: "Implement a small parser",
        taskType: "implement",
        repository: paths.repo,
        reason: "Explicit request to invoke Forge."
      }),
      (error: unknown) => error instanceof ForgeBridgeError && error.code === "implement"
    );
    await assert.rejects(
      () => bridge.submit({
        objective: "Audit the repository layout",
        taskType: "audit",
        repository: paths.repo,
        reason: "Explicit request to invoke Forge.",
        executionBackend: "cloud",
        authorizedActions: ["read"]
      }),
      (error: unknown) => error instanceof ForgeBridgeError && error.code === "cloud"
    );
    await assert.rejects(
      () => bridge.submit({
        objective: "Audit the repository layout",
        taskType: "audit",
        repository: path.join(paths.root, "elsewhere"),
        reason: "Explicit request to invoke Forge."
      }),
      (error: unknown) => error instanceof ForgeBridgeError && error.code === "repository"
    );
    await assert.rejects(
      () => bridge.submit({
        objective: "Run the repository tests",
        taskType: "test",
        repository: paths.repo,
        reason: "Explicit request to invoke Forge."
      }),
      (error: unknown) => error instanceof ForgeBridgeError && error.code === "test_execution"
    );
    const armed = new ForgeBridge({
      forgeRoot: paths.forgeRoot,
      allowedRepositories: [paths.repo],
      implementArmed: false,
      storeDir: paths.store,
      runner: async () => {
        calls += 1;
        throw new Error("runner should not be called");
      }
    });
    await assert.rejects(
      () => armed.submit({
        objective: "Implement a small parser",
        taskType: "implement",
        repository: paths.repo,
        reason: "Explicit request to invoke Forge.",
        authorizedActions: ["read", "implement"]
      }),
      (error: unknown) => error instanceof ForgeBridgeError && error.code === "implement"
    );
    assert.equal(calls, 0);
  } finally {
    await rm(paths.root, { recursive: true, force: true });
  }
});

test("a smuggled flag stays inside the objective and a tampered packet is refused", async () => {
  const paths = await layout();
  const fake = successRunner(paths.forgeRoot, "investigation_complete");
  const bridge = new ForgeBridge({
    forgeRoot: paths.forgeRoot,
    allowedRepositories: [paths.repo],
    storeDir: paths.store,
    runner: fake.runner
  });
  const objective = "Audit --approve the repository layout";
  try {
    await bridge.submit({
      objective,
      taskType: "audit",
      repository: paths.repo,
      reason: "Explicit request to invoke Forge."
    });
    assert.equal(fake.calls[0].args.filter((item) => item === "--approve").length, 0);
    assert.equal(fake.calls[0].args.at(-1)?.includes("--approve"), true);
    await assert.rejects(
      () => bridge.submit({
        objective,
        taskType: "audit",
        repository: paths.repo,
        reason: "Explicit request to invoke Forge.",
        packet: {
          schema_version: 1,
          packet_id: "pkt_12345678",
          source_run_id: "run_12345678",
          derivation: "council",
          objective,
          repository: paths.repo,
          context_summary: "shared",
          scope: "files",
          prohibited_changes: [],
          expected_files: [],
          instructions: [],
          acceptance_criteria: [],
          required_tests: [],
          risks: [],
          assumptions: [],
          disagreements: [],
          authorizes_promotion: true
        }
      }),
      (error: unknown) => error instanceof ForgeBridgeError && error.code === "packet"
    );
  } finally {
    await rm(paths.root, { recursive: true, force: true });
  }
});

test("cancellation is recorded without promotion", async () => {
  const paths = await layout();
  const bridge = new ForgeBridge({
    forgeRoot: paths.forgeRoot,
    allowedRepositories: [paths.repo],
    storeDir: paths.store,
    runner: async () => ({
      code: null,
      signal: "SIGTERM",
      stdout: "",
      stderr: "",
      timedOut: false,
      cancelled: true
    })
  });
  try {
    const cancelled = await bridge.submit({
      objective: "Audit the repository layout",
      taskType: "audit",
      repository: paths.repo,
      reason: "Explicit request to invoke Forge."
    });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.promotion_performed, false);
    assert.equal(cancelled.forge_task_id, null);
  } finally {
    await rm(paths.root, { recursive: true, force: true });
  }
});

test("a timeout is recorded without promotion", async () => {
  const paths = await layout();
  const bridge = new ForgeBridge({
    forgeRoot: paths.forgeRoot,
    allowedRepositories: [paths.repo],
    storeDir: paths.store,
    runner: async () => ({
      code: null,
      signal: "SIGTERM",
      stdout: "",
      stderr: "",
      timedOut: true,
      cancelled: false
    })
  });
  try {
    const timed = await bridge.submit({
      objective: "Audit the repository layout",
      taskType: "audit",
      repository: paths.repo,
      reason: "Explicit request to invoke Forge."
    });
    assert.equal(timed.status, "timed_out");
    assert.equal(timed.promotion_performed, false);
    assert.equal(timed.forge_task_id, null);
  } finally {
    await rm(paths.root, { recursive: true, force: true });
  }
});

test("provider secrets are removed from the forge environment", () => {
  const env = scrubEnv({
    PATH: "C:\\Windows",
    OPENAI_API_KEY: "sk-supersecretvalue",
    COE_FORGE_BRIDGE: "explicit"
  });
  assert.equal(env.PATH, "C:\\Windows");
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.COE_FORGE_BRIDGE, undefined);
  assert.equal(redact("token sk-supersecretvalue").includes("sk-supersecretvalue"), false);
  assert.equal(redact("ghp_supersecretvalue").includes("ghp_supersecretvalue"), false);
  assert.equal(redact("github_pat_supersecretvalue").includes("github_pat_supersecretvalue"), false);
  assert.equal(redact("xai-supersecretvalue").includes("xai-supersecretvalue"), false);
  assert.equal(redact("API_KEY = sk-supersecretvalue").includes("sk-supersecretvalue"), false);
});

test("a forge process is stopped at the timeout", async () => {
  const started = Date.now();
  const result = await runForgeProcess({
    command: process.execPath,
    args: ["-e", "setTimeout(() => {}, 10000)"],
    cwd: process.cwd(),
    env: process.env,
    timeoutMs: 300
  });
  assert.equal(result.timedOut, true);
  assert.ok(Date.now() - started < 8000);
});
