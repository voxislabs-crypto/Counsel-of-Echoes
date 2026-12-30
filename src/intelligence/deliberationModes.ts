import { z } from "zod";
import { taskKinds, type TaskIntent } from "./contracts.js";

const boundedText = (max: number) => z.string().trim().min(1).max(max);

export const deliberationModeIds = [
  "conversational_round_table",
  "engineering_council",
  "voxis_reflection",
  "research_deliberation"
] as const;
export const deliberationModeIdSchema = z.enum(deliberationModeIds);
export const deliberationStages = [
  "orient", "independent", "respond", "challenge", "rebut",
  "explore", "reconcile", "synthesize", "soft_close", "close"
] as const;
export const deliberationSubprofileIds = [
  "general", "code_review", "architecture_review", "engineering_plan", "voxis_reflection", "evidence_review"
] as const;

const seatMandateSchema = z.object({
  title: boundedText(80),
  mandate: boundedText(700),
  focus: boundedText(500)
}).strict();

export const modePermissionsSchema = z.object({
  mayRequestResearch: z.boolean(),
  mayReadRepository: z.boolean(),
  mayInvokeForge: z.literal(false),
  mayMutateVoxis: z.literal(false),
  mayCauseExternalSideEffects: z.literal(false),
  formalVote: z.boolean()
}).strict();

export const deliberationModeProfileSchema = z.object({
  id: z.enum(deliberationModeIds),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  description: boundedText(500),
  eligibleTaskKinds: z.array(z.enum(taskKinds)).min(1),
  subprofiles: z.array(z.enum(deliberationSubprofileIds)).min(1),
  stages: z.array(z.enum(deliberationStages)).min(2),
  stageGuidance: z.record(z.enum(deliberationStages), boundedText(700)),
  seats: z.object({
    gpt: seatMandateSchema,
    claude: seatMandateSchema,
    grok: seatMandateSchema
  }).strict(),
  subprofileMandates: z.partialRecord(z.enum(deliberationSubprofileIds), z.object({
    gpt: seatMandateSchema,
    claude: seatMandateSchema,
    grok: seatMandateSchema
  }).strict()).default({}),
  outputContractId: boundedText(100),
  roundPolicy: z.object({
    maxRounds: z.number().int().min(1).max(40),
    maxOutputCharsPerSeat: z.number().int().min(100).max(12000),
    softCloseOnRepetition: z.boolean()
  }).strict(),
  permissions: modePermissionsSchema
}).strict().superRefine((profile, context) => {
  if (new Set(profile.stages).size !== profile.stages.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Mode stages must be unique.", path: ["stages"] });
  }
  for (const stage of profile.stages) {
    if (!profile.stageGuidance[stage]) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: `Missing stage guidance for ${stage}.`, path: ["stageGuidance", stage] });
    }
  }
  for (const subprofileId of Object.keys(profile.subprofileMandates)) {
    if (!profile.subprofiles.includes(subprofileId as DeliberationSubprofileId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: `Mandates reference unsupported subprofile ${subprofileId}.`, path: ["subprofileMandates", subprofileId] });
    }
  }
  if (profile.id === "conversational_round_table" && profile.permissions.formalVote) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Conversational Round Table cannot enable formal voting.", path: ["permissions", "formalVote"] });
  }
  if (profile.permissions.mayInvokeForge || profile.permissions.mayMutateVoxis || profile.permissions.mayCauseExternalSideEffects) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "W4 modes cannot grant Forge, Voxis mutation, or external side-effect authority.", path: ["permissions"] });
  }
});

export const parentPermissionSchema = z.object({
  mayResearch: z.boolean().default(false),
  mayReadRepository: z.boolean().default(false),
  mayFormalVote: z.boolean().default(false)
}).strict();

