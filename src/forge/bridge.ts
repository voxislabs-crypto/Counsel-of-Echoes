import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { implementationPacketSchema, type ImplementationPacket } from "../contracts/schemas.js";
import { ENGINEERING_TASK_TYPES, type EngineeringTaskType } from "./orchestration.js";

const FORBIDDEN_FLAGS = [
  "--approve",
  "--reject",
  "--apply-verdict",
  "--record-review",
  "--live-developer",
  "--authorize-fallback",
  "--packet",
  "--implement",
  "--execution-policy",
  "--execution-policy-json",
  "--verification-commands",
  "--cleanup-workspace",
  "--run-review",
  "--run-research",
  "--local-analysis",
  "--diagnose-ollama",
  "--resume",
  "--pipeline"
] as const;

const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTHORIZATION)/i;
const KEPT_ENV = new Set([
  "PATH", "Path", "PATHEXT", "SYSTEMROOT", "SystemRoot", "WINDIR", "windir",
  "TEMP", "TMP", "USERPROFILE", "HOME", "HOMEDRIVE", "HOMEPATH",
  "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "COMSPEC", "ComSpec",
  "SYSTEMDRIVE", "SystemDrive", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
  "PROCESSOR_IDENTIFIER", "PROCESSOR_LEVEL", "PROCESSOR_REVISION",
  "OS", "USERNAME", "USERDOMAIN", "USERDOMAIN_ROAMINGPROFILE",
  "OLLAMA_HOST", "OLLAMA_MODELS", "LANG", "LC_ALL",
  "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "DRIVERDATA",
  "PUBLIC", "ALLUSERSPROFILE"
]);

const COMPLETED_OUTCOMES = new Set([
  "investigation_complete",
  "plan_complete",
  "complete",
  "awaiting_approval",
  "approved",
  "success",
  "increment1_complete"
]);

const FAILED_OUTCOMES = new Set([
  "failed",
  "blocked",
  "error",
  "halted",
  "cancelled",
  "rejected"
]);

const MUTATING = new Set<EngineeringTaskType>(["implement", "prototype", "debug"]);
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const OUTPUT_CAP = 200_000;
const STATE_CAP = 1_000_000;
const EXCERPT_CAP = 2000;
const TASK_ID_SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const PROVENANCE_ID_SAFE = /^eng_[A-Za-z0-9_-]{8,100}$/;

export const INVOCATION_LABEL = "Council-Invocation:";

export class ForgeBridgeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "ForgeBridgeError";
  }
}

export type AuthorizedAction = "read" | "implement" | "cloud";

export type EngineeringRequest = {
  objective: string;
  taskType: EngineeringTaskType;
  repository: string;
  reason: string;
  conversationId?: string;
  requestingRole?: string;
  constraints?: string[];
  authorizedActions?: AuthorizedAction[];
  executionBackend?: "local" | "cloud";
  packet?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type EngineeringStatus = "completed" | "failed" | "timed_out" | "cancelled";

export type EngineeringRecord = {
  schema_version: 1;
  task_id: string;
  forge_task_id: string | null;
  conversation_id: string | null;
  requesting_role: string;
  reason: string;
  objective: string;
  task_type: EngineeringTaskType;
  repository: string;
  constraints: string[];
  authorized_actions: AuthorizedAction[];
  execution_mode: "investigation" | "plan" | "direct";
  execution_backend: "local" | "cloud";
  status: EngineeringStatus;
  forge_outcome: string | null;
  verification_status: string | null;
  failure: string | null;
  packet_id: string | null;
  source_run_id: string | null;
  artifacts: string[];
  evidence_excerpt: string;
  promotion_performed: false;
  started_at: string;
  completed_at: string;
};

export type ForgeRunResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
};

export type ForgeInvocation = {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
};

export type ForgeRunner = (invocation: ForgeInvocation) => Promise<ForgeRunResult>;

