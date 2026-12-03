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

test("staged-secret guard blocks high-confidence secret content", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-secret-guard-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: directory });
    await writeFile(
      path.join(directory, "ordinary.txt"),
      `token=sk-${"a".repeat(40)}\n`,
    );
    execFileSync("git", ["add", "ordinary.txt"], { cwd: directory });

    const result = runGuard(directory);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ordinary\.txt/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("commit-range secret guard blocks paths committed with --no-verify", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-secret-guard-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: directory });
    configureGit(directory);
    await writeFile(path.join(directory, "README.md"), "baseline\n");
    execFileSync("git", ["add", "README.md"], { cwd: directory });
    execFileSync("git", ["commit", "-m", "baseline"], { cwd: directory });
    const base = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: directory,
      encoding: "utf8",
    }).trim();

    const sensitive = path.join(directory, "data/providers/registry.json");
    await mkdir(path.dirname(sensitive), { recursive: true });
    await writeFile(sensitive, "sensitive\n");
    execFileSync("git", ["add", "--force", "data/providers/registry.json"], {
      cwd: directory,
    });
    execFileSync("git", ["commit", "--no-verify", "-m", "sensitive"], {
      cwd: directory,
    });
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: directory,
      encoding: "utf8",
    }).trim();

    const result = spawnSync(process.execPath, [guard, "--range", base, head], {
      cwd: directory,
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /data\/providers\/registry\.json/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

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

function configureGit(cwd) {
  execFileSync("git", ["config", "user.name", "Guard Test"], { cwd });
  execFileSync("git", ["config", "user.email", "guard@example.test"], { cwd });
}