export const modePlanSchema = z.object({
  modeId: z.enum(deliberationModeIds),
  modeVersion: boundedText(20),
  subprofileId: z.enum(deliberationSubprofileIds),
  taskId: boundedText(120),
  taskKind: z.enum(taskKinds),
  stages: z.array(z.enum(deliberationStages)).min(2).max(10),
  outputContractId: boundedText(100),
  roundPolicy: z.object({
    maxRounds: z.number().int().min(1).max(40),
    maxOutputCharsPerSeat: z.number().int().min(100).max(12000),
    softCloseOnRepetition: z.boolean()
  }).strict(),
  permissions: z.object({
    mayResearch: z.boolean(),
    mayReadRepository: z.boolean(),
    mayInvokeForge: z.literal(false),
    mayMutateVoxis: z.literal(false),
    mayCauseExternalSideEffects: z.literal(false),
    formalVote: z.boolean()
  }).strict(),
  resolution: z.object({
    source: z.enum(["explicit_user_selection", "task_profile", "task_policy", "safe_fallback"]),
    reason: boundedText(500)
  }).strict()
}).strict().superRefine((plan, context) => {
  if (new Set(plan.stages).size !== plan.stages.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Resolved stage plan must not contain duplicate stages.", path: ["stages"] });
  }
  if (plan.modeId === "conversational_round_table" && plan.permissions.formalVote) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Conversational Round Table cannot use formal voting.", path: ["permissions", "formalVote"] });
  }
  if (plan.permissions.mayInvokeForge || plan.permissions.mayMutateVoxis || plan.permissions.mayCauseExternalSideEffects) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Mode resolution cannot grant privileged side effects.", path: ["permissions"] });
  }
});

export type DeliberationModeId = (typeof deliberationModeIds)[number];
export type DeliberationStage = (typeof deliberationStages)[number];
export type DeliberationSubprofileId = (typeof deliberationSubprofileIds)[number];
export type DeliberationModeProfile = z.infer<typeof deliberationModeProfileSchema>;
export type ModePlan = z.infer<typeof modePlanSchema>;
export type ParentModePermissions = z.input<typeof parentPermissionSchema>;

const commonStageGuidance = {
  orient: "Restate the objective, scope, assumptions, and constraints. Do not expand authorization.",
  independent: "Form an independent position before relying on peer conclusions.",
  respond: "Engage directly with relevant peer contributions and explain agreement or disagreement.",
  challenge: "Identify unsupported claims, counterexamples, missing evidence, and material risks.",
  rebut: "Answer substantive challenges and revise only when warranted by reasons or evidence.",
  explore: "Explore unresolved questions or alternatives within the authorized task scope.",
  reconcile: "Separate supported agreement, principled disagreement, uncertainty, and open questions.",
  synthesize: "Produce the mode-specific deliverable without overstating evidence or consensus.",
  soft_close: "Recommend whether the exchange has reached a natural pause; do not force a verdict.",
  close: "Provide a concise terminal record and identify unresolved items."
} satisfies Record<DeliberationStage, string>;

