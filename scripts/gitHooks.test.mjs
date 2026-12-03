import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const installer = path.resolve("scripts/install-git-hooks.mjs");
const hook = path.resolve(".githooks/pre-commit");
const guard = path.resolve("scripts/check-staged-secrets.mjs");

test("hook installation configures the repository hook path", async () => {
  const directory = await makeRepository();
  try {
    const result = spawnSync(process.execPath, [installer], {
      cwd: directory,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      execFileSync("git", ["config", "--get", "core.hooksPath"], {
        cwd: directory,
        encoding: "utf8",
      }).trim(),
      ".githooks",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("installed pre-commit hook executes the staged-secret guard", async () => {
  const directory = await makeRepository();
  try {
    execFileSync(process.execPath, [installer], { cwd: directory });
    await writeFile(path.join(directory, ".env.local"), "PRIVATE_KEY=value\n");
    execFileSync("git", ["add", "--force", ".env.local"], { cwd: directory });

    const commit = spawnSync("git", ["commit", "-m", "blocked"], {
      cwd: directory,
      encoding: "utf8",
    });
    assert.notEqual(commit.status, 0);
    assert.match(
      `${commit.stdout}\n${commit.stderr}`,
      /Refusing staged local credential/,
    );
    assert.equal(
      spawnSync("git", ["rev-parse", "--verify", "HEAD"], { cwd: directory })
        .status,
      128,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function makeRepository() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-git-hook-"));
  execFileSync("git", ["init", "-q"], { cwd: directory });
  execFileSync("git", ["config", "user.name", "Hook Test"], { cwd: directory });
  execFileSync("git", ["config", "user.email", "hook@example.test"], {
    cwd: directory,
  });
  await mkdir(path.join(directory, ".githooks"));
  await copyFile(hook, path.join(directory, ".githooks/pre-commit"));
  await chmod(path.join(directory, ".githooks/pre-commit"), 0o755);
  await writeFile(
    path.join(directory, "package.json"),
    `${JSON.stringify(
      {
        scripts: {
          "security:check-staged": `node ${JSON.stringify(guard)}`,
        },
      },
      null,
      2,
    )}\n`,
  );
  return directory;
}
