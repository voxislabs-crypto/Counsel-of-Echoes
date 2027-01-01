import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { ProjectExecutionEvidenceExecutor } from "./projectExecutionEvidenceExecutor.js";

function typecheckProfile() {
  return {
    profileId: "test-typescript-strict",
    contractIdPrefixes: ["source_code"],
    executable: process.execPath,
    args: [
      path.resolve(process.cwd(), "node_modules", "typescript", "bin", "tsc"),
      "--noEmit", "--strict", "--target", "ES2022",
      "--module", "NodeNext", "--moduleResolution", "NodeNext",
      "--pretty", "false", "candidate.ts"
    ],
    inputFileName: "candidate.ts",
    timeoutMs: 30_000,
    maxOutputBytes: 100_000
  } as const;
}

test("host-configured automated test profile executes against an isolated artifact copy", async () => {
  const executor = new ProjectExecutionEvidenceExecutor([typecheckProfile()]);
  const verdict = await executor.verify({
    method: "automated_test",
    contractId: "source_code",
    artifact: Buffer.from('const message: string = "valid";\n')
  });
  assert.equal(verdict.result, "passed");
  assert.match(verdict.note, /all configured automated-test profiles passed/i);
  const evidence = Buffer.from(verdict.evidence).toString("utf8");
  assert.match(evidence, /test-typescript-strict/);
  assert.match(evidence, /inputSha256/);
});

test("automated test profile records compiler failures as failed rather than passed", async () => {
  const executor = new ProjectExecutionEvidenceExecutor([typecheckProfile()]);
  const verdict = await executor.verify({
    method: "automated_test",
    contractId: "source_code",
    artifact: Buffer.from("const count: string = 42;\n")
  });
  assert.equal(verdict.result, "failed");
  assert.match(verdict.note, /exit 2/);
});

test("runtime smoke remains blocked without a sandboxed runtime provider", async () => {
  const executor = new ProjectExecutionEvidenceExecutor([typecheckProfile()]);
  const verdict = await executor.verify({
    method: "runtime_smoke",
    contractId: "source_code",
    artifact: Buffer.from("export const value = 1;")
  });
  assert.equal(verdict.result, "blocked");
  assert.match(verdict.note, /sandbox/i);
});

test("automated tests remain blocked when no host profile is configured", async () => {
  const executor = new ProjectExecutionEvidenceExecutor([]);
  const verdict = await executor.verify({
    method: "automated_test",
    contractId: "source_code",
    artifact: Buffer.from("const value = 1;")
  });
  assert.equal(verdict.result, "blocked");
  assert.match(verdict.note, /no host-configured automated-test profile matches output contract/i);
});

test("automated test profiles reject relative executables and unsafe input filenames", () => {
  assert.throws(() => new ProjectExecutionEvidenceExecutor([{
    ...typecheckProfile(),
    executable: "node"
  }]), /absolute executable/);
  assert.throws(() => new ProjectExecutionEvidenceExecutor([{
    ...typecheckProfile(),
    inputFileName: "../escape.ts"
  }]), /input filename/);
});

test("automated test profile timeout is recorded as failure", async () => {
  const executor = new ProjectExecutionEvidenceExecutor([{
    profileId: "timeout-fixture",
    contractIdPrefixes: ["source_code"],
    executable: process.execPath,
    args: ["-e", "setTimeout(() => process.exit(0), 5000)"],
    inputFileName: "candidate.txt",
    timeoutMs: 1000,
    maxOutputBytes: 1024
  }]);
  const verdict = await executor.verify({ method: "automated_test", contractId: "source_code", artifact: Buffer.from("fixture") });
  assert.equal(verdict.result, "failed");
  assert.match(verdict.note, /timed out/);
});

test("automated test profile output overflow is recorded as failure", async () => {
  const executor = new ProjectExecutionEvidenceExecutor([{
    profileId: "output-fixture",
    contractIdPrefixes: ["source_code"],
    executable: process.execPath,
    args: ["-e", "process.stdout.write('x'.repeat(5000))"],
    inputFileName: "candidate.txt",
    timeoutMs: 5000,
    maxOutputBytes: 1024
  }]);
  const verdict = await executor.verify({ method: "automated_test", contractId: "source_code", artifact: Buffer.from("fixture") });
  assert.equal(verdict.result, "failed");
  assert.match(verdict.note, /output limit exceeded/);
});

test("automated test profiles run only for their host-approved output contracts", async () => {
  const executor = new ProjectExecutionEvidenceExecutor([typecheckProfile()]);
  const verdict = await executor.verify({
    method: "automated_test",
    contractId: "documentation",
    artifact: Buffer.from("This is documentation, not TypeScript.")
  });
  assert.equal(verdict.result, "blocked");
  assert.match(verdict.note, /no host-configured automated-test profile matches output contract/i);
});
