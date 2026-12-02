import assert from "node:assert/strict";
import test from "node:test";
import { findClaimOverlaps } from "./claimOverlap.js";

test("a narrower claim covered by a broader one is entailment, with the narrower claim on the left", () => {
  const notes = findClaimOverlaps([
    {
      claimRef: "broad",
      statement: "Pineapple balances the flavors on a savory pizza.",
      disposition: "accepted"
    },
    {
      claimRef: "narrow",
      statement: "Pineapple balances the flavors.",
      disposition: "monitor"
    }
  ]);
  const entailment = notes.find((note) => note.relation === "entailment");
  assert.ok(entailment);
  assert.equal(entailment.leftRef, "narrow");
  assert.equal(entailment.rightRef, "broad");
});

test("accepted and rejected claims that share a specific stem are a contradiction", () => {
  const notes = findClaimOverlaps([
    {
      claimRef: "yes",
      statement: "The seashells are a plot device to advance the story.",
      disposition: "accepted"
    },
    {
      claimRef: "no",
      statement: "The seashells are a plot device with no story purpose.",
      disposition: "rejected"
    },
    {
      claimRef: "budget",
      statement: "The quarterly budget should stay fixed.",
      disposition: "monitor"
    },
    {
      claimRef: "voice",
      statement: "Voice cloning needs a separate consent record.",
      disposition: "monitor"
    }
  ]);
  const contradiction = notes.find((note) => note.relation === "contradiction");
  assert.ok(contradiction);
  assert.ok(contradiction.shared.length >= 1);
  assert.equal(
    [contradiction.leftRef, contradiction.rightRef].sort().join(","),
    "no,yes"
  );
});

test("unrelated claims produce no overlap note", () => {
  const notes = findClaimOverlaps([
    {
      claimRef: "a",
      statement: "The budget should stay fixed for the quarter.",
      disposition: "accepted"
    },
    {
      claimRef: "b",
      statement: "Voice cloning needs a separate consent record.",
      disposition: "rejected"
    }
  ]);
  assert.deepEqual(notes, []);
});
