import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { agentProfiles, type AgentId } from "../core/agents.js";
import type { ProviderId } from "./registry.js";

export const councilSeatIds = ["gpt", "claude", "grok"] as const satisfies readonly AgentId[];

export type SeatBinding = {
  seatId: (typeof councilSeatIds)[number];
  providerId: ProviderId;
  modelId: string;
};

export type SeatDescriptor = {
  seatId: AgentId;
  role: string;
  competency: string[];
  modelBinding?: SeatBinding;
};

export class SeatBindingStore {
  private readonly filePath: string;
  private bindings: SeatBinding[] = [];

  constructor(directory = path.resolve(process.cwd(), "data", "settings")) {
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
    return councilSeatIds.map((seatId) => ({
      seatId,
      role: agentProfiles[seatId].role,
      competency: seatCompetencies[seatId],
      modelBinding: this.bindings.find((binding) => binding.seatId === seatId)
    }));
  }

  getBindings(): SeatBinding[] {
    return this.bindings.map((binding) => ({ ...binding }));
  }

  async save(bindings: SeatBinding[]): Promise<void> {
    this.bindings = parseBindings(bindings);
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify(this.bindings, null, 2), { encoding: "utf8", mode: 0o600 });
  }
}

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
    if (!councilSeatIds.includes(binding.seatId as (typeof councilSeatIds)[number])
      || !["openai", "anthropic", "xai", "ollama"].includes(String(binding.providerId))
      || typeof binding.modelId !== "string" || !binding.modelId.trim() || binding.modelId.length > 200) {
      throw new Error("A seat binding has an invalid seat, provider, or model.");
    }
    if (seen.has(binding.seatId as string)) throw new Error("Each Council seat can only have one model assignment.");
    seen.add(binding.seatId as string);
    return {
      seatId: binding.seatId as SeatBinding["seatId"],
      providerId: binding.providerId as ProviderId,
      modelId: binding.modelId.trim()
    };
  });
}

function isMissingFile(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
