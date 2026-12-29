export function isPublicRunEvent(type: string): boolean {
  return type !== "collaboration.seat.private.recorded" &&
    type !== "collaboration.council.judge.private.recorded" &&
    type !== "collaboration.council.judge.decision.recorded" &&
    !type.startsWith("collaboration.council.provider.") &&
    !type.startsWith("collaboration.council.orchestration.") &&
    type !== "council.loop.judge.decision" &&
    type !== "council.loop.checkpoint";
}
