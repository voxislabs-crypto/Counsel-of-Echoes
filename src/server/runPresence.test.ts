import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import type { RunRequest } from "../core/schemas.js";
import { RunStore } from "../store/runStore.js";
import { RunPresence } from "./runPresence.js";
import { attachCouncilWebSocket } from "./websocket.js";

test("the last subscriber starts one grace and a second unsubscribe does not arm another", async () => {
  const cancelled: string[] = [];
  const presence = new RunPresence({
    graceMs: 40,
    isActive: () => true,
    cancelRun: (runId) => {
      cancelled.push(runId);
      return true;
    }
  });
  try {
    presence.unsubscribe("never-subscribed");
    presence.subscribe("run-a");
    presence.subscribe("run-a");
    presence.unsubscribe("run-a");
    assert.equal(presence.subscriberCount("run-a"), 1);
    await delay(60);
    assert.deepEqual(cancelled, []);
    presence.unsubscribe("run-a");
    presence.unsubscribe("run-a");
    await delay(20);
    assert.deepEqual(cancelled, []);
    await delay(40);
    assert.deepEqual(cancelled, ["run-a"]);
  } finally {
    presence.dispose();
  }
});

test("resubscribing during the grace keeps the run, and a finished run is not cancelled", async () => {
  const cancelled: string[] = [];
  let active = true;
  const presence = new RunPresence({
    graceMs: 40,
    isActive: () => active,
    cancelRun: (runId) => {
      cancelled.push(runId);
      return true;
    }
  });
  try {
    presence.subscribe("run-a");
    presence.unsubscribe("run-a");
    presence.subscribe("run-a");
    await delay(70);
    assert.deepEqual(cancelled, []);

    presence.unsubscribe("run-a");
    active = false;
    await delay(70);
    assert.deepEqual(cancelled, []);
  } finally {
    presence.dispose();
  }
});

test("switching a subscriber from one run to another arms only the run that was left", async () => {
  const cancelled: string[] = [];
  const presence = new RunPresence({
    graceMs: 30,
    isActive: () => true,
    cancelRun: (runId) => {
      cancelled.push(runId);
      return true;
    }
  });
  try {
    presence.subscribe("run-a");
    presence.subscribe("run-b");
    presence.unsubscribe("run-a");
    await delay(50);
    assert.deepEqual(cancelled, ["run-a"]);
    assert.equal(presence.subscriberCount("run-b"), 1);
  } finally {
    presence.dispose();
  }
});

test("closing the last chamber socket aborts after the grace and a new socket clears it", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "coe-presence-"));
  const store = new RunStore(path.join(directory, "runs"));
  await store.initialize();
  const running = store.createRun(chamberRequest("Should closing the last socket abort this chamber run?"));
  const refreshed = store.createRun(chamberRequest("Should a refreshed socket keep this chamber run alive?"));
  await store.setStatus(running.runId, "running");
  await store.setStatus(refreshed.runId, "running");
  const cancelled: string[] = [];
  const presence = new RunPresence({
    graceMs: 80,
    isActive: (runId) => {
      const status = store.getRun(runId)?.status;
      return status === "pending" || status === "running";
    },
    cancelRun: (runId) => {
      cancelled.push(runId);
      return true;
    }
  });
  const server = http.createServer();
  attachCouncilWebSocket(server, store, presence);
  const port = await listen(server);
  try {
    const first = await openSocket(port);
    first.send(JSON.stringify({ type: "subscribe", runId: running.runId }));
    await waitFor(() => presence.subscriberCount(running.runId) === 1);
    const closed = onceClosed(first);
    first.close();
    await closed;
    await delay(30);
    assert.deepEqual(cancelled, []);
    await delay(80);
    assert.deepEqual(cancelled, [running.runId]);

    const refresh = await openSocket(port);
    refresh.send(JSON.stringify({ type: "subscribe", runId: refreshed.runId }));
    await waitFor(() => presence.subscriberCount(refreshed.runId) === 1);
    const refreshClosed = onceClosed(refresh);
    refresh.close();
    await refreshClosed;
    const next = await openSocket(port);
    next.send(JSON.stringify({ type: "subscribe", runId: refreshed.runId }));
    await waitFor(() => presence.subscriberCount(refreshed.runId) === 1);
    await delay(120);
    assert.deepEqual(cancelled, [running.runId]);
    next.close();
  } finally {
    presence.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

function chamberRequest(question: string): RunRequest {
  return {
    question,
    context: "",
    research: false,
    lens: "general",
    mode: "mock"
  };
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(address && typeof address === "object" ? address.port : 0);
    });
  });
}

function openSocket(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      origin: `http://127.0.0.1:${port}`
    });
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function onceClosed(socket: WebSocket): Promise<void> {
  return new Promise((resolve) => socket.once("close", () => resolve()));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > 2_000) throw new Error("timed out waiting for a subscriber");
    await delay(10);
  }
}