type BridgeOptions = {
  forgeRoot: string;
  allowedRepositories: string[];
  defaultRepository?: string;
  implementArmed?: boolean;
  pythonExecutable?: string;
  storeDir?: string;
  timeoutMs?: number;
  runner?: ForgeRunner;
  now?: () => string;
  createId?: () => string;
  env?: NodeJS.ProcessEnv;
};

type Prepared = {
  request: Required<Pick<EngineeringRequest, "objective" | "taskType" | "reason">> & EngineeringRequest;
  repository: string;
  actions: AuthorizedAction[];
  backend: "local" | "cloud";
  mode: EngineeringRecord["execution_mode"];
  timeoutMs: number;
  packet: ImplementationPacket | null;
  constraints: string[];
};

export class ForgeBridge {
  readonly defaultRepository: string | null;
  readonly implementArmed: boolean;
  private readonly forgeRoot: string;
  private readonly allowed: ReadonlySet<string>;
  private readonly pythonExecutable: string;
  private readonly storeDir: string;
  private readonly timeoutMs: number;
  private readonly runner: ForgeRunner;
  private readonly now: () => string;
  private readonly createId: () => string;
  private readonly parentEnv: NodeJS.ProcessEnv;
  private readonly claimed = new Set<string>();
  private claimQueue: Promise<void> = Promise.resolve();

  constructor(options: BridgeOptions) {
    if (!options.forgeRoot.trim()) throw new ForgeBridgeError("forge_root", "Forge root is required.");
    this.forgeRoot = path.resolve(options.forgeRoot);
    this.allowed = new Set(options.allowedRepositories.map((item) => path.resolve(item)));
    this.pythonExecutable = options.pythonExecutable?.trim() || "python";
    this.storeDir = path.resolve(options.storeDir ?? path.join(process.cwd(), "data", "forge-tasks"));
    this.timeoutMs = clampTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    this.runner = options.runner ?? runForgeProcess;
    this.now = options.now ?? (() => new Date().toISOString());
    this.createId = options.createId ?? (() => `eng_${randomUUID()}`);
    this.parentEnv = options.env ?? process.env;
    this.implementArmed = options.implementArmed === true;
    const preferred = options.defaultRepository ? path.resolve(options.defaultRepository) : null;
    this.defaultRepository = preferred && this.allowed.has(preferred)
      ? preferred
      : this.allowed.size === 1
        ? [...this.allowed][0]
        : null;
  }

  async arm(): Promise<void> {
    await assertForgeRoot(this.forgeRoot);
    for (const repository of this.allowed) {
      await assertDirectory(repository);
    }
  }

  assertAccepted(request: EngineeringRequest): void {
    this.prepare(request);
  }

  async submit(request: EngineeringRequest): Promise<EngineeringRecord> {
    const prepared = this.prepare(request);
    if (prepared.request.taskType === "test") {
      throw new ForgeBridgeError(
        "test_execution",
        "Forge runs verification inside an authorized implementation. This bridge does not accept shell test commands."
      );
    }
    await assertForgeRoot(this.forgeRoot);
    await assertDirectory(prepared.repository);
    const started = this.now();
    const taskId = this.createId();
    await this.claimTaskId(taskId);
    const invocationId = `coeinv_${randomUUID().replace(/-/g, "")}`;
    const taskText = taskTextFor(prepared, invocationId);
    const args = buildForgeArgs(prepared, taskText);
    assertArgv(args);
    const knownTasks = await snapshotTaskNames(this.forgeRoot);
    try {
      const result = await this.runner({
        command: this.pythonExecutable,
        args,
        cwd: this.forgeRoot,
        env: scrubEnv(this.parentEnv),
        timeoutMs: prepared.timeoutMs,
        signal: request.signal
      });
      const record = await this.recordFrom(taskId, invocationId, knownTasks, prepared, started, result);
      await this.persist(record);
      return record;
    } catch (error) {
      if (!(error instanceof ForgeBridgeError && error.code === "provenance")) this.claimed.delete(taskId);
      throw error;
    }
  }

