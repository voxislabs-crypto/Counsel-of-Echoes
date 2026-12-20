import { z } from "zod";
import { ENGINEERING_TASK_TYPES, type EngineeringDecision } from "../forge/orchestration.js";
import type { AuthorizedAction } from "../forge/bridge.js";

export const engineeringHandoffPacketSchema = z.object({
  version: z.literal(1),
  objective: z.string().trim().min(10).max(4000),
  taskType: z.enum(ENGINEERING_TASK_TYPES),
  reason: z.string().trim().min(1).max(300),
  repository: z.string().trim().min(1).max(500).nullable(),
  requestingRole: z.literal("conversation"),
  userExplicitlyRequested: z.literal(true),
  implementationArmed: z.boolean(),
  requestedActions: z.array(z.enum(["read", "implement"])).min(1).max(2),
  executionBackend: z.literal("local"),
  status: z.literal("prepared"),
  mayExecute: z.literal(false)
}).strict().superRefine((packet, context) => {
  const mutating = ["implement", "prototype", "debug"].includes(packet.taskType);
  if (new Set(packet.requestedActions).size !== packet.requestedActions.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Requested actions cannot contain duplicates.", path: ["requestedActions"] });
  }
  if (!packet.requestedActions.includes("read")) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Every handoff must include read scope.", path: ["requestedActions"] });
  }
  if (packet.requestedActions.includes("implement") !== mutating) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Requested actions must match the engineering task type.", path: ["requestedActions"] });
  }
});

export type EngineeringHandoffPacket = z.infer<typeof engineeringHandoffPacketSchema>;

export function buildEngineeringHandoff(
  decision: Extract<EngineeringDecision, { action: "invoke" }>,
  input: { repository: string | null; implementationArmed: boolean }
): EngineeringHandoffPacket {
  const mutating = ["implement", "prototype", "debug"].includes(decision.taskType);
  const requestedActions: AuthorizedAction[] = mutating ? ["read", "implement"] : ["read"];
  return engineeringHandoffPacketSchema.parse({
    version: 1,
    objective: decision.objective,
    taskType: decision.taskType,
    reason: decision.reason,
    repository: input.repository,
    requestingRole: "conversation",
    userExplicitlyRequested: true,
    implementationArmed: input.implementationArmed,
    requestedActions,
    executionBackend: "local",
    status: "prepared",
    mayExecute: false
  });
}
