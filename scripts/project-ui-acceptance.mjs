import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { RunStore } from "../dist/store/runStore.js";
import { CouncilService } from "../dist/core/council.js";
import { MockProvider } from "../dist/providers/mockProvider.js";
import { readRuntimeConfig } from "../dist/providers/index.js";
import { ConversationStore } from "../dist/conversation/store.js";
import { ConversationService } from "../dist/conversation/service.js";
import { createMockConversationCompleter } from "../dist/providers/conversationComplete.js";
import { EvalStore } from "../dist/evals/store.js";
import { EvalService } from "../dist/evals/service.js";
import { RunStoreBlackboardAdapter } from "../dist/intelligence/collaborationBlackboard.js";
import { createProjectExecutionRuntime } from "../dist/intelligence/projectExecutionRuntime.js";
import { projectAutonomyPolicySchema } from "../dist/intelligence/projectAutonomyPolicy.js";
import { createApp } from "../dist/server/app.js";

const edge = process.env.COE_EDGE_PATH ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const temp = await mkdtemp(path.join(os.tmpdir(), "coe-browser-acceptance-"));
let browser;
let server;
let cdp;
try {
  const store = new RunStore(path.join(temp, "runs"));
  await store.initialize();
  const config = { ...readRuntimeConfig(), providerMode: "mock", includeVoxis: false, voxisContext: false };
  class Planner extends MockProvider {
    constructor() { super("claude"); }
    async respond(_prompt, signal) {
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      return JSON.stringify({
        objective: "Deliver a bounded and verified project artifact.",
        phases: [
          { key: "delivery", title: "Deliver the artifact", description: "Produce the approved candidate artifact.", dependsOnPhaseKeys: [], acceptanceCriteria: [{ key: "phase-check", description: "The persisted phase output passes its host-configured automated check.", verificationMethod: "automated_test", required: true }], required: true },
          { key: "synthesis", title: "Synthesize the result", description: "Produce a dependent synthesis artifact.", dependsOnPhaseKeys: ["delivery"], acceptanceCriteria: [], required: true }
        ],
        tasks: [
          {
            key: "produce", phaseKey: "delivery", title: "Produce candidate",
            description: "Produce the declared output and verify its integrity.",
            dependsOnTaskKeys: [], requiredCapabilities: ["reasoning", "structured_output"],
            resources: [], inputArtifactRefs: [],
            outputContracts: [{ key: "deliverable", description: "Candidate artifact", required: true }],
            acceptanceCriteria: [{ key: "integrity", description: "Candidate output matches its declared contract.", verificationMethod: "artifact_integrity", required: true }],
            category: "research", recommendedTarget: "council", priority: 80, required: true
          },
          {
            key: "synthesize", phaseKey: "synthesis", title: "Synthesize candidate",
            description: "Produce the dependent synthesis artifact.",
            dependsOnTaskKeys: ["produce"], requiredCapabilities: ["reasoning", "structured_output"],
            resources: [], inputArtifactRefs: [],
            outputContracts: [{ key: "synthesis", description: "Synthesis artifact", required: true }],
            acceptanceCriteria: [{ key: "integrity", description: "Synthesis output matches its declared contract.", verificationMethod: "artifact_integrity", required: true }],
            category: "research", recommendedTarget: "council", priority: 70, required: true
          }
        ],
        resources: [], constraints: ["Do not deploy."],
        assumptions: ["The deliverable can be produced in a bounded workspace."],
        openQuestions: [], blockingClarifications: []
      });
    }
  }
  const councilProviders = [new MockProvider("gpt"), new Planner(), new MockProvider("grok")];
  const council = new CouncilService(store, config, undefined, undefined, undefined, () => councilProviders);
  const conversationStore = new ConversationStore(path.join(temp, "conversations"));
  await conversationStore.initialize();
  const conversations = new ConversationService(conversationStore, council, createMockConversationCompleter(), store);
  const evalStore = new EvalStore(path.join(temp, "evals"));
  await evalStore.initialize();
  const evals = new EvalService(council, config, evalStore);
  const board = new RunStoreBlackboardAdapter(store);
  let workerCalls = 0;
  const policy = projectAutonomyPolicySchema.parse({
    schemaVersion: 1, policyId: "browser_acceptance_test", version: 1,
    autoApproveCategories: ["research"], requireMilestoneReview: true, enabled: true
  });
  const execution = createProjectExecutionRuntime(board, {
    policy, workerId: "browser-acceptance-worker",
    artifactRoot: path.join(temp, "artifacts"),
    automatedTestProfiles: [{
      profileId: "browser-acceptance-nonempty-output",
      contractIdPrefixes: ["output_"],
      executable: process.execPath,
      args: ["-e", "const fs = require('node:fs'); if (!fs.readFileSync('candidate.txt', 'utf8').trim()) process.exit(1);"],
      inputFileName: "candidate.txt",
      timeoutMs: 5_000,
      maxOutputBytes: 10_000
    }],
    providers: ["gpt", "claude", "grok"].map(agentId => ({
      agentId,
      async respond(prompt) {
        workerCalls += 1;
        if (prompt.includes("independent acceptance-criterion review")) {
          return JSON.stringify({ result: "passed", note: "Artifact meets the declared acceptance criterion." });
        }
        const contractLine = prompt.split(String.fromCharCode(10)).find(line => line.startsWith("- ") && line.includes(" (required):"));
        const contractId = contractLine?.slice(2).split(" ")[0];
        if (!contractId) throw new Error("Acceptance harness could not read the declared output contract.");
        return JSON.stringify({ [contractId]: "Browser-driven acceptance artifact." });
      }
    }))
  });
  server = http.createServer(createApp({ council, store, config, evals, conversations, blackboard: board, sessionBlackboard: board, projectExecutionRuntime: execution }));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  browser = spawn(edge, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-allow-origins=*", "--remote-debugging-port=0",
    `--user-data-dir=${path.join(temp, "edge-profile")}`, "about:blank"
  ], { stdio: "ignore" });
  const activePortPath = path.join(temp, "edge-profile", "DevToolsActivePort");
  let devtoolsPort;
  for (let i = 0; i < 100; i++) {
    try {
      devtoolsPort = Number((await readFile(activePortPath, "utf8")).split(/\r?\n/)[0]);
      if (devtoolsPort) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(devtoolsPort, "Edge did not expose its DevTools endpoint.");
  const targets = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`).then(r => r.json());
  const page = targets.find(item => item.type === "page");
  assert.ok(page?.webSocketDebuggerUrl, "Edge page target is unavailable.");
  cdp = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    cdp.once("open", resolve);
    cdp.once("error", reject);
  });
  let sequence = 0;
  const pending = new Map();
  cdp.on("message", raw => {
    const message = JSON.parse(String(raw));
    if (message.method === "Page.javascriptDialogOpening") {
      cdp.send(JSON.stringify({ id: ++sequence, method: "Page.handleJavaScriptDialog", params: { accept: true } }));
    }
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result ?? {});
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    cdp.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text ?? "Browser evaluation failed.");
    return result.result?.value;
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: base });
  const waitFor = async (expression, label) => {
    for (let i = 0; i < 150; i++) {
      const value = await evaluate(expression);
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const debug = await evaluate("JSON.stringify({status: document.querySelector('#project-graph-status')?.textContent, result: document.querySelector('#project-graph-result')?.innerText?.slice(0, 1600)})");
    throw new Error("Timed out waiting for " + label + ": " + debug + " (worker calls: " + workerCalls + ")");
  };
  await waitFor("document.readyState === 'complete' && !!document.querySelector('[data-nav=projects]')", "project navigation");
  await evaluate("window.confirm = () => true");
  await evaluate("document.querySelector('[data-nav=projects]').click()");
  await waitFor("!document.querySelector('#project-graphs-view').hidden", "project workspace");
  const executionStatus = await waitFor("document.querySelector('#project-execution-status').textContent.trim()", "execution policy status");
  assert.match(executionStatus, /enabled/);
  await evaluate("document.querySelector('#project-graph-objective').value = 'Deliver a bounded, verified browser acceptance artifact.'; document.querySelector('#project-graph-form').requestSubmit()");
  await waitFor("document.querySelector('#project-graph-status').textContent.includes('Proposal persisted')", "persisted proposal");
  const proposalState = await evaluate("document.querySelector('#project-graph-result').innerText");
  assert.match(proposalState, /Project proposal/i);
  await evaluate("document.querySelector('#project-graph-approve').click()");
  await waitFor("document.querySelector('#project-graph-start').disabled === false", "approved project control");
  await evaluate("document.querySelector('#project-graph-start').click()");
  await waitFor("document.querySelector('#project-graph-dispatch').disabled === false", "running project dispatch control");
  assert.equal(workerCalls, 0, "Project start must not dispatch any worker calls.");
  await evaluate("document.querySelector('#project-graph-dispatch').click()");
  await waitFor("document.querySelector('#project-graph-result').innerText.toLowerCase().includes('completed')", "completed task state");
  assert.ok(workerCalls > 0, "Explicit dispatch did not invoke the mock worker.");
  const automatedVerifyButton = await waitFor("Array.from(document.querySelectorAll('#project-graph-result button')).find(button => button.textContent.trim() === 'Run automated verification')", "automated phase verification control");
  assert.ok(automatedVerifyButton);
  await evaluate("Array.from(document.querySelectorAll('#project-graph-result button')).find(button => button.textContent.trim() === 'Run automated verification').click()");
  await waitFor("document.querySelector('#project-graph-status').textContent.includes('Trusted automated phase verification: passed')", "trusted automated phase verification");
  const completeButton = await waitFor("Array.from(document.querySelectorAll('#project-graph-result button')).find(button => button.textContent.includes('Submit phase for milestone review'))", "phase completion control");
  assert.ok(completeButton);
  await evaluate("Array.from(document.querySelectorAll('#project-graph-result button')).find(button => button.textContent.includes('Submit phase for milestone review')).click()");
  await waitFor("Array.from(document.querySelectorAll('#project-graph-result button')).some(button => button.textContent.trim() === 'Accept')", "milestone acceptance control");
  await evaluate("Array.from(document.querySelectorAll('#project-graph-result button')).find(button => button.textContent.trim() === 'Accept').click()");
  await waitFor("document.querySelector('#project-graph-status').textContent.includes('Milestone review recorded: accept')", "accepted milestone status");
  await waitFor("Array.from(document.querySelectorAll('#project-graph-result button')).some(button => button.textContent.trim() === 'Start next phase')", "dependent phase start control");
  await evaluate("Array.from(document.querySelectorAll('#project-graph-result button')).find(button => button.textContent.trim() === 'Start next phase').click()");
  await waitFor("document.querySelector('#project-graph-status').textContent.includes('Dependent phase started')", "dependent phase start response");
  assert.equal(workerCalls, 1, "Starting the dependent phase must not dispatch its task.");
  await evaluate("document.querySelector('#project-graph-dispatch').click()");
  await waitFor("Array.from(document.querySelectorAll('#project-graph-result .project-task')).some(task => task.innerText.includes('Synthesize candidate') && task.innerText.includes('Completed'))", "dependent task completion");
  assert.equal(workerCalls, 2, "The second task should run only after explicit dispatch.");
  await waitFor("Array.from(document.querySelectorAll('#project-graph-result button')).some(button => button.textContent.includes('Submit phase for milestone review'))", "dependent phase completion control");
  await evaluate("Array.from(document.querySelectorAll('#project-graph-result button')).find(button => button.textContent.includes('Submit phase for milestone review')).click()");
  await waitFor("Array.from(document.querySelectorAll('#project-graph-result button')).some(button => button.textContent.trim() === 'Accept')", "final milestone acceptance control");
  await evaluate("Array.from(document.querySelectorAll('#project-graph-result button')).find(button => button.textContent.trim() === 'Accept').click()");
  await waitFor("document.querySelector('#project-graph-status').textContent.includes('Milestone review recorded: accept')", "final milestone acceptance");
  const finalText = await evaluate("document.querySelector('#project-graph-result').innerText");
  assert.match(finalText, /accept/);
  assert.match(finalText, /completed/i);
  assert.equal((await fetch(base + "/api/project-execution/status").then(r => r.json())).enabled, true);
  console.log(JSON.stringify({ result: "passed", browser: "Edge headless", workerCalls, executionStatus, projectSummary: finalText.slice(0, 700) }, null, 2));
} finally {
  try { cdp?.close(); } catch {}
  if (browser && browser.exitCode === null) {
    try { browser.kill(); } catch {}
    await Promise.race([
      once(browser, "exit").catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 5000))
    ]);
  }
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  for (let attempt = 0; attempt < 5; attempt++) {
    try { await rm(temp, { recursive: true, force: true }); break; }
    catch (error) {
      if (attempt === 4) throw error;
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
}