  private prepare(request: EngineeringRequest): Prepared {
    const objective = request.objective?.trim() ?? "";
    const reason = request.reason?.trim() ?? "";
    if (objective.length < 10 || objective.length > 4000) {
      throw new ForgeBridgeError("objective", "The engineering objective must be between 10 and 4000 characters.");
    }
    if (objective.startsWith("-")) {
      throw new ForgeBridgeError("objective", "The engineering objective cannot look like a Forge flag.");
    }
    if (reason.length < 1 || reason.length > 300) {
      throw new ForgeBridgeError("reason", "The reason for invoking Forge must be between 1 and 300 characters.");
    }
    if (!ENGINEERING_TASK_TYPES.includes(request.taskType)) {
      throw new ForgeBridgeError("task_type", "The engineering task type is not supported.");
    }
    const repository = path.resolve(request.repository ?? "");
    if (!this.allowed.has(repository)) {
      throw new ForgeBridgeError("repository", "The repository is outside the authorized workspace list.");
    }
    const actions = uniqueActions(request.authorizedActions ?? ["read"]);
    if (!actions.includes("read")) actions.unshift("read");
    const backend = request.executionBackend === "cloud" ? "cloud" : "local";
    if (backend === "cloud" && !actions.includes("cloud")) {
      throw new ForgeBridgeError("cloud", "Cloud execution was not authorized.");
    }
    if (MUTATING.has(request.taskType) && !actions.includes("implement")) {
      throw new ForgeBridgeError("implement", "Implementation was not authorized for this request.");
    }
    if (MUTATING.has(request.taskType) && !this.implementArmed) {
      throw new ForgeBridgeError("implement", "Implementation is not armed on this Forge bridge.");
    }
    const constraints = (request.constraints ?? []).map((item) => item.trim()).filter(Boolean).slice(0, 8);
    if (constraints.some((item) => item.length > 200)) {
      throw new ForgeBridgeError("constraints", "Each constraint must be 200 characters or fewer.");
    }
    const timeoutMs = clampTimeout(request.timeoutMs ?? this.timeoutMs);
    const packet = request.packet === undefined ? null : linkedPacket(request.packet, objective, repository);
    return {
      request,
      repository,
      actions,
      backend,
      mode: modeFor(request.taskType),
      timeoutMs,
      packet,
      constraints
    };
  }

  private async recordFrom(
    taskId: string,
    invocationId: string,
    knownTasks: Map<string, Set<string>>,
    prepared: Prepared,
    started: string,
    result: ForgeRunResult
  ): Promise<EngineeringRecord> {
    const metadata = readFirstMetadata(result.stdout);
    const bound = result.cancelled || result.timedOut
      ? null
      : await bindInvocation(this.forgeRoot, invocationId, knownTasks, metadata);
    const state = bound ? await readState(path.join(bound.taskDir, "state.json")) : null;
    const rawOutcome = typeof state?.final_outcome === "string" ? state.final_outcome : null;
    const outcome = rawOutcome && (COMPLETED_OUTCOMES.has(rawOutcome) || FAILED_OUTCOMES.has(rawOutcome))
      ? rawOutcome
      : null;
    const verification = outcome && typeof state?.verification_status === "string"
      ? state.verification_status.slice(0, 200)
      : null;
    const problem = evidenceProblem(result, metadata, bound, state, outcome);
    const status = statusFrom(result, outcome, problem === null);
    const failure = status === "completed" ? null : failureText(result, problem);
    const artifacts = bound && state ? await listArtifacts(bound.taskDir) : [];
    const excerpt = status === "completed" && bound ? redact(await readExcerpts(bound.taskDir)) : "";
    return {
      schema_version: 1,
      task_id: taskId,
      forge_task_id: bound ? bound.taskId : null,
      conversation_id: prepared.request.conversationId ?? null,
      requesting_role: prepared.request.requestingRole?.trim() || "conversation",
      reason: prepared.request.reason.trim(),
      objective: prepared.request.objective.trim(),
      task_type: prepared.request.taskType,
      repository: prepared.repository,
      constraints: prepared.constraints,
      authorized_actions: prepared.actions,
      execution_mode: prepared.mode,
      execution_backend: prepared.backend,
      status,
      forge_outcome: outcome,
      verification_status: verification,
      failure,
      packet_id: prepared.packet?.packet_id ?? null,
      source_run_id: prepared.packet?.source_run_id ?? null,
      artifacts,
      evidence_excerpt: excerpt,
      promotion_performed: false,
      started_at: started,
      completed_at: this.now()
    };
  }

