import assert from "node:assert/strict";
import { mkdtemp, open, readFile, readdir, rename, rm, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SeatBindingStore, type SeatBinding, type SeatBindingPersistence } from "./seatBindings.js";

const original: SeatBinding[] = [
  { seatId: "gpt", providerId: "openai", modelId: "original-model" },
  { seatId: "claude", providerId: "anthropic", modelId: "analyst-model" },
  { seatId: "grok", providerId: "ollama", modelId: "gremlin-model" }
];

const replacement: SeatBinding[] = [
  { seatId: "gpt", providerId: "ollama", modelId: "strategy-model" },
  { seatId: "claude", providerId: "ollama", modelId: "analysis-model" },
  { seatId: "grok", providerId: "xai", modelId: "challenge-model" }
];

const workingOperations: SeatBindingPersistence = {
  async writeAndSync(filePath, content) {
    const file = await open(filePath, "wx", 0o600);
    try {
      await file.writeFile(content, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
  },
  replace: rename,
  remove: unlink
};

test("a failed seat-binding write keeps the previous assignments in memory and on disk", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-seat-bindings-"));
  try {
    await seed(directory);
    const before = await disk(directory);
    const store = new SeatBindingStore(directory, {
      ...workingOperations,
      async writeAndSync(filePath, content) {
        await workingOperations.writeAndSync(filePath, content);
        throw new Error("simulated disk write failure containing local-secret-must-not-leak");
      }
    });
    await store.initialize();

    await assert.rejects(store.save(replacement), (error: unknown) => {
      assert.match(String(error), /Seat assignments could not be saved/);
      assert.equal(String(error).includes("local-secret-must-not-leak"), false);
      assert.equal(String(error).includes("strategy-model"), false);
      return true;
    });

    assert.deepEqual(store.getBindings(), original);
    assert.equal(await disk(directory), before);
    assert.deepEqual(await temporaryFiles(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a failed seat-binding replacement keeps the previous file and removes the temporary file", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-seat-bindings-"));
  try {
    await seed(directory);
    const before = await disk(directory);
    let temporaryPath = "";
    const store = new SeatBindingStore(directory, {
      ...workingOperations,
      async writeAndSync(filePath, content) {
        temporaryPath = filePath;
        await workingOperations.writeAndSync(filePath, content);
      },
      async replace() {
        throw new Error("simulated replacement failure");
      }
    });
    await store.initialize();

    await assert.rejects(store.save(replacement), /Seat assignments could not be saved/);

    assert.deepEqual(store.getBindings(), original);
    assert.equal(await disk(directory), before);
    assert.equal(temporaryPath.startsWith(path.join(directory, "seat-bindings.json.")), true);
    await assert.rejects(readFile(temporaryPath, "utf8"));
    assert.deepEqual(await temporaryFiles(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("invalid seat bindings do not change memory or disk", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-seat-bindings-"));
  try {
    await seed(directory);
    const before = await disk(directory);
    const store = new SeatBindingStore(directory);
    await store.initialize();

    await assert.rejects(
      store.save([{ seatId: "gpt", providerId: "openai", modelId: "ok" }, { seatId: "gpt", providerId: "openai", modelId: "again" }]),
      /one model assignment/
    );

    assert.deepEqual(store.getBindings(), original);
    assert.equal(await disk(directory), before);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("seat-binding fallbacks persist for the Judge and reject invalid provider or model values", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-seat-bindings-"));
  try {
    const store = new SeatBindingStore(directory);
    await store.initialize();
    const withFallback: SeatBinding[] = [
      ...original,
      {
        seatId: "judge",
        providerId: "openai",
        modelId: "judge-primary",
        fallback: { providerId: "openrouter", modelId: "judge-fallback" }
      }
    ];
    await store.save(withFallback);

    const reloaded = new SeatBindingStore(directory);
    await reloaded.initialize();
    assert.deepEqual(store.getBindings(), withFallback);
    assert.deepEqual(reloaded.getBindings(), withFallback);
    assert.deepEqual(reloaded.list().find((seat) => seat.seatId === "judge")?.modelBinding?.fallback, {
      providerId: "openrouter",
      modelId: "judge-fallback"
    });

    await assert.rejects(
      reloaded.save([
        ...original,
        {
          seatId: "judge",
          providerId: "openai",
          modelId: "judge-primary",
          fallback: { providerId: "unknown-provider" as never, modelId: "judge-fallback" }
        }
      ]),
      /fallback has an invalid provider or model/
    );
    await assert.rejects(
      reloaded.save([
        ...original,
        {
          seatId: "judge",
          providerId: "openai",
          modelId: "judge-primary",
          fallback: { providerId: "openrouter", modelId: "   " }
        }
      ]),
      /fallback has an invalid provider or model/
    );
    assert.deepEqual(reloaded.getBindings(), withFallback);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("overlapping seat-binding saves publish the last completed assignment", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coe-seat-bindings-"));
  try {
    const store = new SeatBindingStore(directory);
    await store.initialize();
    const first = original.map((binding) => ({ ...binding, modelId: `${binding.modelId}-first` }));
    await Promise.all([store.save(original), store.save(first), store.save(replacement)]);

    const reloaded = new SeatBindingStore(directory);
    await reloaded.initialize();
    assert.deepEqual(store.getBindings(), replacement);
    assert.deepEqual(reloaded.getBindings(), replacement);
    assert.deepEqual(await temporaryFiles(directory), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function seed(directory: string): Promise<void> {
  const store = new SeatBindingStore(directory);
  await store.initialize();
  await store.save(original);
}

async function disk(directory: string): Promise<string> {
  return readFile(path.join(directory, "seat-bindings.json"), "utf8");
}

async function temporaryFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory);
  return entries.filter((entry) => entry.includes(".tmp"));
}
