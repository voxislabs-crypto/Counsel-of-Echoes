import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { agentProfiles, type AgentId } from "../core/agents.js";
import { providerIds, type ProviderId } from "./registry.js";

export const councilSeatIds = ["gpt", "claude", "grok"] as const satisfies readonly AgentId[];

/** The Judge is a mandatory supervisory seat with a provider binding; it is not a voting seat. */
export type AssignableSeatId = (typeof councilSeatIds)[number] | "judge";

export type SeatBindingFallback = {
  providerId: ProviderId;
  modelId: string;
};

export type SeatBinding = {
  seatId: AssignableSeatId;
  providerId: ProviderId;
  modelId: string;
  /** Optional one-shot failover target. Honored for the Judge seat only. */
  fallback?: SeatBindingFallback;
};

export type SeatDescriptor = {
  seatId: AssignableSeatId;
  role: string;
  competency: string[];
  modelBinding?: SeatBinding;
};

export type SeatBindingPersistence = {
  writeAndSync: (filePath: string, content: string) => Promise<void>;
  replace: (source: string, destination: string) => Promise<void>;
  remove: (filePath: string) => Promise<void>;
};

const persistenceOperations: SeatBindingPersistence = {
  async writeAndSync(filePath, content) {
    const file = await open(filePath, "wx", 0o600);
    try {
      await file.writeFile(content, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
  },
  replace: rename,
  remove: unlink
};

export class SeatBindingStore {
  private readonly filePath: string;
  private bindings: SeatBinding[] = [];
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(
    directory = path.resolve(process.cwd(), "data", "settings"),
    private readonly persistence: SeatBindingPersistence = persistenceOperations
  ) {
    this.filePath = path.join(directory, "seat-bindings.json");
  }

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const content = await readFile(this.filePath, "utf8");
      this.bindings = parseBindings(JSON.parse(content));
    } catch (error) {
      if (isMissingFile(error)) return;
      throw error;
    }
  }

  list(): SeatDescriptor[] {
    const voting = councilSeatIds.map((seatId) => ({
      seatId,
      role: agentProfiles[seatId].role,
      competency: seatCompetencies[seatId],
      modelBinding: this.bindings.find((binding) => binding.seatId === seatId)
    }));
    return [
      ...voting,
      {
        seatId: "judge",
        role: "Liaison and boundary monitor; non-voting. Keeps seats on-point and surfaces decisions to the user.",
        competency: ["global_context", "human_mediation", "deliberation_orchestration", "workflow_selection", "handoff"],
        modelBinding: this.bindings.find((binding) => binding.seatId === "judge")
      }
    ];
  }

  getBindings(): SeatBinding[] {
    return this.bindings.map((binding) => binding.fallback
      ? { ...binding, fallback: { ...binding.fallback } }
      : { ...binding });
  }

  async save(bindings: SeatBinding[]): Promise<void> {
    const next = parseBindings(bindings);
    const operation = this.mutationQueue.then(() => this.commit(next));
    this.mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  private async commit(next: SeatBinding[]): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await this.persist(next);
    this.bindings = next;
  }

  private async persist(bindings: SeatBinding[]): Promise<void> {
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    let replaced = false;
    try {
      await this.persistence.writeAndSync(temporaryPath, JSON.stringify(bindings, null, 2));
      await this.persistence.replace(temporaryPath, this.filePath);
      replaced = true;
    } catch (error) {
      throw new Error("Seat assignments could not be saved.", { cause: error });
    } finally {
      if (!replaced) {
        try {
          await this.persistence.remove(temporaryPath);
        } catch {
          // The temporary file may not have been created or may already be gone.
        }
      }
    }
  }
}

const assignableSeatIds = new Set<string>([...councilSeatIds, "judge"]);
const assignableProviderIds = new Set<string>(providerIds);

const seatCompetencies: Record<(typeof councilSeatIds)[number], string[]> = {
  gpt: ["planning", "reasoning", "structured output"],
  claude: ["research", "evidence evaluation", "structured output"],
  grok: ["critical analysis", "adversarial review", "conversation"]
};

function parseBindings(value: unknown): SeatBinding[] {
  if (!Array.isArray(value)) throw new Error("Seat bindings must be a list.");
  const seen = new Set<string>();
  return value.map((item) => {
    if (!item || typeof item !== "object") throw new Error("Each seat binding must be an object.");
    const binding = item as Record<string, unknown>;
    if (!assignableSeatIds.has(String(binding.seatId))
      || !assignableProviderIds.has(String(binding.providerId))
      || typeof binding.modelId !== "string" || !binding.modelId.trim() || binding.modelId.length > 200) {
      throw new Error("A seat binding has an invalid seat, provider, or model.");
    }
    if (seen.has(binding.seatId as string)) throw new Error("Each Council seat can only have one model assignment.");
    seen.add(binding.seatId as string);
    const normalized: SeatBinding = {
      seatId: binding.seatId as SeatBinding["seatId"],
      providerId: binding.providerId as ProviderId,
      modelId: binding.modelId.trim()
    };
    if (binding.fallback !== undefined) {
      if (!binding.fallback || typeof binding.fallback !== "object") {
        throw new Error("A seat binding fallback has an invalid provider or model.");
      }
      const fallback = binding.fallback as Record<string, unknown>;
      if (!assignableProviderIds.has(String(fallback.providerId))
        || typeof fallback.modelId !== "string" || !fallback.modelId.trim() || fallback.modelId.length > 200) {
        throw new Error("A seat binding fallback has an invalid provider or model.");
      }
      normalized.fallback = {
        providerId: fallback.providerId as ProviderId,
        modelId: fallback.modelId.trim()
      };
    }
    return normalized;
  });
}

function isMissingFile(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
