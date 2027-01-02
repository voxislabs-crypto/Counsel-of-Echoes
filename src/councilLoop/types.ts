import type { TheatricsSnapshot } from "./theatrics.js";
import type { JudgeDecision } from "./judgeDecision.js";

export const councilLoopSeats = ["model_a", "model_b", "model_c"] as const;

export const seatNames: Record<string, string> = {
  model_a: "Architect",
  model_b: "Contrarian",
  model_c: "Catalyst",
  judge: "Judge",
  user: "You"
};

export type CouncilLoopSeat = (typeof councilLoopSeats)[number];

export type CouncilLoopSpeaker = CouncilLoopSeat | "user";

export const bidMoves = ["extend", "branch", "challenge", "concede", "ask_user", "pass"] as const;

export type BidMove = (typeof bidMoves)[number];

export const turnMoves = ["opening", ...bidMoves] as const;

export type TurnMove = (typeof turnMoves)[number];

export type Turn = {
  id: string;
  seat: CouncilLoopSpeaker;
  text: string;
  stance: string;
  confidence: number;
  move: TurnMove;
  replyTo: string;
  /** Urgency from the bid that won the turn. Openings use confidence / 10. */
  urgency?: number;
};

export type BlackboardEntry = {
  id: string;
  seat: string;
  text: string;
  references: string[];
  timestamp: number;
};

export type Bid = {
  seat: CouncilLoopSeat;
  move: BidMove;
  replyTo: string;
  urgency: number;
  why: string;
};

export type LoopLogEntry =
  | { kind: "bid"; bid: Bid }
  | { kind: "selection"; bid: Bid; reason: string; protocolAssigned: boolean }
  | { kind: "failure"; seat: CouncilLoopSeat; phase: string; message: string }
  | { kind: "pause"; reason: string }
  | { kind: "stop"; reason: string }
  | { kind: "user"; turnId: string };

export type LoopStatus = "idle" | "running" | "paused" | "stopped" | "error" | "review" | "routed";

export type JudgeMode = "observing" | "conversing";

export type JudgeDialogueLine = {
  id: string;
  role: "user" | "judge";
  text: string;
  /** Transcript turn this line follows. "question" means it comes before any seat turn. */
  afterTurnId: string;
};

export type SeatProviderAssignment = {
  seatId: "architect" | "contrarian" | "catalyst" | "judge";
  providerId: string;
  modelId: string;
};

export type ProviderCallTelemetry = {
  callId: string;
  seatId: "architect" | "contrarian" | "catalyst" | "judge";
  providerId: string;
  modelId: string;
  status: "started" | "completed" | "failed" | "interrupted";
  durationMs: number | null;
  outputChars: number | null;
  errorName: string | null;
  errorCode: string | null;
};

export type LoopSnapshot = {
  status: LoopStatus;
  runId?: string;
  /** Immutable provider/model assignments captured when this run starts. */
  providerAssignments?: SeatProviderAssignment[];
  /** Credential-free provider call evidence for supervisory reasoning and recovery. */
  providerCallTelemetry?: ProviderCallTelemetry[];
  streamingText?: string;
  question: string;
  /** Full turn history. The moderator, judge, and end report read this. */
  transcript: Turn[];
  /**
   * Model-facing turns. Cleared after every selection and on any user message.
   * The blackboard keeps the public record.
   */
  round?: Turn[];
  blackboard?: BlackboardEntry[];
  scratch?: Record<string, string>;
  judgeNotes?: string[];
  /** Latest validated Judge control recommendation. Recommendations never grant execution authority. */
  judgeDecision?: JudgeDecision;
  /** Durable user-confirmation lifecycle for Judge-proposed branches. */
  judgeBranch?: { status: "pending_confirmation" | "confirmed" | "rejected"; objective: string; reason: string } | null;
  preferredNextSeat?: CouncilLoopSeat | null;
  /** observing: silent except the end report. conversing: the user is talking to the Judge and the seats are frozen. */
  judgeMode?: JudgeMode;
  /** Aside between the user and the Judge. These lines are not debate turns and are not bids. */
  dialogue?: JudgeDialogueLine[];
  theatrics?: TheatricsSnapshot;
  routing?: {
    lane: "conversational" | "coding";
    confidence: "high" | "low";
    needsOverride: boolean;
    reasons: string[];
  };
  pendingBids: Bid[];
  log: LoopLogEntry[];
  activeSeat: CouncilLoopSeat | null;
  /** Seats with a provider call in flight. Text is whatever has streamed so far. */
  liveLines?: Array<{ seat: CouncilLoopSeat; text: string }>;
  failedSeats?: CouncilLoopSeat[];
  pauseReason?: string;
  stopReason?: string;
  report?: string;
  error?: string;
};

export type SeatSpeaker = {
  /** Provider identity for audit/recovery; never includes credentials or endpoints. */
  providerAssignments?: SeatProviderAssignment[];
  complete(seat: CouncilLoopSeat, prompt: string): Promise<string>;
  stream?(seat: CouncilLoopSeat, prompt: string, onToken: (token: string) => void, signal: AbortSignal): Promise<string>;
  /** Non-voting observer. Omitted speakers skip the judge call. */
  judge?(prompt: string): Promise<string>;
};

export const TURN_LIMIT = 12;
export const RECENCY_PENALTY = 3;
export const REPEAT_MOVE_PENALTY = 4;
export const CLOSE_URGENCY = 2;
