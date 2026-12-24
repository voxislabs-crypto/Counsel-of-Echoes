import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ConversationStore, writeAtomic } from "./store.js";

test("conversation create, reload, and message order survive a new store", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-conversation-"));

  try {
    const store = new ConversationStore(dir);
    await store.initialize();
    const created = await store.create({ topic: "harbor" });
    created.messages.push({
      messageId: "00000000-0000-4000-8000-000000000001",
      seq: 0,
      role: "user",
      kind: "chat",
      content: "First",
      createdAt: created.createdAt
    }, {
      messageId: "00000000-0000-4000-8000-000000000002",
      seq: 1,
      role: "assistant",
      kind: "chat",
      content: "Second",
      createdAt: created.createdAt
    });
    await store.commit(created);

    const reloaded = new ConversationStore(dir);
    await reloaded.initialize();
    const record = reloaded.get(created.conversationId);
    assert.ok(record);
    assert.equal(record.metadata.topic, "harbor");
    assert.deepEqual(record.messages.map((message) => message.content), ["First", "Second"]);
    assert.deepEqual(record.messages.map((message) => message.seq), [0, 1]);
    assert.equal(reloaded.list()[0]?.messageCount, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an older conversation file without blackboard refs still loads", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-conversation-"));
  try {
    const store = new ConversationStore(dir);
    await store.initialize();
    const created = await store.create();
    const target = path.join(dir, `${created.conversationId}.json`);
    const saved = JSON.parse(await readFile(target, "utf8")) as {
      orchestrations?: unknown;
      pendingDeliberation: {
        question: string;
        reason: string;
        offeredAt: string;
        kind?: string;
      } | null;
    };
    delete saved.orchestrations;
    saved.pendingDeliberation = {
      question: "Choose the event log or the queue for receipts.",
      reason: "Confirm before convening the chamber.",
      offeredAt: created.createdAt
    };
    await writeFile(target, JSON.stringify(saved), "utf8");

    const reloaded = new ConversationStore(dir);
    await reloaded.initialize();
    const record = reloaded.get(created.conversationId);
    assert.deepEqual(record?.orchestrations, []);
    assert.equal(record?.pendingDeliberation?.kind, "chamber");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a corrupt conversation file is skipped and a failed write keeps the previous record", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "coe-conversation-"));

  try {
    await writeFile(path.join(dir, "00000000-0000-4000-8000-000000000099.json"), "{", "utf8");
    let writes = 0;
    const store = new ConversationStore(dir, {
      writer: async (target, contents) => {
        writes += 1;
        if (writes > 1) throw new Error("disk full");
        await writeAtomic(target, contents);
      }
    });
    await store.initialize();
    const created = await store.create();
    assert.equal(store.list().some((item) => item.conversationId === created.conversationId), true);

    const broken = store.get(created.conversationId);
    assert.ok(broken);
    broken.title = "Changed";
    await assert.rejects(() => store.commit(broken), /disk full/);
    assert.equal(store.get(created.conversationId)?.title, "New conversation");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
