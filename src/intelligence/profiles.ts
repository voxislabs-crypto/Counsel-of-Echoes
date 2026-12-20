import {
  capabilityDescriptorSchema,
  seatPlanSchema,
  type CapabilityDescriptor,
  type SeatPlan,
  type TaskIntent
} from "./contracts.js";
import { councilSeatIds, type SeatBinding } from "../providers/seatBindings.js";

export type SeatProfile = {
  id: string;
  description: string;
  seats: Record<(typeof councilSeatIds)[number], {
    requiredCapabilities: CapabilityDescriptor["capabilities"];
    mandate: string;
  }>;
};

const baseReasoning: CapabilityDescriptor["capabilities"] = ["reasoning"];

export const taskSeatProfiles: Record<string, SeatProfile> = {
  general: {
    id: "general",
    description: "Balanced reasoning for ordinary multi-seat deliberation.",
    seats: {
      gpt: { requiredCapabilities: baseReasoning, mandate: "Frame the problem and produce an actionable plan." },
      claude: { requiredCapabilities: baseReasoning, mandate: "Analyze assumptions, evidence, and material risks." },
      grok: { requiredCapabilities: baseReasoning, mandate: "Challenge weak reasoning and force a clear decision." }
    }
  },
  research: {
    id: "research",
    description: "Evidence-led deliberation with explicit source evaluation.",
    seats: {
      gpt: { requiredCapabilities: ["reasoning", "planning"], mandate: "Synthesize the evidence into a practical answer." },
      claude: { requiredCapabilities: ["reasoning", "evidence_evaluation"], mandate: "Evaluate source quality, corroboration, and uncertainty." },
      grok: { requiredCapabilities: ["reasoning", "adversarial_analysis"], mandate: "Challenge unsupported conclusions and missing evidence." }
    }
  },
  creative_architecture: {
    id: "creative_architecture",
    description: "Explore alternatives while testing feasibility and design coherence.",
    seats: {
      gpt: { requiredCapabilities: ["reasoning", "planning"], mandate: "Develop a coherent architecture and implementation sequence." },
      claude: { requiredCapabilities: ["reasoning", "long_context_reasoning"], mandate: "Test system boundaries, dependencies, and long-range consequences." },
      grok: { requiredCapabilities: ["reasoning", "adversarial_analysis"], mandate: "Find brittle assumptions and unconventional alternatives." }
    }
  },
  code_review: {
    id: "code_review",
    description: "Review code for correctness, regressions, and maintainability.",
    seats: {
      gpt: { requiredCapabilities: ["reasoning", "code_reasoning"], mandate: "Trace behavior and identify concrete correctness issues." },
      claude: { requiredCapabilities: ["reasoning", "code_reasoning"], mandate: "Inspect edge cases, contracts, and security implications." },
      grok: { requiredCapabilities: ["reasoning", "adversarial_analysis"], mandate: "Try to break the proposed behavior and expose regressions." }
    }
  },
  engineering_plan: {
    id: "engineering_plan",
    description: "Plan bounded engineering work without authorizing execution.",
    seats: {
      gpt: { requiredCapabilities: ["reasoning", "planning"], mandate: "Break the objective into sequenced, verifiable work." },
      claude: { requiredCapabilities: ["reasoning", "code_reasoning"], mandate: "Assess implementation risks and compatibility constraints." },
      grok: { requiredCapabilities: ["reasoning", "adversarial_analysis"], mandate: "Challenge scope, hidden assumptions, and failure handling." }
    }
  }
};

export function profileForIntent(intent: TaskIntent): SeatProfile {
  switch (intent.kind) {
    case "research":
    case "factual_lookup":
    case "memory_review":
      return taskSeatProfiles.research;
    case "creative":
    case "architecture":
      return taskSeatProfiles.creative_architecture;
    case "code_review":
      return taskSeatProfiles.code_review;
    case "engineering":
      return taskSeatProfiles.engineering_plan;
    case "conversation":
    case "decision":
    default:
      return taskSeatProfiles.general;
  }
}

export class CapabilityCatalog {
  private descriptors: CapabilityDescriptor[];

