export const LIVE_COUNCIL_TIMEOUT_MS = 300_000;
// Hosted reasoning endpoints can queue or stream slowly; keep seat calls bounded but allow a longer window.
// The Judge has its own deadline so the two budgets can diverge independently.
export const LIVE_JUDGE_TIMEOUT_MS = 300_000;

export type OpenProviderSignal = {
  signal: AbortSignal;
  timedOut: () => boolean;
  close: () => void;
};

// The timer is cleared by close() so a finished call does not keep a timeout armed.
export function openProviderSignal(parent: AbortSignal | undefined, timeoutMs: number): OpenProviderSignal {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (!controller.signal.aborted) {
      controller.abort(new DOMException("request timed out", "TimeoutError"));
    }
  }, timeoutMs);
  const onParent = () => {
    if (!controller.signal.aborted) controller.abort(parent?.reason);
  };
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener("abort", onParent, { once: true });

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    close: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParent);
    }
  };
}

export function runCancellationError(): Error {
  const error = new Error("Run cancelled.");
  error.name = "AbortError";
  return error;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw runCancellationError();
}

export function isRunCancellation(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.message === "Run cancelled.");
}

export function isProviderAbort(error: unknown): boolean {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /request aborted|request timed out|run cancelled|ollama request aborted|fetch timed out/i.test(message);
}
