import assert from "node:assert/strict";
import test from "node:test";
import { retryAfterToMs } from "./safeFetch.js";

const now = Date.parse("2026-11-29T00:00:00.000Z");

test("Retry-After seconds and dates become a capped delay", () => {
  assert.equal(retryAfterToMs(undefined, now), undefined);
  assert.equal(retryAfterToMs("0", now), 0);
  assert.equal(retryAfterToMs("2", now), 2_000);
  assert.equal(retryAfterToMs("120", now), 60_000);
  assert.equal(retryAfterToMs("nope", now), undefined);
  assert.equal(retryAfterToMs(new Date(now + 2_000).toUTCString(), now), 2_000);
  assert.equal(retryAfterToMs(new Date(now - 2_000).toUTCString(), now), 0);
});
