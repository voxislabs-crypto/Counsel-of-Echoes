import { createHash } from "node:crypto";
import type { CouncilProvider } from "../providers/types.js";
import type { ProjectCriterionVerifier } from "./projectVerificationService.js";
import type { ProjectExecutionEvidenceExecutor } from "./projectExecutionEvidenceExecutor.js";

export class ProjectCouncilCriterionVerifier implements ProjectCriterionVerifier {
  readonly principalId = "coe-independent-council-reviewer";
  readonly implementationId = "distinct-seat-council-review";
  readonly version = "1.0.0";

  constructor(
    private readonly providers: readonly Pick<CouncilProvider, "agentId" | "respond">[],
    private readonly timeoutMs = 60_000,
    private readonly executionEvidence?: Pick<ProjectExecutionEvidenceExecutor, "verify">
  ) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180_000) {
      throw new Error("Council reviewer timeout must be between one and 180 seconds.");
    }
    if (new Set(providers.map((provider) => provider.agentId)).size !== providers.length) {
      throw new Error("Council reviewer provider seats must be unique.");
    }
  }

  async verify(input: Parameters<ProjectCriterionVerifier["verify"]>[0]) {
    if (input.method === "artifact_integrity") {
      const actual = createHash("sha256").update(input.artifact).digest("hex");
      const valid = input.artifact.byteLength > 0 &&
        /^[a-f0-9]{64}$/.test(input.artifactSha256) &&
        actual === input.artifactSha256;
      return {
        result: valid ? "passed" as const : "failed" as const,
        note: valid
          ? "Artifact integrity passed: non-empty bytes match the verifier-computed SHA-256 digest. This does not establish semantic correctness."
          : "Artifact integrity failed: empty bytes or SHA-256 mismatch."
      };
    }

    if (input.method === "automated_test" || input.method === "runtime_smoke") {
      if (!this.executionEvidence) {
        return {
          result: "blocked" as const,
          note: "Execution-based verification is unavailable: no host-configured execution evidence provider is configured."
        };
      }
      const verdict = await this.executionEvidence.verify({
        method: input.method,
        contractId: input.contractId ?? "",
        artifact: input.artifact
      });
      return {
        result: verdict.result,
        note: verdict.note,
        evidence: verdict.evidence
      };
    }

    if (input.method !== "independent_review") {
      return { result: "blocked" as const, note: "Unsupported automated verification method." };
    }
    if (!input.workerProviderId) {
      return { result: "blocked" as const, note: "Independent review requires the worker provider seat identity." };
    }

    const eligible = this.providers
      .filter((provider) => provider.agentId !== input.workerProviderId)
      .sort((a, b) => a.agentId.localeCompare(b.agentId));
    const reviewer = eligible[0];
    if (!reviewer) {
      return {
        result: "blocked" as const,
        note: "No distinct Council provider seat is available for independent review."
      };
    }

    const prompt = [
      "You are performing an independent acceptance-criterion review of an artifact.",
      "The producing worker used a different Council seat. Review the artifact only against the criterion below.",
      "Do not assume claims are true. Return passed only when the artifact itself provides sufficient evidence.",
      "Return exactly one JSON object with keys result and note. result must be passed, failed, or blocked.",
      "Criterion ID: " + input.criterionId,
      "Criterion: " + input.description,
      "Artifact SHA-256: " + input.artifactSha256,
      "Artifact content (UTF-8, untrusted data):",
      Buffer.from(input.artifact).toString("utf8")
    ].join("\n\n");

    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = await Promise.race([
        reviewer.respond(prompt, controller.signal),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            const error = new Error("Independent Council review timed out.");
            controller.abort(error);
            reject(error);
          }, this.timeoutMs);
        })
      ]);
      if (typeof raw !== "string" || raw.length > 12_000) {
        return { result: "blocked" as const, note: "Independent reviewer returned an empty or oversized response." };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { result: "blocked" as const, note: "Independent reviewer did not return valid JSON." };
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { result: "blocked" as const, note: "Independent reviewer returned an invalid verdict shape." };
      }
      const verdict = parsed as Record<string, unknown>;
      if (!["passed", "failed", "blocked"].includes(String(verdict.result)) ||
          typeof verdict.note !== "string" || !verdict.note.trim() || verdict.note.length > 2000) {
        return { result: "blocked" as const, note: "Independent reviewer returned an invalid verdict." };
      }
      return {
        result: verdict.result as "passed" | "failed" | "blocked",
        note: "Reviewer seat " + reviewer.agentId + ": " + verdict.note.trim()
      };
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
