import assert from "node:assert/strict";
import test from "node:test";
import { isRunCancellation, runCancellationError, throwIfAborted } from "../providers/providerSignal.js";
import { gather } from "./service.js";
import { SafeFetchError, safeFetch } from "./safeFetch.js";
import { loadScholarEvidence } from "./scholar.js";

const query = "harbor defenses and the council vote";

test("an already aborted research fetch fails before any network lookup", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(safeFetch("https://example.com/research", controller.signal), (error: unknown) => {
    assert.equal(isRunCancellation(error), true);
    assert.equal(error instanceof Error ? error.message : "", "Run cancelled.");
    return true;
  });
});

test("a cancelled research gather does not return an empty bundle", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  await assert.rejects(gather({
    query,
    mode: "live",
    signal: controller.signal,
    wikipedia: { search: async () => { called = true; return []; } },
    reddit: { search: async () => [] },
    scholar: { search: async () => [] }
  }), (error: unknown) => isRunCancellation(error));
  assert.equal(called, false);
});

test("an in-flight research abort fails the gather", async () => {
  const controller = new AbortController();
  let started = false;
  const pending = gather({
    query,
    mode: "live",
    signal: controller.signal,
    wikipedia: {
      search: async (_query, signal) => {
        started = true;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 2_000);
          const abort = () => {
            clearTimeout(timer);
            reject(runCancellationError());
          };
          if (signal?.aborted) {
            abort();
            return;
          }
          signal?.addEventListener("abort", abort, { once: true });
        });
        throwIfAborted(signal);
        return [];
      }
    },
    reddit: { search: async () => [] },
    scholar: { search: async () => [] }
  });
  await waitFor(() => started);
  controller.abort();
  await assert.rejects(pending, (error: unknown) => isRunCancellation(error));
});

test("ordinary research failures and fetch timeouts remain visible as partial bundles", async () => {
  const failed = await gather({
    query,
    mode: "live",
    wikipedia: { search: async () => { throw new Error("adapter failure"); } },
    reddit: { search: async () => [] },
    scholar: { search: async () => [] }
  });
  assert.equal(failed.status, "partial");
  assert.equal(failed.items.length, 0);
  assert.match(failed.errors?.[0] ?? "", /adapter failure/);

  const timedOut = await gather({
    query,
    mode: "live",
    wikipedia: { search: async () => { throw new SafeFetchError("Fetch timed out"); } },
    reddit: { search: async () => [] },
    scholar: { search: async () => [] }
  });
  assert.equal(timedOut.status, "partial");
  assert.match(timedOut.errors?.[0] ?? "", /Fetch timed out/);
});

test("scholar retrieval rethrows cancellation and reports an adapter failure", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  await assert.rejects(loadScholarEvidence({
    query,
    signal: controller.signal,
    client: { search: async () => { called = true; return []; } }
  }), (error: unknown) => isRunCancellation(error));
  assert.equal(called, false);

  const empty = await loadScholarEvidence({
    query,
    client: { search: async () => { throw new Error("scholar down"); } }
  });
  assert.deepEqual(empty, { items: [], failed: 1, error: "scholar down" });
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > 2_000) throw new Error("timed out waiting for research");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
