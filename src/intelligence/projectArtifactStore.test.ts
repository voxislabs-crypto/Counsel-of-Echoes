import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ProjectArtifactStore, type ProjectArtifactScope } from "./projectArtifactStore.js";

const scope: ProjectArtifactScope = {
  runId: "run_artifact_01",
  projectId: "project_artifact_01",
  taskId: "task_artifact_01",
  attempt: 1,
  contractId: "deliverable_01"
};

async function withStore(callback: (store: ProjectArtifactStore, root: string, artifactRoot: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "coe-artifact-store-"));
  const artifactRoot = path.join(root, "artifacts");
  try {
    await callback(new ProjectArtifactStore(artifactRoot), root, artifactRoot);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("project artifact store persists bytes and verifies their digest on read", async () => {
  await withStore(async (store) => {
    const bytes = Buffer.from("verified deliverable\n", "utf8");
    const stored = await store.put(scope, bytes);
    assert.match(stored.artifactRef, /^coe-artifact:[a-f0-9]{64}:[a-f0-9]{64}$/);
    assert.equal(stored.byteLength, bytes.length);
    assert.deepEqual(await store.read(scope, stored.artifactRef), bytes);
  });
});

test("project artifact references are isolated by run, project, task, attempt, and contract", async () => {
  await withStore(async (store) => {
    const stored = await store.put(scope, Buffer.from("scoped"));
    await assert.rejects(
      () => store.read({ ...scope, attempt: 2 }, stored.artifactRef),
      /outside the requested task-attempt scope/
    );
    await assert.rejects(
      () => store.read({ ...scope, projectId: "project_other_01" }, stored.artifactRef),
      /outside the requested task-attempt scope/
    );
  });
});

test("project artifact store rejects malformed references and oversized content", async () => {
  await withStore(async (store, _root, artifactRoot) => {
    await assert.rejects(() => store.read(scope, "artifact:../../state.json"), /malformed/);
    const limited = new ProjectArtifactStore(path.join(path.dirname(artifactRoot), "limited"), {
      maxArtifactBytes: 3
    });
    await assert.rejects(() => limited.put(scope, Buffer.from("four")), /exceeds the configured byte limit/);
  });
});

test("project artifact store detects modified artifact bytes", async () => {
  await withStore(async (store, _root, artifactRoot) => {
    const stored = await store.put(scope, Buffer.from("original bytes"));
    const root = artifactRoot;
    const scopeHash = stored.artifactRef.split(":")[1]!;
    const digest = stored.artifactRef.split(":")[2]!;
    const artifactPath = path.join(root, scopeHash.slice(0, 2), scopeHash, digest + ".artifact");
    await writeFile(artifactPath, "tampered bytes");
    await assert.rejects(() => store.read(scope, stored.artifactRef), /integrity or scope validation failed/);
  });
});