  private claimTaskId(taskId: string): Promise<void> {
    const run = this.claimQueue.then(() => this.claimTaskIdNow(taskId));
    this.claimQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async claimTaskIdNow(taskId: string): Promise<void> {
    if (!PROVENANCE_ID_SAFE.test(taskId)) {
      throw new ForgeBridgeError("provenance", "The task id cannot be used as a provenance record.");
    }
    if (this.claimed.has(taskId)) {
      throw new ForgeBridgeError("provenance", "A provenance record already exists for this task id.");
    }
    await mkdir(this.storeDir, { recursive: true });
    try {
      await lstat(path.join(this.storeDir, `${taskId}.json`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.claimed.add(taskId);
        return;
      }
      throw error;
    }
    throw new ForgeBridgeError("provenance", "A provenance record already exists for this task id.");
  }

  private async persist(record: EngineeringRecord): Promise<void> {
    const target = path.join(this.storeDir, `${record.task_id}.json`);
    try {
      await writeFile(target, JSON.stringify(record, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new ForgeBridgeError("provenance", "A provenance record already exists for this task id.");
      }
      throw error;
    }
  }
}

export function forgeBridgeFromEnv(env: NodeJS.ProcessEnv = process.env): ForgeBridge | null {
  if (env.COE_FORGE_BRIDGE !== "explicit") return null;
  const forgeRoot = env.COE_FORGE_ROOT?.trim() ?? "";
  const allowed = (env.COE_FORGE_ALLOWED_REPOS ?? "").split(";").map((item) => item.trim()).filter(Boolean);
  if (!forgeRoot || allowed.length === 0) {
    console.error("Forge bridge is not armed. Set COE_FORGE_ROOT and COE_FORGE_ALLOWED_REPOS.");
    return null;
  }
  try {
    return new ForgeBridge({
      forgeRoot,
      allowedRepositories: allowed,
      defaultRepository: env.COE_FORGE_REPOSITORY,
      implementArmed: env.COE_FORGE_ALLOW_IMPLEMENT === "true",
      pythonExecutable: env.COE_FORGE_PYTHON,
      env
    });
  } catch (error) {
    console.error("Forge bridge was not armed.", error instanceof Error ? error.message : error);
    return null;
  }
}

function buildForgeArgs(prepared: Prepared, taskText: string): string[] {
  const modeFlag = prepared.mode === "investigation"
    ? "--investigate"
    : prepared.mode === "plan"
      ? "--plan"
      : "--direct";
  const developer = prepared.backend === "cloud" ? "opencode" : "ollama";
  const backendFlag = prepared.backend === "cloud" ? "--cloud" : "--local";
  return [
    "forge.py",
    "--repo",
    prepared.repository,
    modeFlag,
    backendFlag,
    "--developer-provider",
    developer,
    "--",
    taskText
  ];
}

export function scrubEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" };
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || !KEPT_ENV.has(key) || SECRET_NAME.test(key)) continue;
    env[key] = value;
  }
  return env;
}

