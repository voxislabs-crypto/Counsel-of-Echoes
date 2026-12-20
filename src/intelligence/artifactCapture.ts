import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  artifactManifestSchema,
  engineeringScopeContractSchema,
  type ArtifactManifest,
  type EngineeringScopeContract
} from "./collaborationSchemas.js";

const execFileAsync = promisify(execFile);
const SECRET_PATH = /(^|\/)(\.env(\..*)?|.*(credential|secret|private[-_]?key|id_rsa).*)$/i;
const GIT_ENV_OVERRIDES = [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE",
  "GIT_PREFIX", "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM"
];

export type CapturedArtifact = Readonly<{
  path: string;
  content: string;
  sha256: string;
  byteLength: number;
  lineCount: number;
}>;

export type ArtifactSnapshot = Readonly<{
  manifest: ArtifactManifest;
  artifacts: readonly CapturedArtifact[];
}>;

export type ArtifactCaptureErrorCode =
  | "scope_not_approved"
  | "repository_read_not_authorized"
  | "base_commit_mismatch"
  | "empty_artifact_scope"
  | "repository_unavailable"
  | "capture_rejected";

export class ArtifactCaptureError extends Error {
  constructor(message: string, readonly code: ArtifactCaptureErrorCode) {
    super(message);
    this.name = "ArtifactCaptureError";
  }
}

