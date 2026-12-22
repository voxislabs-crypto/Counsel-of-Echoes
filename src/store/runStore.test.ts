import assert from "node:assert/strict";
import { mkdtemp, open, readdir, rename, rm, unlink } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { RunRequest } from "../core/schemas.js";
import { RunStore, type RunStorePersistence } from "./runStore.js";

const request: RunRequest = {
  question: "How should the Council preserve its event history?",
  context: "",
  research: false,
  lens: "general",
  mode: "mock"
};

function eventFor(label: string) {
  return {
    type: "run.started" as const,
    payload: {
      question: request.question,
      context: "",
      requestedMode: "mock",
      label
    }
  };
}

function persistenceWithReplace(replace: RunStorePersistence["replace"] = rename): RunStorePersistence {
  return {
    async writeAndSync(filePath, content) {
      const file = await open(filePath, "wx", 0o600);
      try {
        await file.writeFile(content, "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
    },
    replace,
    remove: unlink
  };
}

async function withStore<T>(run: (input: {
  directory: string;
  store: RunStore;
}) => Promise<T>, persistence = persistenceWithReplace()): Promise<T> {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-run-store-"));
  const store = new RunStore(directory, persistence);
  await store.initialize();
  try {
    return await run({ directory, store });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("RunStore publishes only after the event is durably replaced", async () => {
  await withStore(async ({ directory, store }) => {
    const run = store.createRun(request);
    const observed: string[] = [];
    const target = path.join(directory, `${run.runId}.json`);

    store.subscribe((event) => {
      const persisted = JSON.parse(readFileSync(target, "utf8")) as { events: Array<{ eventId: string }> };
      assert.ok(persisted.events.some((entry) => entry.eventId === event.eventId));
      observed.push(event.eventId);
    });

    const event = await store.appendEvent(run.runId, eventFor("first"));
    assert.equal(event.seq, 0);
    assert.deepEqual(observed, [event.eventId]);
    assert.equal(store.getRun(run.runId)?.events.length, 1);
  });
});

test("one throwing subscriber does not block other subscribers after commit", async () => {
  await withStore(async ({ store }) => {
    const run = store.createRun(request);
    const observed: string[] = [];
    const onWarning = () => undefined;
    process.on("warning", onWarning);
    const unsubscribeThrowing = store.subscribe(() => {
      throw new Error("subscriber failure");
    });
    const unsubscribeHealthy = store.subscribe((event) => {
      observed.push(event.eventId);
    });

    try {
      const event = await store.appendEvent(run.runId, eventFor("fanout"));
      assert.deepEqual(observed, [event.eventId]);
      assert.equal(store.getRun(run.runId)?.events.length, 1);
    } finally {
      unsubscribeThrowing();
      unsubscribeHealthy();
      process.off("warning", onWarning);
    }
  });
});

test("a failed atomic replacement preserves the committed in-memory and disk state and emits nothing", async () => {
  let failReplacement = false;
  const persistence = persistenceWithReplace(async (source, destination) => {
    if (failReplacement) throw new Error("simulated replacement failure");
    await rename(source, destination);
  });

  await withStore(async ({ directory, store }) => {
    const run = store.createRun(request);
    const observed: string[] = [];
    store.subscribe((event) => observed.push(event.eventId));

    const first = await store.appendEvent(run.runId, eventFor("committed"));
    assert.equal(first.seq, 0);

    failReplacement = true;
    await assert.rejects(() => store.appendEvent(run.runId, eventFor("not-committed")));
    failReplacement = false;

    assert.equal(store.getRun(run.runId)?.events.length, 1);
    assert.deepEqual(observed, [first.eventId]);

    const restarted = new RunStore(directory, persistence);
    await restarted.initialize();
    const recovered = await restarted.readRun(run.runId);
    assert.equal(recovered?.events.length, 1);
    assert.equal(recovered?.events[0]?.eventId, first.eventId);
    assert.deepEqual((await readdir(directory)).sort(), [`${run.runId}.json`]);
  }, persistence);
});

test("append idempotency survives restart and rejects key reuse with a different event", async () => {
  await withStore(async ({ directory, store }) => {
    const run = store.createRun(request);
    const first = await store.appendEventWithReceipt(run.runId, eventFor("same"), {
      idempotencyKey: "client-turn:001",
      expectedLastSeq: -1
    });
    assert.equal(first.duplicate, false);

    const restarted = new RunStore(directory);
    await restarted.initialize();
    const duplicate = await restarted.appendEventWithReceipt(run.runId, eventFor("same"), {
      idempotencyKey: "client-turn:001",
      expectedLastSeq: -1
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.event.eventId, first.event.eventId);

    await assert.rejects(() => restarted.appendEventWithReceipt(run.runId, eventFor("different"), {
      idempotencyKey: "client-turn:001"
    }));
    assert.equal((await restarted.readRun(run.runId))?.events.length, 1);
  });
});

test("concurrent appends serialize sequence assignment and enforce expected-head compare-and-append", async () => {
  await withStore(async ({ store }) => {
    const run = store.createRun(request);
    const outcomes = await Promise.all(
      Array.from({ length: 12 }, (_, index) => store.appendEvent(run.runId, eventFor(`parallel-${index}`)))
    );

    assert.deepEqual(outcomes.map((event) => event.seq), Array.from({ length: 12 }, (_, index) => index));

    const contested = await Promise.allSettled([
      store.appendEventWithReceipt(run.runId, eventFor("winner-a"), { expectedLastSeq: 11 }),
      store.appendEventWithReceipt(run.runId, eventFor("winner-b"), { expectedLastSeq: 11 })
    ]);
    assert.equal(contested.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(contested.filter((result) => result.status === "rejected").length, 1);
    assert.equal(store.getRun(run.runId)?.events.length, 13);
  });
});

test("event replay pages are exclusive, ordered, and report the durable head", async () => {
  await withStore(async ({ store }) => {
    const run = store.createRun(request);
    for (let index = 0; index < 5; index += 1) {
      await store.appendEvent(run.runId, eventFor(`event-${index}`));
    }

    const firstPage = await store.readEvents(run.runId, -1, 2);
    assert.deepEqual(firstPage?.events.map((event) => event.seq), [0, 1]);
    assert.equal(firstPage?.hasMore, true);
    assert.equal(firstPage?.nextAfterSeq, 1);
    assert.equal(firstPage?.headSeq, 4);

    const secondPage = await store.readEvents(run.runId, firstPage?.nextAfterSeq ?? -1, 10);
    assert.deepEqual(secondPage?.events.map((event) => event.seq), [2, 3, 4]);
    assert.equal(secondPage?.hasMore, false);
    assert.equal(secondPage?.nextAfterSeq, 4);
  });
});

test("invalid replay cursors and page sizes are rejected", async () => {
  await withStore(async ({ store }) => {
    const run = store.createRun(request);
    await assert.rejects(() => store.readEvents(run.runId, -2, 10));
    await assert.rejects(() => store.readEvents(run.runId, -1, 0));
    await assert.rejects(() => store.readEvents(run.runId, -1, 1001));
  });
});