export function redact(text: string): string {
  return text
    .replace(/\b[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)\w*\s*=\s*\S+/gi, "[redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\bghp_[A-Za-z0-9_]{8,}\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{8,}\b/g, "[redacted]")
    .replace(/\bxai-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 2000);
}

export function runForgeProcess(invocation: ForgeInvocation): Promise<ForgeRunResult> {
  return new Promise((resolve) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: invocation.cwd,
      env: invocation.env,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    const finish = (result: ForgeRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      invocation.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const append = (current: string, chunk: Buffer) => (
      current.length >= OUTPUT_CAP ? current : current + chunk.toString("utf8").slice(0, OUTPUT_CAP - current.length)
    );
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });
    const stop = () => {
      killProcessTree(child);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, invocation.timeoutMs);
    const onAbort = () => {
      cancelled = true;
      stop();
    };
    if (invocation.signal) {
      if (invocation.signal.aborted) onAbort();
      else invocation.signal.addEventListener("abort", onAbort, { once: true });
    }
    child.on("error", (error) => {
      finish({
        code: null,
        signal: null,
        stdout,
        stderr: redact(`${stderr}\n${error.message}`),
        timedOut,
        cancelled,
        spawnError: error.message
      });
    });
    child.on("close", (code, signal) => {
      finish({
        code,
        signal,
        stdout,
        stderr: redact(stderr),
        timedOut,
        cancelled
      });
    });
  });
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) {
    child.kill();
    return;
  }
  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      shell: false,
      stdio: "ignore"
    });
    return;
  }
  child.kill();
}

function assertArgv(args: string[]): void {
  const flags = args.filter((item) => item.startsWith("--") && item !== "--");
  const allowed = new Set(["--repo", "--investigate", "--plan", "--direct", "--local", "--cloud", "--developer-provider"]);
  for (const flag of flags) {
    if (!allowed.has(flag) || (FORBIDDEN_FLAGS as readonly string[]).includes(flag)) {
      throw new ForgeBridgeError("argv", "Forge invocation included a flag the bridge does not allow.");
    }
  }
  const separator = args.indexOf("--");
  if (separator < 0 || separator !== args.length - 2) {
    throw new ForgeBridgeError("argv", "The Forge objective must be one positional argument.");
  }
}

function modeFor(taskType: EngineeringTaskType): EngineeringRecord["execution_mode"] {
  if (taskType === "plan") return "plan";
  if (MUTATING.has(taskType)) return "direct";
  return "investigation";
}

function taskTextFor(prepared: Prepared, invocationId: string): string {
  const lines = [`${INVOCATION_LABEL} ${invocationId}`, "", prepared.request.objective.trim()];
  if (prepared.constraints.length > 0) {
    lines.push("", "Constraints:", ...prepared.constraints.map((item) => `- ${item}`));
  }
  lines.push("", "This request does not approve, merge, deploy, or change Forge policy.");
  return lines.join("\n").slice(0, 6000);
}

function uniqueActions(actions: AuthorizedAction[]): AuthorizedAction[] {
  const allowed = new Set<AuthorizedAction>(["read", "implement", "cloud"]);
  const result: AuthorizedAction[] = [];
  for (const action of actions) {
    if (!allowed.has(action) || result.includes(action)) continue;
    result.push(action);
  }
  return result;
}

function linkedPacket(packet: unknown, objective: string, repository: string): ImplementationPacket {
  const parsed = implementationPacketSchema.safeParse(packet);
  if (!parsed.success) {
    throw new ForgeBridgeError("packet", "The linked implementation packet is not a Council packet.");
  }
  if (parsed.data.objective.trim() !== objective) {
    throw new ForgeBridgeError("packet", "The packet objective does not match this Forge request.");
  }
  if (path.resolve(parsed.data.repository) !== repository) {
    throw new ForgeBridgeError("packet", "The packet repository does not match this Forge request.");
  }
  return parsed.data;
}

function clampTimeout(value: number): number {
  if (!Number.isFinite(value) || value < MIN_TIMEOUT_MS || value > MAX_TIMEOUT_MS) {
    throw new ForgeBridgeError("timeout", "Forge timeout must be between 1 second and 30 minutes.");
  }
  return Math.floor(value);
}

