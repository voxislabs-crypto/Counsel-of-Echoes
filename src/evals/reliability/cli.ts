import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CouncilService } from "../../core/council.js";
import type { RunRecord } from "../../core/schemas.js";
import { createProviderForAgent, readRuntimeConfig } from "../../providers/index.js";
import { RunStore } from "../../store/runStore.js";
import { loadReliabilityBenchmark } from "./benchmarkV1.js";
import type { ArmRequest } from "./harness.js";
import { runReliabilitySuite } from "./harness.js";
import { blindPacket, compareHumanToHeuristic, humanReviewFileSchema, recordHumanReview, renderHumanComparison } from "./humanReview.js";
import { reliabilityCliAction, reliabilityCliMode, reliabilityEvalId, reliabilityScoresPath } from "./mode.js";
import { observeBaseline, observeCouncilRun, renderBaselineAnswer } from "./observe.js";
import type { ArmObservation } from "./types.js";
import { renderReliabilityReport } from "./report.js";
import { ReliabilityStore } from "./store.js";

async function main() {
  const action = reliabilityCliAction(process.argv);
  if (action === "packet") {
    await writeBlindPacket();
    return;
  }
  if (action === "record") {
    await recordBlindScores();
    return;
  }
  await runSuite();
}

async function writeBlindPacket(): Promise<void> {
  const store = new ReliabilityStore();
  const suite = await loadRequestedSuite(store);
  const packet = blindPacket(suite, loadReliabilityBenchmark());
  const directory = path.resolve(process.cwd(), "data", "reliability", "packets");
  await mkdir(directory, { recursive: true });
  const target = path.join(directory, `${suite.evalId}.json`);
  await writeFile(target, JSON.stringify(packet, null, 2), "utf8");
  console.log(`Blind packet ${target}`);
  console.log("Score the answers from 0 to 5. The letters do not name the configuration.");
}

async function recordBlindScores(): Promise<void> {
  const scoresPath = path.resolve(process.cwd(), reliabilityScoresPath(process.argv));
  const review = humanReviewFileSchema.parse(JSON.parse(await readFile(scoresPath, "utf8")));
  const requested = reliabilityEvalId(process.argv);
  if (requested && requested !== review.evalId) {
    throw new Error("The --eval id does not match the review file.");
  }
  const store = new ReliabilityStore();
  const suite = await store.get(review.evalId);
  if (!suite) throw new Error(`No stored reliability suite ${review.evalId}.`);
  const recorded = recordHumanReview(suite, review);
  await store.persist(recorded);
  const comparison = compareHumanToHeuristic(recorded);
  console.log(renderHumanComparison(recorded, comparison));
  console.log(`Stored human scores on ${review.evalId}. Heuristic scores were left as they were.`);
}

async function loadRequestedSuite(store: ReliabilityStore) {
  const requested = reliabilityEvalId(process.argv);
  const suite = requested ? await store.get(requested) : await store.latest();
  if (!suite) {
    throw new Error(requested
      ? `No stored reliability suite ${requested}.`
      : "No stored reliability suite. Run npm run eval:reliability:mock first.");
  }
  return suite;
}

async function runSuite(): Promise<void> {
  const mode = reliabilityCliMode(process.argv);
  const config = readRuntimeConfig();
  const cases = loadReliabilityBenchmark();
  const store = new ReliabilityStore();
  await store.initialize();
  const previous = await store.latest(mode);
  const runs = new RunStore();
  await runs.initialize();
  const council = new CouncilService(runs, config);
  let providerNote = `mode ${mode}; provider details were not recorded`;

  const suite = await runReliabilitySuite({
    cases,
    mode,
    createdAt: new Date().toISOString(),
    evalId: store.createId(),
    previous,
    providerNote: () => providerNote,
    runArm: async (request) => {
      const outcome = await runConfiguredArm(request, mode, config, council);
      if (outcome.record) providerNote = describeRun(outcome.record, config.baselineAgent, mode);
      return outcome.observation;
    }
  });

  await store.persist(suite);
  console.log(renderReliabilityReport(suite));
  console.log(`Stored ${path.join("data", "reliability", `${suite.evalId}.json`)}`);
  console.log("Human scores are empty. npm run eval:reliability:packet writes a blind scoring file.");
}

type ConfiguredArm = {
  observation: ArmObservation;
  record?: RunRecord;
};

async function runConfiguredArm(
  request: ArmRequest,
  mode: "mock" | "live" | "ollama",
  config: ReturnType<typeof readRuntimeConfig>,
  council: CouncilService
): Promise<ConfiguredArm> {
  if (request.arm === "baseline") {
    const startedAt = new Date().toISOString();
    const provider = createProviderForAgent(config, config.baselineAgent, mode);
    const proposal = await provider.propose({
      question: request.question,
      context: request.context,
      peers: []
    });
    return {
      observation: observeBaseline({
        answer: renderBaselineAnswer(proposal),
        proposal,
        startedAt,
        finishedAt: new Date().toISOString()
      })
    };
  }

  const record = await council.runAndWait({
    question: request.question,
    context: request.context,
    mode,
    research: request.research
  });
  return {
    observation: observeCouncilRun(request.arm, record),
    record
  };
}

function describeRun(record: RunRecord, baselineAgent: string, mode: string): string {
  const route = record.events.find((event) => event.type === "route.selected");
  const providers = route?.payload.providers;
  if (!Array.isArray(providers)) return `mode ${mode}; baseline ${baselineAgent}`;
  const seats = providers.flatMap((provider) => {
    if (!provider || typeof provider !== "object" || !("agentId" in provider) || !("modelName" in provider)) return [];
    return [`${String(provider.agentId)}/${String(provider.modelName)}`];
  });
  return `mode ${record.request.mode ?? mode}; seats ${seats.join(", ") || "unrecorded"}; baseline ${baselineAgent}`;
}

const invoked = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
