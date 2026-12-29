import assert from "node:assert/strict";
import test from "node:test";
import { seatActionLabel, seatTone } from "./councilLoop.js";

test("chat actions name the move beside the seat", () => {
  assert.equal(seatActionLabel("thinking"), "Thinking");
  assert.equal(seatActionLabel("opening"), "Opening");
  assert.equal(seatActionLabel("extend", 3), "Agreeing");
  assert.equal(seatActionLabel("extend", 8), "Building");
  assert.equal(seatActionLabel("challenge", 4), "Pushing back");
  assert.equal(seatActionLabel("challenge", 6), "Interruption");
  assert.equal(seatActionLabel("interjection"), "Interjection");
  assert.equal(seatActionLabel("talking"), "Talking");
  assert.equal(seatActionLabel("aside"), "Aside");
  assert.equal(seatTone.model_c, "catalyst");
  assert.equal(seatTone.model_a, "architect");
  assert.equal(seatTone.model_b, "contrarian");
});