async function assertForgeRoot(forgeRoot: string): Promise<void> {
  const script = path.join(forgeRoot, "forge.py");
  let info;
  try {
    info = await lstat(script);
  } catch {
    throw new ForgeBridgeError("forge_root", "forge.py was not found in the Forge root.");
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new ForgeBridgeError("forge_root", "forge.py must be a regular file inside the Forge root.");
  }
  const root = await realpath(forgeRoot);
  const realScript = await realpath(script);
  if (!inside(root, realScript)) {
    throw new ForgeBridgeError("forge_root", "forge.py resolves outside the Forge root.");
  }
}

async function assertDirectory(repository: string): Promise<void> {
  let info;
  try {
    info = await lstat(repository);
  } catch {
    throw new ForgeBridgeError("repository", "The authorized repository does not exist.");
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new ForgeBridgeError("repository", "The authorized repository must be a real directory.");
  }
}

function readFirstMetadata(stdout: string): { task_id: string; task_dir: string; state_path?: string } | null {
  const marker = "FORGE_TASK_METADATA: ";
  for (const line of stdout.split(/\r?\n/)) {
    const index = line.indexOf(marker);
    if (index < 0) continue;
    try {
      const parsed = JSON.parse(line.slice(index + marker.length)) as { task_id?: unknown; task_dir?: unknown; state_path?: unknown };
      if (typeof parsed.task_dir !== "string" || typeof parsed.task_id !== "string") continue;
      return {
        task_id: parsed.task_id,
        task_dir: parsed.task_dir,
        ...(typeof parsed.state_path === "string" ? { state_path: parsed.state_path } : {})
      };
    } catch {
      continue;
    }
  }
  return null;
}

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function evidenceProblem(
  result: ForgeRunResult,
  metadata: { task_id: string; task_dir: string } | null,
  bound: { taskDir: string } | null,
  state: Record<string, unknown> | null,
  outcome: string | null
): string | null {
  if (result.cancelled || result.timedOut) return null;
  if (!metadata) return "Forge did not report task metadata.";
  if (!bound) return "Forge task metadata did not match this invocation.";
  if (!state) return "Forge did not report a task state file.";
  if (!outcome) return "Forge did not report a recognized outcome.";
  return null;
}

async function taskRoots(forgeRoot: string): Promise<string[]> {
  const roots = [path.resolve(forgeRoot, "workspace", "tasks")];
  const configPath = path.join(forgeRoot, "config", "agents.json");
  try {
    const info = await lstat(configPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > STATE_CAP) return roots;
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as { defaults?: { task_root?: unknown } };
    const relative = parsed.defaults?.task_root;
    if (typeof relative !== "string" || !relative.trim() || path.isAbsolute(relative)) return roots;
    const parts = relative.split(/[\\/]+/);
    if (parts.some((part) => part === "" || part === "." || part === "..")) return roots;
    const resolved = path.resolve(forgeRoot, relative);
    if (!inside(path.resolve(forgeRoot), resolved)) return roots;
    if (!roots.some((item) => pathKey(item) === pathKey(resolved))) roots.push(resolved);
  } catch {
    return roots;
  }
  return roots;
}

async function snapshotTaskNames(forgeRoot: string): Promise<Map<string, Set<string>>> {
  const snapshots = new Map<string, Set<string>>();
  for (const root of await taskRoots(forgeRoot)) {
    const names = new Set<string>();
    try {
      const entries = await readdir(root, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) names.add(entry.name);
      }
    } catch {
      // The task root is created when Forge starts the first task.
    }
    snapshots.set(pathKey(root), names);
  }
  return snapshots;
}