/** Captures one bounded immutable view for all Counsel seats. No repository writes or execution. */
export async function captureArtifactSnapshot(input: {
  repository: string;
  scope: EngineeringScopeContract;
  capturedAt?: string;
}): Promise<ArtifactSnapshot> {
  const scope = engineeringScopeContractSchema.parse(input.scope);
  if (scope.scopeStatus !== "approved") {
    throw new ArtifactCaptureError("Artifact capture requires an approved engineering scope.", "scope_not_approved");
  }
  if (!scope.authorization.readRepository) {
    throw new ArtifactCaptureError("The approved scope does not authorize repository reads.", "repository_read_not_authorized");
  }
  if (scope.artifactScope.includePaths.length === 0) {
    throw new ArtifactCaptureError("At least one explicit repository-relative include path is required.", "empty_artifact_scope");
  }

  let root: string;
  try {
    root = await realpath(input.repository);
  } catch {
    throw new ArtifactCaptureError("Repository root is unavailable.", "repository_unavailable");
  }
  const head = await gitHead(root);
  if (scope.repository.baseCommit && head !== scope.repository.baseCommit) {
    throw new ArtifactCaptureError(
      "Repository HEAD " + (head ?? "(unavailable)") + " does not match approved base commit " + scope.repository.baseCommit + ".",
      "base_commit_mismatch"
    );
  }

  let tracked: string[];
  try {
    tracked = await listTracked(root);
  } catch {
    throw new ArtifactCaptureError("Unable to enumerate tracked repository artifacts.", "repository_unavailable");
  }

  const included = tracked
    .filter((relative) => matchesInclude(relative, scope.artifactScope.includePaths))
    .filter((relative) => !matchesExclude(relative, scope.artifactScope.excludePaths))
    .sort((a, b) => a.localeCompare(b));

  const maxFiles = scope.artifactScope.maxFiles;
  const maxBytes = Math.min(scope.artifactScope.maxBytes, scope.budgets.maxArtifactBytes);
  const artifacts: CapturedArtifact[] = [];
  const manifestFiles: ArtifactManifest["files"] = [];
  const omissions: ArtifactManifest["omissions"] = [];
  let totalBytes = 0;

  for (const relative of included) {
    if (artifacts.length >= maxFiles) {
      omissions.push({ path: relative, reason: "File-count budget reached." });
      continue;
    }
    if (isSensitivePath(relative)) {
      omissions.push({ path: relative, reason: "Sensitive path excluded by capture policy." });
      continue;
    }
    const captured = await readRepositoryFile(root, relative);
    if (captured === null) {
      omissions.push({ path: relative, reason: "File was unavailable, unsafe, binary, or changed during capture." });
      continue;
    }
    const redacted = redactSensitiveValues(captured);
    const bytes = Buffer.byteLength(redacted, "utf8");
    if (totalBytes + bytes > maxBytes) {
      omissions.push({ path: relative, reason: "Artifact byte budget reached." });
      continue;
    }

    const sha256 = digest(redacted);
    const lineCount = redacted.length === 0 ? 0 : redacted.split(/\r\n|\n|\r/).length;
    artifacts.push(Object.freeze({ path: relative, content: redacted, sha256, byteLength: bytes, lineCount }));
    manifestFiles.push({ path: relative, sha256, byteLength: bytes, language: languageFor(relative), lineCount });
    totalBytes += bytes;
  }

  if (artifacts.length === 0) {
    throw new ArtifactCaptureError("No eligible text artifacts were captured within the approved scope.", "capture_rejected");
  }
  if (omissions.length > 0 && !scope.artifactScope.allowPartial) {
    throw new ArtifactCaptureError("Artifact capture was incomplete and the approved scope disallows partial snapshots.", "capture_rejected");
  }

  const manifestBody = {
    schemaVersion: 1 as const,
    snapshotId: "snapshot_" + randomUUID(),
    repositoryId: scope.repository.repositoryId,
    baseCommit: head,
    capturedAt: input.capturedAt ?? new Date().toISOString(),
    files: manifestFiles,
    capturePolicy: { maxFiles, maxBytes, redacted: true },
    captureStatus: omissions.length === 0 ? "complete" as const : "partial" as const,
    omissions
  };
  const manifest = artifactManifestSchema.parse({
    ...manifestBody,
    manifestHash: digest(JSON.stringify({
      repositoryId: manifestBody.repositoryId,
      baseCommit: manifestBody.baseCommit,
      files: manifestBody.files,
      capturePolicy: manifestBody.capturePolicy
    }))
  });

  return deepFreeze({
    manifest,
    artifacts
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** All seats receive the exact same immutable artifact collection. */
export function artifactSnapshotForSeat(snapshot: ArtifactSnapshot): readonly CapturedArtifact[] {
  return snapshot.artifacts;
}

function matchesInclude(relative: string, includePaths: string[]): boolean {
  return includePaths.some((entry) => {
    const normalized = normalizeRelative(entry);
    return relative === normalized || relative.startsWith(normalized + "/");
  });
}

function matchesExclude(relative: string, excludePaths: string[]): boolean {
  return excludePaths.some((entry) => {
    const normalized = normalizeRelative(entry);
    return relative === normalized || relative.startsWith(normalized + "/");
  });
}

function normalizeRelative(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
}

function isSensitivePath(relative: string): boolean {
  return relative.split("/").some((part) => SECRET_PATH.test("/" + part));
}

async function readRepositoryFile(root: string, relative: string): Promise<string | null> {
  const normalized = normalizeRelative(relative);
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)
    || normalized.split("/").some((part) => !part || part === "." || part === "..")) return null;

  const full = path.resolve(root, ...normalized.split("/"));
  let before;
  try {
    before = await lstat(full);
  } catch {
    return null;
  }
  if (!before.isFile() || before.isSymbolicLink()) return null;
  let real: string;
  try {
    real = await realpath(full);
  } catch {
    return null;
  }
  const escaped = path.relative(root, real);
  if (escaped.startsWith("..") || path.isAbsolute(escaped)) return null;

  try {
    const buffer = await readFile(full);
    const after = await lstat(full);
    if (!after.isFile() || after.isSymbolicLink()
      || before.size !== after.size || before.mtimeMs !== after.mtimeMs
      || buffer.length !== after.size || buffer.includes(0)) return null;
    return buffer.toString("utf8");
  } catch {
    return null;
  }
}

function redactSensitiveValues(content: string): string {
  return content
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|client[_-]?secret)\b(\s*[:=]\s*)(["']?)[^\s"' ;,]+\3/gi, "$1$2[REDACTED]");
}

function languageFor(relative: string): string | null {
  const extension = path.posix.extname(relative).toLowerCase();
  const languages: Record<string, string> = {
    ".ts": "typescript", ".tsx": "typescript", ".js": "javascript", ".jsx": "javascript",
    ".json": "json", ".md": "markdown", ".py": "python", ".rs": "rust", ".go": "go",
    ".java": "java", ".cs": "csharp", ".yml": "yaml", ".yaml": "yaml", ".toml": "toml",
    ".sql": "sql", ".html": "html", ".css": "css", ".sh": "shell", ".ps1": "powershell"
  };
  return languages[extension] ?? (extension ? extension.slice(1) : null);
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function listTracked(repository: string): Promise<string[]> {
  const { stdout } = await execFileAsync("git", ["-C", repository, "ls-files", "-z"], {
    windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024, env: gitEnv()
  });
  return stdout.split("\0").map((item) => item.replace(/\\/g, "/"))
    .filter((item) => item && !item.split("/").includes(".."));
}

async function gitHead(repository: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", repository, "rev-parse", "HEAD"], {
      windowsHide: true, timeout: 10000, maxBuffer: 64 * 1024, env: gitEnv()
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of GIT_ENV_OVERRIDES) delete env[key];
  return env;
}