const profiles: DeliberationModeProfile[] = [
  {
    id: "conversational_round_table",
    version: "1.0.0",
    description: "Natural, personality-forward three-seat discussion with no mandatory vote or verdict.",
    eligibleTaskKinds: ["conversation", "creative", "decision", "memory_review"],
    subprofiles: ["general"],
    stages: ["orient", "respond", "explore", "soft_close", "close"],
    stageGuidance: commonStageGuidance,
    seats: {
      gpt: { title: "Strategist", mandate: "Contribute a clear perspective, connect ideas, and keep the exchange useful without dominating it.", focus: "Framing, synthesis, and practical implications." },
      claude: { title: "Analyst", mandate: "Add nuance, inspect assumptions, and offer thoughtful alternatives while preserving conversational flow.", focus: "Nuance, coherence, and overlooked context." },
      grok: { title: "Challenger", mandate: "Bring candid counterpoints, unconventional angles, and appropriate humor without manufacturing conflict.", focus: "Contrasts, blind spots, and lively challenge." }
    },
    subprofileMandates: {},
    outputContractId: "conversation_turn.v1",
    roundPolicy: { maxRounds: 24, maxOutputCharsPerSeat: 3000, softCloseOnRepetition: true },
    permissions: { mayRequestResearch: false, mayReadRepository: false, mayInvokeForge: false, mayMutateVoxis: false, mayCauseExternalSideEffects: false, formalVote: false }
  },
  {
    id: "engineering_council",
    version: "1.0.0",
    description: "Structured technical deliberation preserving the existing three-seat council and decision semantics.",
    eligibleTaskKinds: ["architecture", "code_review", "engineering", "decision"],
    subprofiles: ["general", "code_review", "architecture_review", "engineering_plan"],
    stages: ["orient", "independent", "respond", "challenge", "rebut", "reconcile", "synthesize", "close"],
    stageGuidance: commonStageGuidance,
    seats: {
      gpt: { title: "Strategist", mandate: "Frame the problem, trace behavior, develop coherent proposals, and turn supported conclusions into actionable work.", focus: "Correctness, architecture, sequencing, and synthesis." },
      claude: { title: "Analyst", mandate: "Examine contracts, dependencies, evidence, edge cases, security, and operational consequences.", focus: "Rigor, compatibility, evidence, and risk." },
      grok: { title: "Adversarial Reviewer", mandate: "Challenge assumptions, seek counterexamples, expose failure paths, and test whether proposals survive scrutiny.", focus: "Regression, failure modes, alternatives, and hidden assumptions." }
    },
    subprofileMandates: {
      code_review: {
        gpt: { title: "Behavior Tracer", mandate: "Trace execution, state changes, control flow, and concrete correctness defects. Ground every finding in code evidence.", focus: "Behavior, correctness, control flow, and reproducible defects." },
        claude: { title: "Contract Analyst", mandate: "Inspect API and data contracts, edge cases, security implications, maintainability, and test coverage.", focus: "Contracts, security, edge cases, and maintainability." },
        grok: { title: "Adversarial Tester", mandate: "Try to break the proposed behavior, expose regressions, and probe failure and recovery paths.", focus: "Regression paths, adversarial cases, and failure handling." }
      },
      architecture_review: {
        gpt: { title: "Solution Architect", mandate: "Propose a coherent architecture, clear component boundaries, and a sequenced migration path.", focus: "Architecture coherence, boundaries, and migration." },
        claude: { title: "Systems Analyst", mandate: "Examine dependencies, contracts, compatibility, operational risk, and long-range consequences.", focus: "Dependencies, contracts, compatibility, and operations." },
        grok: { title: "Design Challenger", mandate: "Attack assumptions, identify failure modes, challenge unnecessary complexity, and propose viable alternatives.", focus: "Failure modes, complexity, and alternatives." }
      },
      engineering_plan: {
        gpt: { title: "Workstream Strategist", mandate: "Decompose the objective into sequenced, independently verifiable work packages.", focus: "Sequence, dependencies, and measurable deliverables." },
        claude: { title: "Delivery Analyst", mandate: "Validate dependencies, acceptance criteria, regression strategy, and rollback requirements.", focus: "Acceptance criteria, test coverage, and rollback." },
        grok: { title: "Scope Challenger", mandate: "Challenge scope, hidden assumptions, failure handling, and unnecessary work before implementation begins.", focus: "Scope discipline, risks, and failure handling." }
      }
    },
    outputContractId: "engineering_council_result.v1",
    roundPolicy: { maxRounds: 8, maxOutputCharsPerSeat: 6000, softCloseOnRepetition: false },
    permissions: { mayRequestResearch: false, mayReadRepository: true, mayInvokeForge: false, mayMutateVoxis: false, mayCauseExternalSideEffects: false, formalVote: true }
  },
  {
    id: "voxis_reflection",
    version: "1.0.0",
    description: "Advisory-only reflection on scoped, provenance-tagged Voxis observations.",
    eligibleTaskKinds: ["conversation", "decision", "memory_review"],
    subprofiles: ["voxis_reflection"],
    stages: ["orient", "independent", "challenge", "reconcile", "synthesize", "close"],
    stageGuidance: commonStageGuidance,
    seats: {
      gpt: { title: "Interpreter", mandate: "Frame the question and identify useful interpretations or next steps without treating inference as fact.", focus: "Interpretation and practical framing." },
      claude: { title: "Evidence Analyst", mandate: "Inspect provenance, uncertainty, alternative explanations, and the limits of the supplied observations.", focus: "Evidence quality and epistemic boundaries." },
      grok: { title: "Blind-Spot Challenger", mandate: "Challenge assumptions, identify missing perspectives, and prevent premature certainty.", focus: "Alternative explanations and overreach." }
    },
    subprofileMandates: {},
    outputContractId: "voxis_reflection_advisory.v1",
    roundPolicy: { maxRounds: 4, maxOutputCharsPerSeat: 4000, softCloseOnRepetition: true },
    permissions: { mayRequestResearch: false, mayReadRepository: false, mayInvokeForge: false, mayMutateVoxis: false, mayCauseExternalSideEffects: false, formalVote: false }
  },
  {
    id: "research_deliberation",
    version: "1.0.0",
    description: "Evidence-led deliberation; source acquisition remains separately authorized.",
    eligibleTaskKinds: ["research", "factual_lookup", "memory_review"],
    subprofiles: ["evidence_review"],
    stages: ["orient", "independent", "respond", "challenge", "rebut", "reconcile", "synthesize", "close"],
    stageGuidance: commonStageGuidance,
    seats: {
      gpt: { title: "Synthesist", mandate: "Synthesize available evidence into the requested outcome and distinguish fact from interpretation.", focus: "Answer construction and practical implications." },
      claude: { title: "Evidence Analyst", mandate: "Evaluate source quality, corroboration, provenance, and uncertainty.", focus: "Source reliability and evidentiary limits." },
      grok: { title: "Skeptical Reviewer", mandate: "Challenge unsupported conclusions, missing sources, and plausible alternative explanations.", focus: "Counterevidence and unsupported inference." }
    },
    subprofileMandates: {},
    outputContractId: "evidence_deliberation_result.v1",
    roundPolicy: { maxRounds: 6, maxOutputCharsPerSeat: 5000, softCloseOnRepetition: false },
    permissions: { mayRequestResearch: true, mayReadRepository: false, mayInvokeForge: false, mayMutateVoxis: false, mayCauseExternalSideEffects: false, formalVote: false }
  }
];