async function containsMarker(taskDir: string, invocationId: string): Promise<boolean> {
  const expected = `${INVOCATION_LABEL} ${invocationId}`;
  for (const name of ["task.txt", "task.json", "state.json"]) {
    const full = path.join(taskDir, name);
    if (!inside(taskDir, full)) continue;
    try {
      const info = await lstat(full);
      if (!info.isFile() || info.isSymbolicLink() || info.size > STATE_CAP) continue;
      const text = await readFile(full, "utf8");
      if (text.includes(expected)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

async function bindInvocation(
  forgeRoot: string,
  invocationId: string,
  knownTasks: Map<string, Set<string>>,
  metadata: { task_id: string; task_dir: string; state_path?: string } | null
): Promise<{ taskDir: string; taskId: string } | null> {
  if (!metadata || !TASK_ID_SAFE.test(metadata.task_id)) return null;
  const taskDir = path.resolve(metadata.task_dir);
  if (path.basename(taskDir) !== metadata.task_id) return null;
  const known = knownTasks.get(pathKey(path.dirname(taskDir)));
  if (!known || known.has(metadata.task_id)) return null;
  if (metadata.state_path && pathKey(metadata.state_path) !== pathKey(path.join(taskDir, "state.json"))) return null;
  let info;
  try {
    info = await lstat(taskDir);
  } catch {
    return null;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) return null;
  let rootReal: string;
  let dirReal: string;
  try {
    rootReal = await realpath(forgeRoot);
    dirReal = await realpath(taskDir);
  } catch {
    return null;
  }
  if (!inside(rootReal, dirReal)) return null;
  if (!(await containsMarker(taskDir, invocationId))) return null;
  return { taskDir: dirReal, taskId: metadata.task_id };
}

async function readState(statePath: string): Promise<Record<string, unknown> | null> {
  try {
    const info = await lstat(statePath);
    if (info.isSymbolicLink() || !info.isFile() || info.size > STATE_CAP) return null;
    const parsed = JSON.parse(await readFile(statePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function statusFrom(
  result: ForgeRunResult,
  outcome: string | null,
  evidenceReady: boolean
): EngineeringStatus {
  if (result.cancelled) return "cancelled";
  if (result.timedOut) return "timed_out";
  if (!evidenceReady || result.spawnError || result.code !== 0) return "failed";
  if (outcome && FAILED_OUTCOMES.has(outcome)) return "failed";
  if (outcome && COMPLETED_OUTCOMES.has(outcome)) return "completed";
  return "failed";
}

function failureText(result: ForgeRunResult, extra: string | null): string {
  const parts = [
    extra,
    result.spawnError,
    result.timedOut ? "Forge timed out." : null,
    result.cancelled ? "Forge was cancelled." : null,
    result.code && result.code !== 0 ? `Forge exited ${result.code}.` : null,
    result.stderr.trim() ? result.stderr.trim() : null
  ].filter((item): item is string => Boolean(item));
  return redact(parts.join(" ")).slice(0, 500);
}

async function listArtifacts(taskDir: string): Promise<string[]> {
  const relative = [
    "state.json",
    "outputs/synthesis.md",
    "outputs/plan.md",
    "outputs/handoff.md",
    "outputs/developer.diff"
  ];
  const found: string[] = [];
  for (const item of relative) {
    const full = path.join(taskDir, item);
    if (!inside(taskDir, full)) continue;
    try {
      const info = await lstat(full);
      if (info.isFile() && !info.isSymbolicLink()) found.push(item);
    } catch {
      continue;
    }
  }
  return found;
}

async function readExcerpts(taskDir: string): Promise<string> {
  const files = ["outputs/synthesis.md", "outputs/plan.md", "outputs/handoff.md"];
  const parts: string[] = [];
  for (const item of files) {
    const full = path.join(taskDir, item);
    if (!inside(taskDir, full)) continue;
    try {
      const info = await lstat(full);
      if (!info.isFile() || info.isSymbolicLink() || info.size > STATE_CAP) continue;
      const text = (await readFile(full, "utf8")).trim();
      if (!text) continue;
      parts.push(`${item}\n${text.slice(0, EXCERPT_CAP)}`);
    } catch {
      continue;
    }
  }
  return parts.join("\n\n").slice(0, 4000);
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
