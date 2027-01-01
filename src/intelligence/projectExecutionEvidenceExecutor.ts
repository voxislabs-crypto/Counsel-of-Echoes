import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type ProjectAutomatedTestProfile = Readonly<{
  profileId: string;
  executable: string;
  args: readonly string[];
  contractIdPrefixes: readonly string[];
  inputFileName: string;
  timeoutMs: number;
  maxOutputBytes: number;
}>;

export type ProjectExecutionEvidenceVerdict = Readonly<{
  result: "passed" | "failed" | "blocked";
  note: string;
  evidence: Uint8Array;
}>;

/**
 * Runs only host-configured automated-test profiles. The project graph,
 * criterion description, worker, and browser cannot supply a command or path.
 * Profiles use an absolute executable, fixed arguments, a fresh temporary
 * directory, no shell, a bounded timeout, and bounded captured output.
 *
 * This is suitable for non-executing checks such as compilers and linters.
 * Runtime smoke execution is intentionally not supported here: that requires
 * an OS/container sandbox with an explicit resource and network policy.
 */
export class ProjectExecutionEvidenceExecutor {
  private readonly profiles: readonly ProjectAutomatedTestProfile[];

  constructor(profiles: readonly ProjectAutomatedTestProfile[]) {
    const ids = new Set<string>();
    for (const profile of profiles) {
      if (!profile.profileId.trim() || profile.profileId.length > 120 || ids.has(profile.profileId)) {
        throw new Error("Automated-test profile IDs must be non-empty and unique.");
      }
      ids.add(profile.profileId);
      if (!path.isAbsolute(profile.executable) || profile.args.some((arg) => typeof arg !== "string" || arg.length > 2000)) {
        throw new Error("Automated-test profiles require an absolute executable and fixed string arguments.");
      }
      if (!Array.isArray(profile.contractIdPrefixes) || profile.contractIdPrefixes.length === 0 ||
          profile.contractIdPrefixes.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(id))) {
        throw new Error("Automated-test profiles require explicit valid output-contract allowlists.");
      }
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(profile.inputFileName) ||
          !Number.isInteger(profile.timeoutMs) || profile.timeoutMs < 1000 || profile.timeoutMs > 120_000 ||
          !Number.isInteger(profile.maxOutputBytes) || profile.maxOutputBytes < 1024 || profile.maxOutputBytes > 1_000_000) {
        throw new Error("Automated-test profile limits or input filename are invalid.");
      }
    }
    this.profiles = Object.freeze(profiles.map((profile) => Object.freeze({
      ...profile,
      args: Object.freeze([...profile.args]),
      contractIdPrefixes: Object.freeze([...profile.contractIdPrefixes])
    })));
  }

  async verify(input: Readonly<{
    method: string;
    contractId: string;
    artifact: Uint8Array;
  }>): Promise<ProjectExecutionEvidenceVerdict> {
    if (input.method === "runtime_smoke") {
      return {
        result: "blocked",
        note: "Runtime smoke verification requires a separately configured OS/container sandbox; the bounded compiler/test runner does not execute project code.",
        evidence: Buffer.from("runtime_smoke: blocked; sandbox executor unavailable", "utf8")
      };
    }
    if (input.method !== "automated_test") {
      return {
        result: "blocked",
        note: "Execution evidence executor does not support this verification method.",
        evidence: Buffer.from("unsupported verification method", "utf8")
      };
    }
    if (input.artifact.byteLength === 0) {
      return { result: "failed", note: "Automated test input artifact is empty.", evidence: Buffer.from("empty input artifact") };
    }
    const profiles = this.profiles.filter((profile) =>
      profile.contractIdPrefixes.some((prefix) => input.contractId.startsWith(prefix))
    );
    if (profiles.length === 0) {
      return {
        result: "blocked",
        note: "No host-configured automated-test profile matches output contract " + input.contractId + ".",
        evidence: Buffer.from("automated_test: blocked; no profile matches output contract " + input.contractId, "utf8")
      };
    }

    const results: Array<{ profileId: string; code: number | null; timedOut: boolean; output: string; truncated: boolean }> = [];
    for (const profile of profiles) {
      results.push(await this.runProfile(profile, input.artifact));
    }
    const failed = results.some((item) => item.timedOut || item.truncated || item.code !== 0);
    const evidence = Buffer.from(JSON.stringify({
      schemaVersion: 1,
      kind: "coe-automated-test-evidence",
      contractId: input.contractId,
      inputSha256: createHash("sha256").update(input.artifact).digest("hex"),
      recordedAt: new Date().toISOString(),
      profiles: results
    }), "utf8");
    return {
      result: failed ? "failed" : "passed",
      note: (failed ? "Automated test profile failure. " : "All configured automated-test profiles passed. ") +
        results.map((item) => item.profileId + ": " +
          (item.timedOut ? "timed out" : item.truncated ? "output limit exceeded" : "exit " + item.code)).join("; "),
      evidence
    };
  }

  private async runProfile(profile: ProjectAutomatedTestProfile, artifact: Uint8Array) {
    const workspace = await mkdtemp(path.join(os.tmpdir(), "coe-verify-"));
    try {
      await writeFile(path.join(workspace, profile.inputFileName), artifact, { flag: "wx" });
      return await new Promise<{
        profileId: string; code: number | null; timedOut: boolean; output: string; truncated: boolean
      }>((resolve) => {
        let output = "";
        let outputBytes = 0;
        let timedOut = false;
        let truncated = false;
        let settled = false;
        const child = spawn(profile.executable, [...profile.args], {
          cwd: workspace,
          shell: false,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: process.env.PATH ?? "",
            SystemRoot: process.env.SystemRoot ?? "",
            WINDIR: process.env.WINDIR ?? "",
            TEMP: workspace,
            TMP: workspace,
            HOME: workspace,
            USERPROFILE: workspace,
            CI: "1"
          }
        });
        const finish = (code: number | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ profileId: profile.profileId, code, timedOut, output, truncated });
        };
        const collect = (chunk: Buffer) => {
          if (settled) return;
          const remaining = profile.maxOutputBytes - outputBytes;
          if (chunk.byteLength > remaining) {
            output += chunk.subarray(0, Math.max(0, remaining)).toString("utf8");
            outputBytes = profile.maxOutputBytes;
            truncated = true;
            child.kill();
            return;
          }
          output += chunk.toString("utf8");
          outputBytes += chunk.byteLength;
        };
        child.stdout.on("data", collect);
        child.stderr.on("data", collect);
        child.on("error", () => finish(null));
        child.on("close", (code) => finish(code));
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill();
        }, profile.timeoutMs);
      });
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
}