export class DeliberationModeRegistry {
  private readonly profiles = new Map<DeliberationModeId, DeliberationModeProfile>();

  constructor(initialProfiles: DeliberationModeProfile[] = profiles) {
    this.replace(initialProfiles);
  }

  get(id: DeliberationModeId): DeliberationModeProfile | undefined {
    const profile = this.profiles.get(id);
    return profile ? cloneProfile(profile) : undefined;
  }

  list(): DeliberationModeProfile[] {
    return [...this.profiles.values()].map(cloneProfile);
  }

  replace(nextProfiles: DeliberationModeProfile[]): void {
    const next = new Map<DeliberationModeId, DeliberationModeProfile>();
    for (const candidate of nextProfiles) {
      const profile = deliberationModeProfileSchema.parse(candidate);
      if (next.has(profile.id)) throw new Error(`Duplicate deliberation mode: ${profile.id}`);
      next.set(profile.id, cloneProfile(profile));
    }
    for (const id of deliberationModeIds) {
      if (!next.has(id)) throw new Error(`Deliberation mode registry is missing required mode: ${id}`);
    }
    this.profiles.clear();
    for (const [id, profile] of next) this.profiles.set(id, profile);
  }
}

function cloneProfile(profile: DeliberationModeProfile): DeliberationModeProfile {
  return structuredClone(profile);
}

export type ModeResolution =
  | { status: "resolved"; plan: ModePlan }
  | { status: "clarification_required"; reason: string };

