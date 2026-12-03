import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const guard = path.resolve("scripts/check-staged-secrets.mjs");

for (const stagedPath of [
  ".env.local",
  "config.production.env",
  "data/providers/registry.json",
  "data/settings/seat-bindings.json",
  "local/secrets.json",
]) {
  test(`staged-secret guard blocks ${stagedPath}`, async () => {
    const directory = await makeRepository(stagedPath);
    try {
      const result = runGuard(directory);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Refusing staged local credential/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test("staged-secret guard allows ordinary source and .env.example", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-secret-guard-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: directory });
    await writeFile(
      path.join(directory, ".env.example"),
      "API_KEY=replace-me\n",
    );
    await writeFile(path.join(directory, "README.md"), "safe\n");
    execFileSync("git", ["add", ".env.example", "README.md"], {
      cwd: directory,
    });

    const result = runGuard(directory);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /No staged provider stores/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function makeRepository(stagedPath) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-secret-guard-"));
  execFileSync("git", ["init", "-q"], { cwd: directory });
  const filePath = path.join(directory, stagedPath);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, "sensitive\n");
  execFileSync("git", ["add", "--force", "--", stagedPath], { cwd: directory });
  return directory;
}

function runGuard(cwd) {
  return spawnSync(process.execPath, [guard], { cwd, encoding: "utf8" });
}
