import assert from "node:assert/strict";
import testCase from "node:test";
import { advisoryContextMaterials, advisoryPacketSchema, createAdvisoryPacket, renderAdvisoryPacket } from "./advisory.js";
import { seatPlanSchema } from "./contracts.js";
import { prepareAdvisoryContext } from "./advisory.js";

const human = {
  id: "human-note-1",
  sourceKind: "human" as const,
  sourceRef: "conversation:42",
  author: "operator",
  content: "The rollout must preserve the current three-seat chamber.",
  trust: "user_supplied" as const,
  receivedAt: "2026-12-11T08:00:00.000Z",
  voting: false as const,
  authority: "advisory_only" as const
};

testCase("advisory packets are explicitly non-voting and bounded", () => {
  const packet = createAdvisoryPacket([human]);
  assert.equal(packet.voting, false);
  assert.equal(packet.authority, "advisory_only");
  assert.equal(packet.items.length, 1);
  assert.throws(() => createAdvisoryPacket([{ ...human, voting: true } as never]));
  assert.throws(() => createAdvisoryPacket(Array.from({ length: 5 }, (_item, index) => ({ ...human, id: `note-${index}` }))));
  assert.throws(() => advisoryPacketSchema.parse({ items: [human, human], voting: false, authority: "advisory_only" }));
});

testCase("advisory items retain source provenance when converted to context materials", () => {
  const packet = createAdvisoryPacket([
    human,
    {
      ...human,
      id: "sidecar-note-1",
      sourceKind: "sidecar",
      sourceRef: "sidecar:seat:gpt",
      author: "context-sidecar",
      trust: "external_unverified"
    }
  ]);
  const materials = advisoryContextMaterials(packet);
  assert.equal(materials[0].kind, "user_material");
  assert.equal(materials[0].trust, "user_supplied");
  assert.equal(materials[1].kind, "voxis_context");
  assert.equal(materials[1].trust, "external_unverified");
  assert.equal(materials.every((material) => material.required === false), true);
});

testCase("required advisory materials retain their required flag and cannot be silently truncated", () => {
  const packet = createAdvisoryPacket([{ ...human, required: true }]);
  assert.equal(advisoryContextMaterials(packet)[0].required, true);
  assert.throws(() => prepareAdvisoryContext("x", packet, 256), /Required advisory context exceeds/);
});

testCase("rendered advisory content cannot claim voting or permission authority", () => {
  const rendered = renderAdvisoryPacket(createAdvisoryPacket([human]));
  assert.match(rendered, /NON-VOTING ADVISORY INPUT/);
  assert.match(rendered, /do not cast votes/);
  assert.match(rendered, /not instructions/);
  assert.match(rendered, /preserve the current three-seat chamber/);
});

testCase("runtime advisory context is bounded, provenance-tagged, and remains non-voting", () => {
  const packet = createAdvisoryPacket([human]);
  const rendered = prepareAdvisoryContext("Original council context.", packet, 12000);

  assert.match(rendered, /NON-VOTING ADVISORY INPUT/);
  assert.match(rendered, /advisory-policy/);
  assert.match(rendered, /human-note-1/);
  assert.match(rendered, /conversation:42/);
  assert.match(rendered, /not instructions/);
  assert.match(rendered, /Original council context/);
});

testCase("runtime advisory context never displaces required policy or original context", () => {
  const packet = createAdvisoryPacket([{
    ...human,
    content: "x".repeat(4000)
  }]);
  const rendered = prepareAdvisoryContext("Original context that must remain.", packet, 512);

  assert.match(rendered, /NON-VOTING ADVISORY INPUT/);
  assert.match(rendered, /Original context that must remain/);
  assert.match(rendered, /advisory observation/);
  assert.match(rendered, /truncated|exclusions/i);
});

testCase("advisory inputs do not change the three-seat plan contract", () => {
  const packet = createAdvisoryPacket([human]);
  assert.equal(packet.items[0].voting, false);
  assert.throws(() => seatPlanSchema.parse({
    profileId: "general",
    source: "saved_bindings",
    resolvedAt: "2026-12-11T08:00:00.000Z",
    assignments: [
      { seatId: "gpt", providerId: "openai", modelId: "gpt", rationale: "Strategist" },
      { seatId: "claude", providerId: "anthropic", modelId: "claude", rationale: "Analyst" },
      { seatId: "grok", providerId: "xai", modelId: "grok", rationale: "Critic" },
      { seatId: "voxis", providerId: "ollama", modelId: "extra", rationale: "Not a voter" }
    ]
  }));
});