  constructor(descriptors: CapabilityDescriptor[] = []) {
    this.descriptors = [];
    this.replace(descriptors);
  }

  list(): CapabilityDescriptor[] {
    return this.descriptors.map((descriptor) => ({
      ...descriptor,
      capabilities: [...descriptor.capabilities]
    }));
  }

  replace(descriptors: CapabilityDescriptor[]): void {
    const parsed = descriptors.map((descriptor) => capabilityDescriptorSchema.parse(descriptor));
    const keys = new Set<string>();
    for (const descriptor of parsed) {
      const key = `${descriptor.providerId}\u0000${descriptor.modelId}`;
      if (keys.has(key)) throw new Error("Capability catalog contains a duplicate provider/model entry.");
      keys.add(key);
    }
    this.descriptors = parsed;
  }

  upsert(descriptor: CapabilityDescriptor): void {
    const parsed = capabilityDescriptorSchema.parse(descriptor);
    const key = (item: CapabilityDescriptor) => `${item.providerId}\u0000${item.modelId}`;
    this.replace([...this.descriptors.filter((item) => key(item) !== key(parsed)), parsed]);
  }
}

export type SeatPlanResolution =
  | { status: "resolved"; plan: SeatPlan; reason: string }
  | { status: "unavailable"; profileId: string; reason: string };

export function resolveSeatPlan(input: {
  intent: TaskIntent;
  savedBindings: SeatBinding[];
  catalog: CapabilityCatalog;
  now?: () => string;
}): SeatPlanResolution {
  const profile = profileForIntent(input.intent);
  const savedBySeat = new Map(input.savedBindings.map((binding) => [binding.seatId, binding]));
  const savedComplete = input.savedBindings.length === councilSeatIds.length
    && councilSeatIds.every((seatId) => savedBySeat.has(seatId));

  const catalog = input.catalog.list();
  const assignments = councilSeatIds.map((seatId) => {
    const requirement = profile.seats[seatId].requiredCapabilities;
    const candidates = catalog.filter((candidate) =>
      candidate.verified
      && candidate.operational
      && requirement.every((capability) => candidate.capabilities.includes(capability))
    );
    const saved = savedBySeat.get(seatId);
    candidates.sort((left, right) => {
      const leftSaved = saved?.providerId === left.providerId && saved.modelId === left.modelId ? 1 : 0;
      const rightSaved = saved?.providerId === right.providerId && saved.modelId === right.modelId ? 1 : 0;
      return rightSaved - leftSaved
        || left.providerId.localeCompare(right.providerId)
        || left.modelId.localeCompare(right.modelId);
    });
    const selected = candidates[0];
    return selected ? {
      seatId,
      providerId: selected.providerId,
      modelId: selected.modelId,
      rationale: `Verified operational model satisfies: ${requirement.join(", ")}. ${profile.seats[seatId].mandate}`
    } : null;
  });

  if (assignments.every((assignment) => assignment !== null)) {
    const plan = seatPlanSchema.parse({
      profileId: profile.id,
      assignments,
      source: "task_profile",
      resolvedAt: (input.now ?? (() => new Date().toISOString()))()
    });
    return { status: "resolved", plan, reason: "All three seats matched verified, operational model capabilities." };
  }

  if (savedComplete) {
    const fallback = councilSeatIds.map((seatId) => {
      const binding = savedBySeat.get(seatId)!;
      return {
        seatId,
        providerId: binding.providerId,
        modelId: binding.modelId,
        rationale: "Retained the user's saved seat binding because a complete verified task-profile match was unavailable."
      };
    });
    const plan = seatPlanSchema.parse({
      profileId: profile.id,
      assignments: fallback,
      source: "saved_bindings",
      resolvedAt: (input.now ?? (() => new Date().toISOString()))()
    });
    return {
      status: "resolved",
      plan,
      reason: "No complete verified task-profile match; all three saved seat bindings were retained without substitution."
    };
  }

  return {
    status: "unavailable",
    profileId: profile.id,
    reason: "No complete verified task-profile match or complete saved three-seat configuration is available."
  };
}
