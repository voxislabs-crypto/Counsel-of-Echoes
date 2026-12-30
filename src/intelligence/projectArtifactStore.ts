import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export type ProjectArtifactScope = Readonly<{
  runId: string;
  projectId: string;
  taskId: string;
  attempt: number;
  contractId: string;
}>;

export type StoredProjectArtifact = Readonly<{
  artifactRef: string;
  sha256: string;
  byteLength: number;
}>;

type ArtifactMetadata = {
  schemaVersion: 1;
  scope: ProjectArtifactScope;
  sha256: string;
  byteLength: number;
};

const REF_PATTERN = /^coe-artifact:([a-f0-9]{64}):([a-f0-9]{64})$/;
const DEFAULT_MAX_BYTES = 1_048_576;

/**
 * Durable, content-addressed artifact storage scoped to one PEG task attempt
 * and output contract. The store never accepts caller-selected filesystem paths.
 */
export class ProjectArtifactStore {
  private readonly maxArtifactBytes: number;

  constructor(
    private readonly rootDirectory: string,
    options: { maxArtifactBytes?: number } = {}
  ) {
    this.maxArtifactBytes = options.maxArtifactBytes ?? DEFAULT_MAX_BYTES;
    if (!Number.isInteger(this.maxArtifactBytes) || this.maxArtifactBytes < 1 || this.maxArtifactBytes > 50_000_000) {
      throw new Error("Project artifact byte limit must be between 1 and 50,000,000.");
    }
  }

  async put(scopeInput: ProjectArtifactScope, content: Uint8Array): Promise<StoredProjectArtifact> {
    const scope = validateScope(scopeInput);
    const bytes = Buffer.from(content);
    if (bytes.length === 0 || bytes.length > this.maxArtifactBytes) {
      throw new Error("Project artifact is empty or exceeds the configured byte limit.");
    }

    const root = await this.ensureRoot();
    const scopeHash = digest(JSON.stringify(scope));
    const sha256 = digest(bytes);
    const directory = path.join(root, scopeHash.slice(0, 2), scopeHash);
    await mkdir(directory, { recursive: true });
    await this.assertConfinedDirectory(root, directory);

    const artifactPath = path.join(directory, sha256 + ".artifact");
    const metadataPath = path.join(directory, sha256 + ".json");
    await writeAtomicIfMissing(artifactPath, bytes);
    const metadata: ArtifactMetadata = {
      schemaVersion: 1,
      scope,
      sha256,
      byteLength: bytes.length
    };
    await writeAtomicIfMissing(metadataPath, Buffer.from(JSON.stringify(metadata), "utf8"));

    const artifactRef = `coe-artifact:${scopeHash}:${sha256}`;
    const persisted = await this.read(scope, artifactRef);
    if (!persisted.equals(bytes)) throw new Error("Persisted project artifact bytes do not match the submitted content.");
    return Object.freeze({ artifactRef, sha256, byteLength: bytes.length });
  }

  async read(scopeInput: ProjectArtifactScope, artifactRef: string): Promise<Buffer> {
    const scope = validateScope(scopeInput);
    const match = REF_PATTERN.exec(artifactRef);
    if (!match) throw new Error("Project artifact reference is malformed.");
    const [, scopeHash, sha256] = match;
    if (scopeHash !== digest(JSON.stringify(scope))) {
      throw new Error("Project artifact reference is outside the requested task-attempt scope.");
    }

    const root = await this.ensureRoot();
    const directory = path.join(root, scopeHash.slice(0, 2), scopeHash);
    await this.assertConfinedDirectory(root, directory);
    const artifactPath = path.join(directory, sha256 + ".artifact");
    const metadataPath = path.join(directory, sha256 + ".json");
    const [artifactInfo, metadataInfo] = await Promise.all([lstat(artifactPath), lstat(metadataPath)]);
    if (!artifactInfo.isFile() || artifactInfo.isSymbolicLink() ||
        !metadataInfo.isFile() || metadataInfo.isSymbolicLink()) {
      throw new Error("Project artifact or metadata is not a regular file.");
    }

    const [bytes, rawMetadata] = await Promise.all([readFile(artifactPath), readFile(metadataPath, "utf8")]);
    const metadata = parseMetadata(rawMetadata);
    if (JSON.stringify(metadata.scope) !== JSON.stringify(scope) ||
        metadata.sha256 !== sha256 ||
        metadata.byteLength !== bytes.length ||
        digest(bytes) !== sha256) {
      throw new Error("Project artifact integrity or scope validation failed.");
    }
    return bytes;
  }

  private async ensureRoot(): Promise<string> {
    await mkdir(this.rootDirectory, { recursive: true });
    const root = await realpath(this.rootDirectory);
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error("Project artifact root must be a regular directory.");
    }
    return root;
  }

  private async assertConfinedDirectory(root: string, directory: string): Promise<void> {
    const directoryInfo = await lstat(directory);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
      throw new Error("Project artifact scope path must be a regular directory.");
    }
    const resolved = await realpath(directory);
    const relative = path.relative(root, resolved);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("Project artifact directory escaped its configured root.");
    }
    const info = await lstat(resolved);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error("Project artifact scope path must be a regular directory.");
    }
  }
}

function validateScope(input: ProjectArtifactScope): ProjectArtifactScope {
  const values = [input.runId, input.projectId, input.taskId, input.contractId];
  if (values.some((value) => typeof value !== "string" || value.trim().length < 8 || value.length > 160) ||
      !Number.isInteger(input.attempt) || input.attempt < 1 || input.attempt > 10) {
    throw new Error("Project artifact scope is invalid.");
  }
  return Object.freeze({
    runId: input.runId.trim(),
    projectId: input.projectId.trim(),
    taskId: input.taskId.trim(),
    attempt: input.attempt,
    contractId: input.contractId.trim()
  });
}

function parseMetadata(raw: string): ArtifactMetadata {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("Project artifact metadata is not valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Project artifact metadata has an invalid shape.");
  }
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1 || typeof record.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.sha256) || !Number.isInteger(record.byteLength) ||
      !record.scope || typeof record.scope !== "object") {
    throw new Error("Project artifact metadata failed schema validation.");
  }
  return record as ArtifactMetadata;
}

function digest(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

async function writeAtomicIfMissing(target: string, content: Buffer): Promise<void> {
  try {
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Existing project artifact path is unsafe.");
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const temporary = target + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, content, { flag: "wx" });
    try {
      await rename(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await rm(temporary, { force: true });
    }
  } catch (error) {
    await rm(temporary, { force: true });
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