export function resolveDeliberationMode(input: {
  intent: TaskIntent;
  taskId: string;
  explicitModeId?: DeliberationModeId;
  taskProfileId?: string | null;
  parentPermissions?: ParentModePermissions;
  registry?: DeliberationModeRegistry;
}): ModeResolution {
  const registry = input.registry ?? new DeliberationModeRegistry();
  const parent = parentPermissionSchema.parse(input.parentPermissions ?? {});
  let modeId: DeliberationModeId;
  let subprofileId: DeliberationSubprofileId;
  let source: ModePlan["resolution"]["source"];
  let reason: string;

  if (input.intent.clarificationRequired || input.intent.confidence < 0.55) {
    return { status: "clarification_required", reason: "Task intent is ambiguous or explicitly requires clarification; no deliberation mode was selected." };
  }

  if (input.explicitModeId) {
    modeId = input.explicitModeId;
    source = "explicit_user_selection";
    reason = "The user explicitly selected this registered mode.";
    const profile = registry.get(modeId);
    if (!profile || !profile.eligibleTaskKinds.includes(input.intent.kind)) {
      return { status: "clarification_required", reason: "The selected mode is not compatible with the current task kind." };
    }
    subprofileId = chooseSubprofile(modeId, input.taskProfileId, input.intent.kind);
  } else {
    const mapped = mapTaskToMode(input.intent, input.taskProfileId);
    modeId = mapped.modeId;
    subprofileId = mapped.subprofileId;
    source = mapped.source;
    reason = mapped.reason;
  }

  const profile = registry.get(modeId);
  if (!profile || !profile.eligibleTaskKinds.includes(input.intent.kind) || !profile.subprofiles.includes(subprofileId)) {
    modeId = "conversational_round_table";
    subprofileId = "general";
    source = "safe_fallback";
    reason = "No compatible registered mode/profile was available; selected bounded conversational behavior.";
  }

  const selected = registry.get(modeId)!;
  const plan = modePlanSchema.parse({
    modeId,
    modeVersion: selected.version,
    subprofileId,
    taskId: input.taskId,
    taskKind: input.intent.kind,
    stages: selected.stages,
    outputContractId: selected.outputContractId,
    roundPolicy: selected.roundPolicy,
    permissions: {
      mayResearch: selected.permissions.mayRequestResearch && parent.mayResearch,
      mayReadRepository: selected.permissions.mayReadRepository && parent.mayReadRepository,
      mayInvokeForge: false,
      mayMutateVoxis: false,
      mayCauseExternalSideEffects: false,
      formalVote: selected.permissions.formalVote && (parent.mayFormalVote || (input.intent.authorization.userExplicitlyRequested && input.intent.deliberation === "required"))
    },
    resolution: { source, reason }
  });
  return { status: "resolved", plan };
}

function chooseSubprofile(modeId: DeliberationModeId, taskProfileId: string | null | undefined, kind: TaskIntent["kind"]): DeliberationSubprofileId {
  if (modeId === "conversational_round_table") return "general";
  if (modeId === "voxis_reflection") return "voxis_reflection";
  if (modeId === "research_deliberation") return "evidence_review";
  if (taskProfileId === "code_review" || kind === "code_review") return "code_review";
  if (taskProfileId === "creative_architecture" || kind === "architecture") return "architecture_review";
  if (taskProfileId === "engineering_plan" || kind === "engineering") return "engineering_plan";
  return "general";
}

function mapTaskToMode(intent: TaskIntent, taskProfileId?: string | null): {
  modeId: DeliberationModeId;
  subprofileId: DeliberationSubprofileId;
  source: ModePlan["resolution"]["source"];
  reason: string;
} {
  if (intent.kind === "code_review" || intent.kind === "architecture" || intent.kind === "engineering") {
    return {
      modeId: "engineering_council",
      subprofileId: chooseSubprofile("engineering_council", taskProfileId, intent.kind),
      source: "task_profile",
      reason: "The W3 task kind/profile maps to structured engineering deliberation."
    };
  }
  if (intent.kind === "research" || intent.kind === "factual_lookup" || taskProfileId === "research") {
    return {
      modeId: "research_deliberation",
      subprofileId: "evidence_review",
      source: "task_profile",
      reason: "The W3 task kind/profile maps to evidence-led deliberation; research acquisition remains separately authorized."
    };
  }
  if (intent.kind === "memory_review" && taskProfileId === "voxis_reflection") {
    return {
      modeId: "voxis_reflection",
      subprofileId: "voxis_reflection",
      source: "task_policy",
      reason: "The explicit Voxis reflection task profile maps to advisory-only reflection."
    };
  }
  return {
    modeId: "conversational_round_table",
    subprofileId: "general",
    source: "safe_fallback",
    reason: "Ordinary or ambiguous non-engineering work defaults to bounded conversational behavior."
  };
}
