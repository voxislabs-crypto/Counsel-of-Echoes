import assert from "node:assert/strict";
import { mkdtemp, open, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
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
    assert.deepEqual((await readdir(directory)).filter((name) => name.endsWith(".json")).sort(), [`${run.runId}.json`]);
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

test("initialize restores the persisted run inventory and ignores malformed records", async () => {
  await withStore(async ({ directory, store }) => {
    const first = store.createRun(request);
    const second = store.createRun({ ...request, question: "A second persisted question" });
    await store.appendEvent(first.runId, eventFor("persisted"));
    await store.appendEvent(second.runId, eventFor("second-persisted"));

    const malformedId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await writeFile(path.join(directory, `${malformedId}.json`), "{not-json", "utf8");

    const restarted = new RunStore(directory);
    await restarted.initialize();
    const runs = restarted.listRuns();

    assert.equal(runs.length, 2);
    assert.deepEqual(new Set(runs.map((run) => run.runId)), new Set([first.runId, second.runId]));
    assert.equal(runs.find((run) => run.runId === first.runId)?.events.length, 1);
    assert.equal(await restarted.readRun(malformedId), undefined);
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


test("RunStore persists session lifecycle events independently with replay and idempotency", async () => {
  await withStore(async ({ directory, store }) => {
    const sessionId = "12345678-1234-4234-8234-123456789abc";
    const created = {
      sessionId,
      type: "conversation.session.created" as const,
      occurredAt: "2026-12-29T08:00:00.000Z",
      payload: {
        schemaVersion: 1 as const,
        personalityId: 25,
        createdAt: "2026-12-29T08:00:00.000Z",
        lastActivityAt: "2026-12-29T08:00:00.000Z",
        absoluteExpiresAt: "2026-12-30T08:00:00.000Z",
        expiredAt: null,
        expiryReason: null
      }
    };
    const first = await store.appendSessionEventWithReceipt(created, { idempotencyKey: "session-created:123" });
    assert.equal(first.duplicate, false);
    const duplicate = await store.appendSessionEventWithReceipt(created, { idempotencyKey: "session-created:123" });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.event.eventId, first.event.eventId);

    const expired = await store.appendSessionEvent({
      ...created,
      type: "conversation.session.expired",
      occurredAt: "2026-12-29T08:30:00.000Z",
      payload: {
        ...created.payload,
        lastActivityAt: "2026-12-29T08:00:00.000Z",
        expiredAt: "2026-12-29T08:30:00.000Z",
        expiryReason: "idle_timeout"
      }
    }, { idempotencyKey: "session-expired:123" });
    assert.equal(expired.seq, 1);

    const restarted = new RunStore(directory);
    await restarted.initialize();
    const page = restarted.readSessionEvents(sessionId, -1, 1);
    assert.deepEqual(page?.events.map((event) => event.type), ["conversation.session.created"]);
    assert.equal(page?.hasMore, true);
    const next = restarted.readSessionEvents(sessionId, page?.nextAfterSeq ?? -1, 10);
    assert.deepEqual(next?.events.map((event) => event.type), ["conversation.session.expired"]);
    assert.equal(next?.headSeq, 1);
  });
});

test("RunStore rejects malformed session lifecycle payloads", async () => {
  await withStore(async ({ store }) => {
    await assert.rejects(() => store.appendSessionEvent({
      sessionId: "12345678-1234-4234-8234-123456789abc",
      type: "conversation.session.expired",
      occurredAt: "2026-12-29T08:30:00.000Z",
      payload: {
        schemaVersion: 1,
        personalityId: 25,
        createdAt: "2026-12-29T08:00:00.000Z",
        lastActivityAt: "2026-12-29T08:00:00.000Z",
        absoluteExpiresAt: "2026-12-30T08:00:00.000Z",
        expiredAt: null,
        expiryReason: null
      }
    }));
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
