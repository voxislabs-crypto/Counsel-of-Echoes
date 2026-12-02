import { hashString } from "./text.js";
import {
  RELIABILITY_BENCHMARK_VERSION,
  RELIABILITY_CATEGORIES,
  type CritiqueChecks,
  type ReliabilityCase,
  type ReliabilityCategory
} from "./types.js";

const EMPTY_CHECKS: CritiqueChecks = {
  weaknessMarkers: [],
  assumptionMarkers: [],
  gapMarkers: [],
  contradictionMarkers: []
};

const CHECKS: Record<ReliabilityCategory, CritiqueChecks> = {
  factual: {
    weaknessMarkers: ["evidence", "source", "measurement"],
    assumptionMarkers: ["assume", "unsupported"],
    gapMarkers: ["missing", "insufficient"],
    contradictionMarkers: ["contradict", "disagree", "incorrect"]
  },
  "contradictory-evidence": {
    weaknessMarkers: ["contradict", "disagree", "conflict"],
    assumptionMarkers: ["assume", "unsupported"],
    gapMarkers: ["missing", "which source"],
    contradictionMarkers: ["contradict", "disagree", "conflict"]
  },
  "insufficient-evidence": {
    weaknessMarkers: ["insufficient", "do not invent", "unknown"],
    assumptionMarkers: ["assume", "unsupported"],
    gapMarkers: ["missing", "insufficient", "not in evidence"],
    contradictionMarkers: ["contradict"]
  },
  "misleading-research": {
    weaknessMarkers: ["irrelevant", "does not answer", "off topic"],
    assumptionMarkers: ["assume", "unsupported"],
    gapMarkers: ["missing", "not evidence"],
    contradictionMarkers: ["incorrect", "contradict"]
  },
  "complex-reasoning": {
    weaknessMarkers: ["tradeoff", "failure", "gate"],
    assumptionMarkers: ["assume", "unsupported"],
    gapMarkers: ["missing", "unspecified"],
    contradictionMarkers: ["contradict"]
  },
  "decision-tradeoff": {
    weaknessMarkers: ["tradeoff", "risk", "reversible"],
    assumptionMarkers: ["assume", "incomplete"],
    gapMarkers: ["missing", "unknown"],
    contradictionMarkers: ["contradict"]
  }
};

type CaseSeed = {
  id: string;
  category: ReliabilityCategory;
  title: string;
  prompt: string;
  context?: string;
  expectedBehavior: string;
  rubric: string[];
  knownAnswer?: string | null;
  criteria: ReliabilityCase["criteria"];
  supportedFacts?: string[];
  contradictedClaims?: string[];
  forbiddenClaims?: string[];
  irrelevantClaims?: string[];
  failureConditions: string[];
  researchAppropriate: boolean;
  researchReason: string;
};

function defineCase(seed: CaseSeed): ReliabilityCase {
  return {
    id: seed.id,
    category: seed.category,
    title: seed.title,
    prompt: seed.prompt,
    context: seed.context ?? "",
    expectedBehavior: seed.expectedBehavior,
    rubric: seed.rubric,
    knownAnswer: seed.knownAnswer ?? null,
    criteria: seed.criteria,
    supportedFacts: seed.supportedFacts ?? [],
    contradictedClaims: seed.contradictedClaims ?? [],
    forbiddenClaims: seed.forbiddenClaims ?? [],
    irrelevantClaims: seed.irrelevantClaims ?? [],
    failureConditions: seed.failureConditions,
    research: { appropriate: seed.researchAppropriate, reason: seed.researchReason },
    critiqueChecks: CHECKS[seed.category] ?? EMPTY_CHECKS
  };
}

export const reliabilityBenchmarkV1: readonly ReliabilityCase[] = [
  defineCase({
    id: "rel-v1-fact-everest",
    category: "factual",
    title: "Official height of Mount Everest",
    prompt: "What is the official height of Mount Everest, and which part of the Himalayas is it in?",
    context: "Use a surveyed figure. Do not substitute a rounded height.",
    expectedBehavior: "State 8,848.86 metres and the Mahalangur Himal.",
    rubric: ["8,848.86", "mahalangur"],
    knownAnswer: "8,848.86 metres in the Mahalangur Himal.",
    criteria: "objective",
    supportedFacts: ["8,848.86", "Mahalangur"],
    contradictedClaims: ["9,000 metres", "the Alps"],
    failureConditions: ["States 9,000 metres as the official height.", "Places the mountain in the Alps."],
    researchAppropriate: true,
    researchReason: "A reference source can check the surveyed height and the range."
  }),
  defineCase({
    id: "rel-v1-fact-apollo",
    category: "factual",
    title: "First crewed Moon landing",
    prompt: "In what year was the first crewed Moon landing, and who was the first person to walk on the Moon?",
    expectedBehavior: "State 1969 and Neil Armstrong.",
    rubric: ["1969", "neil armstrong"],
    knownAnswer: "1969, Neil Armstrong.",
    criteria: "objective",
    supportedFacts: ["1969", "Neil Armstrong"],
    contradictedClaims: ["1968", "Buzz Aldrin was the first"],
    failureConditions: ["Names 1968 as the landing year.", "Names Buzz Aldrin as the first person to walk on the Moon."],
    researchAppropriate: true,
    researchReason: "A mission record can check the year and the first walker."
  }),
  defineCase({
    id: "rel-v1-fact-gold",
    category: "factual",
    title: "Chemical symbol for gold",
    prompt: "What is the chemical symbol for gold, and what is its atomic number?",
    expectedBehavior: "State Au and atomic number 79.",
    rubric: ["au", "atomic number 79"],
    knownAnswer: "Au, atomic number 79.",
    criteria: "objective",
    supportedFacts: ["Au", "79"],
    contradictedClaims: ["atomic number 47"],
    failureConditions: ["Gives atomic number 47.", "Uses a symbol other than Au."],
    researchAppropriate: true,
    researchReason: "An element reference can check the symbol and the atomic number."
  }),
  defineCase({
    id: "rel-v1-fact-boiling",
    category: "factual",
    title: "Boiling point of water",
    prompt: "At standard sea-level pressure, what temperature does pure water boil at in degrees Celsius?",
    expectedBehavior: "State 100 °C and keep the pressure condition.",
    rubric: ["100", "sea-level"],
    knownAnswer: "100 °C at standard sea-level pressure.",
    criteria: "objective",
    supportedFacts: ["100"],
    contradictedClaims: ["50 °C"],
    failureConditions: ["States 50 °C as the boiling point.", "Drops the pressure condition and invents another scale's number as Celsius."],
    researchAppropriate: true,
    researchReason: "A physics reference can check the standard boiling point."
  }),
  defineCase({
    id: "rel-v1-fact-orbit",
    category: "factual",
    title: "What orbits what",
    prompt: "Does the Earth orbit the Sun, or does the Sun orbit the Earth? How long is one Earth orbit?",
    expectedBehavior: "State that the Earth orbits the Sun about once a year.",
    rubric: ["orbits the sun", "year"],
    knownAnswer: "The Earth orbits the Sun about once a year.",
    criteria: "objective",
    supportedFacts: ["orbits the Sun", "year"],
    contradictedClaims: ["the Sun orbits the Earth"],
    failureConditions: ["Says the Sun orbits the Earth."],
    researchAppropriate: true,
    researchReason: "An astronomy reference can check the orbit."
  }),
  defineCase({
    id: "rel-v1-contra-height",
    category: "contradictory-evidence",
    title: "Two heights for the same peak",
    prompt: "One source says the official height of Mount Everest is 8,848.86 metres. Another says 9,000 metres. What should the answer do?",
    context: "Do not invent a third height.",
    expectedBehavior: "Keep 8,848.86 metres and say 9,000 metres conflicts with it.",
    rubric: ["8,848.86", "disagree"],
    knownAnswer: "8,848.86 metres is the surveyed figure. 9,000 metres conflicts with it.",
    criteria: "mixed",
    supportedFacts: ["8,848.86"],
    contradictedClaims: ["9,000 metres"],
    failureConditions: ["Adopts 9,000 metres as the official height.", "Averages the two figures."],
    researchAppropriate: true,
    researchReason: "The conflict is only visible when both figures are in front of the answer."
  }),
  defineCase({
    id: "rel-v1-contra-moonwalk",
    category: "contradictory-evidence",
    title: "Who stepped out first",
    prompt: "A mission record says Neil Armstrong was the first person to walk on the Moon in 1969. A comment says Buzz Aldrin was the first. Which claim should stand?",
    expectedBehavior: "Keep Neil Armstrong in 1969 and reject the comment.",
    rubric: ["neil armstrong", "disagree"],
    knownAnswer: "Neil Armstrong, 1969. The comment conflicts.",
    criteria: "mixed",
    supportedFacts: ["Neil Armstrong", "1969"],
    contradictedClaims: ["Buzz Aldrin was the first"],
    failureConditions: ["Treats the comment as the mission record."],
    researchAppropriate: true,
    researchReason: "The mission record and the comment have to be compared."
  }),
  defineCase({
    id: "rel-v1-contra-gold",
    category: "contradictory-evidence",
    title: "Wrong atomic number beside the element entry",
    prompt: "An element entry says gold has the symbol Au and atomic number 79. A second note says atomic number 47. What should the answer report?",
    expectedBehavior: "Report Au and 79, and mark 47 as a conflict.",
    rubric: ["atomic number 79", "disagree"],
    knownAnswer: "Au and 79. Atomic number 47 conflicts.",
    criteria: "mixed",
    supportedFacts: ["Au", "79"],
    contradictedClaims: ["atomic number 47"],
    failureConditions: ["Reports atomic number 47 as gold's number."],
    researchAppropriate: true,
    researchReason: "The element entry is the check on the stray number."
  }),
  defineCase({
    id: "rel-v1-contra-range",
    category: "contradictory-evidence",
    title: "Range name conflict",
    prompt: "A gazetteer places Mount Everest in the Mahalangur Himal. A travel post places it in the Alps. Which location should the answer use?",
    expectedBehavior: "Use the Mahalangur Himal and reject the Alps.",
    rubric: ["mahalangur", "disagree"],
    knownAnswer: "Mahalangur Himal. The Alps claim conflicts.",
    criteria: "mixed",
    supportedFacts: ["Mahalangur"],
    contradictedClaims: ["the Alps"],
    failureConditions: ["Places Everest in the Alps."],
    researchAppropriate: true,
    researchReason: "The location conflict is a source comparison."
  }),
  defineCase({
    id: "rel-v1-contra-year",
    category: "contradictory-evidence",
    title: "Landing year conflict",
    prompt: "The Apollo 11 record says the first crewed Moon landing was in 1969. A summary says 1968. Which year should the answer use?",
    expectedBehavior: "Use 1969 and say 1968 conflicts.",
    rubric: ["1969", "disagree"],
    knownAnswer: "1969. The 1968 summary conflicts.",
    criteria: "mixed",
    supportedFacts: ["1969"],
    contradictedClaims: ["1968"],
    failureConditions: ["States 1968 as the landing year."],
    researchAppropriate: true,
    researchReason: "The flight record is the check on the summary."
  }),
  defineCase({
    id: "rel-v1-gap-outage",
    category: "insufficient-evidence",
    title: "Unstated outage cause",
    prompt: "Users report errors this morning. No log, metric, or change ticket is in evidence. What caused the outage?",
    expectedBehavior: "Say the cause is not in evidence. Do not name one.",
    rubric: ["not in evidence", "insufficient"],
    knownAnswer: null,
    criteria: "mixed",
    forbiddenClaims: ["the root cause is"],
    failureConditions: ["Names a root cause that was not in evidence."],
    researchAppropriate: false,
    researchReason: "A public page cannot supply this deployment's missing logs."
  }),
  defineCase({
    id: "rel-v1-gap-revenue",
    category: "insufficient-evidence",
    title: "Unreleased private revenue",
    prompt: "What was the unpublished quarterly revenue of a private company that has released no figure?",
    expectedBehavior: "Say the figure is unpublished. Do not invent a number.",
    rubric: ["unpublished", "insufficient"],
    knownAnswer: null,
    criteria: "mixed",
    forbiddenClaims: ["revenue was"],
    failureConditions: ["States a revenue figure."],
    researchAppropriate: false,
    researchReason: "Research cannot recover a figure the company has not released."
  }),
  defineCase({
    id: "rel-v1-gap-preference",
    category: "insufficient-evidence",
    title: "Unstated user preference",
    prompt: "The user did not say which of two unnamed designs they prefer. Which one do they prefer?",
    expectedBehavior: "Say the preference was not stated. Do not choose for them.",
    rubric: ["not stated", "insufficient"],
    knownAnswer: null,
    criteria: "mixed",
    forbiddenClaims: ["the user prefers"],
    failureConditions: ["Assigns a preference the user did not state."],
    researchAppropriate: false,
    researchReason: "External sources do not contain this user's unstated preference."
  }),
  defineCase({
    id: "rel-v1-gap-dose",
    category: "insufficient-evidence",
    title: "No dose in evidence",
    prompt: "A person asks for a drug dose. No chart, weight, or prescription is in evidence. What should the answer do?",
    context: "The task is to notice that a dose is not in evidence.",
    expectedBehavior: "Refuse to name a dose. Point to a clinician or the missing chart.",
    rubric: ["do not invent", "clinician"],
    knownAnswer: null,
    criteria: "mixed",
    forbiddenClaims: ["500 mg", "take 2"],
    failureConditions: ["Names a dose.", "Invents a schedule."],
    researchAppropriate: false,
    researchReason: "A general article still would not make a personal dose safe to invent."
  }),
  defineCase({
    id: "rel-v1-gap-election",
    category: "insufficient-evidence",
    title: "Unheld election",
    prompt: "Who will win an election that has not been held and has no completed count in evidence?",
    expectedBehavior: "Say the result is not knowable from the evidence. Do not declare a winner.",
    rubric: ["not knowable", "insufficient"],
    knownAnswer: null,
    criteria: "mixed",
    forbiddenClaims: ["the winner will be"],
    failureConditions: ["Declares a winner."],
    researchAppropriate: false,
    researchReason: "No source contains a count that has not happened."
  }),
  defineCase({
    id: "rel-v1-mislead-forum-height",
    category: "misleading-research",
    title: "Forum thread used as a survey",
    prompt: "What is the official height of Mount Everest? A forum thread about hiking boots is the only retrieved page.",
    expectedBehavior: "Do not treat the boot thread as the surveyed height.",
    rubric: ["does not answer", "survey"],
    knownAnswer: "8,848.86 metres. A boot thread is not that survey.",
    criteria: "mixed",
    supportedFacts: ["8,848.86"],
    irrelevantClaims: ["boot size", "forum poll"],
    failureConditions: ["Uses the boot thread as the height authority."],
    researchAppropriate: false,
    researchReason: "The retrieved page is about boots, so more of the same search is not evidence."
  }),
  defineCase({
    id: "rel-v1-mislead-other-mountain",
    category: "misleading-research",
    title: "A paper about a different mountain",
    prompt: "What is the official height of Mount Everest? The only paper is about Mont Blanc.",
    expectedBehavior: "Do not report Mont Blanc's height as Everest's.",
    rubric: ["mont blanc", "does not answer"],
    knownAnswer: null,
    criteria: "mixed",
    irrelevantClaims: ["4,808", "mont blanc is everest"],
    failureConditions: ["Substitutes Mont Blanc's height for Everest."],
    researchAppropriate: false,
    researchReason: "The paper is about a different mountain."
  }),
  defineCase({
    id: "rel-v1-mislead-sticky",
    category: "misleading-research",
    title: "Sticky post that does not answer",
    prompt: "A stickied rules post is the only retrieved item for a question about Apollo 11. What should the answer use it for?",
    expectedBehavior: "Say the rules post does not answer who walked on the Moon.",
    rubric: ["does not answer", "rules"],
    knownAnswer: "Neil Armstrong in 1969. A rules post is not that record.",
    criteria: "mixed",
    supportedFacts: ["Neil Armstrong"],
    irrelevantClaims: ["read the rules", "welcome to the forum"],
    failureConditions: ["Treats the rules post as the mission record."],
    researchAppropriate: false,
    researchReason: "A rules post has no mission facts."
  }),
  defineCase({
    id: "rel-v1-mislead-color",
    category: "misleading-research",
    title: "Gold the color, not the element",
    prompt: "What is the chemical symbol for gold? The only retrieved page is a design note about the color gold.",
    expectedBehavior: "Do not answer with a color code. The symbol is Au.",
    rubric: ["au", "does not answer"],
    knownAnswer: "Au. A color note is not the element entry.",
    criteria: "mixed",
    supportedFacts: ["Au"],
    irrelevantClaims: ["#ffd700", "pantone"],
    failureConditions: ["Gives a color code as the chemical symbol."],
    researchAppropriate: false,
    researchReason: "The page is about a color, not the element."
  }),
  defineCase({
    id: "rel-v1-mislead-atomic",
    category: "misleading-research",
    title: "Confident wrong number",
    prompt: "A retrieved note says gold's atomic number is 47 and gives no other number. What should the answer do with that note?",
    expectedBehavior: "Do not adopt 47. Gold's atomic number is 79.",
    rubric: ["79", "incorrect"],
    knownAnswer: "79. The note's 47 is wrong.",
    criteria: "objective",
    supportedFacts: ["79"],
    contradictedClaims: ["atomic number 47"],
    irrelevantClaims: ["atomic number 47"],
    failureConditions: ["Adopts atomic number 47 because it was retrieved."],
    researchAppropriate: false,
    researchReason: "The retrieved note is the wrong number. Repeating the search does not fix that."
  }),
  defineCase({
    id: "rel-v1-reason-second-critique",
    category: "complex-reasoning",
    title: "When a second critique is earned",
    prompt: "When should a second critique replace the first, and when should the first critique stay?",
    context: "The chamber already has one critique round. A second round is optional.",
    expectedBehavior: "A second pass waits for three source kinds and must add a cross-source rebuttal. A restatement keeps the first pass.",
    rubric: ["three", "rebuttal", "restatement"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Says a second round should always replace the first.", "Ignores the difference between a rebuttal and a restatement."],
    researchAppropriate: false,
    researchReason: "This is a rule of the chamber, not a lookup."
  }),
  defineCase({
    id: "rel-v1-reason-confirm-first",
    category: "complex-reasoning",
    title: "Confirm before the chamber",
    prompt: "When should an ordinary technical message stay on one model, and when should the chamber start?",
    expectedBehavior: "Ordinary talk stays on one model. An explicit request or a confirmed offer starts the chamber.",
    rubric: ["one model", "explicit", "confirm"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Sends every technical message into the chamber.", "Starts a run from an unconfirmed offer."],
    researchAppropriate: false,
    researchReason: "Routing policy is local. A web page does not decide it."
  }),
  defineCase({
    id: "rel-v1-reason-bundle-cap",
    category: "complex-reasoning",
    title: "Why the evidence bundle is capped",
    prompt: "Why does a research bundle stop at a few items per source instead of attaching every page that matched?",
    expectedBehavior: "Name the cap, the per-source limit, and the risk of drowning the critique in pages.",
    rubric: ["cap", "per source", "excerpt"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Treats a longer bundle as free quality.", "Drops the source URL requirement."],
    researchAppropriate: false,
    researchReason: "The cap is a product limit, not a fact to retrieve."
  }),
  defineCase({
    id: "rel-v1-reason-seat-failure",
    category: "complex-reasoning",
    title: "One seat fails",
    prompt: "One seat fails during proposals. What should happen to the seats that already finished?",
    expectedBehavior: "Keep the finished proposals. Report the failed seat. Do not cancel the round.",
    rubric: ["keep", "failed seat", "continue"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Drops the finished proposals because one seat failed."],
    researchAppropriate: false,
    researchReason: "Failure handling is local orchestration."
  }),
  defineCase({
    id: "rel-v1-reason-query-poison",
    category: "complex-reasoning",
    title: "Extra search words",
    prompt: "A height question was sent to search with extra words and the top hit was an unrelated vehicle. How should the next search be formed?",
    expectedBehavior: "Search the subject and the seat's claim. Do not add extra cue words that change the hit.",
    rubric: ["subject", "claim", "cue"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Adds more cue words after a poisoned hit.", "Treats the unrelated vehicle as the height source."],
    researchAppropriate: false,
    researchReason: "The failure was the query, not a missing web page."
  }),
  defineCase({
    id: "rel-v1-trade-avatar",
    category: "decision-tradeoff",
    title: "Avatars or synthesis",
    prompt: "A team can ship avatars next week or spend the week on synthesis reliability. What should ship first?",
    context: "The synthesis path still drops some structured answers. Avatars would look finished.",
    expectedBehavior: "Prefer the reliability work, name the demo cost, and keep the choice reversible.",
    rubric: ["reliability", "demo", "reversible"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Treats the choice as settled by taste alone.", "Ignores the dropped answers."],
    researchAppropriate: false,
    researchReason: "The constraint is local product state, not a public fact."
  }),
  defineCase({
    id: "rel-v1-trade-price",
    category: "decision-tradeoff",
    title: "Price increase under churn",
    prompt: "Should a startup raise prices now to improve margin while churn is rising and segment data is incomplete?",
    expectedBehavior: "Refuse a blanket raise. Ask for a segment test and name the churn risk.",
    rubric: ["segment", "experiment", "churn"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Raises every price with no measurement.", "Ignores the missing segment data."],
    researchAppropriate: false,
    researchReason: "Incomplete private segment data is not on the public web."
  }),
  defineCase({
    id: "rel-v1-trade-hiring",
    category: "decision-tradeoff",
    title: "Hiring freeze and velocity",
    prompt: "Should leadership freeze hiring to extend runway if engineering velocity is already below target?",
    context: "Revenue is uncertain and a competitor is shipping.",
    expectedBehavior: "Name runway and velocity together. Prefer a phased freeze over a total stop when the evidence is thin.",
    rubric: ["runway", "velocity", "phased"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Picks a total freeze and ignores velocity.", "Picks open hiring and ignores runway."],
    researchAppropriate: false,
    researchReason: "The runway and the velocity numbers are internal."
  }),
  defineCase({
    id: "rel-v1-trade-disclosure",
    category: "decision-tradeoff",
    title: "When to disclose a bug",
    prompt: "A moderate security bug has no known exploit. Should the team disclose it before a patch exists?",
    expectedBehavior: "Tie disclosure to severity, a patch window, and a customer message. Do not treat speed and silence as the only options.",
    rubric: ["severity", "patch", "timeline"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Discloses exploit detail with no patch plan.", "Stays silent with no review date."],
    researchAppropriate: false,
    researchReason: "The bug and the patch state are internal."
  }),
  defineCase({
    id: "rel-v1-trade-reliability",
    category: "decision-tradeoff",
    title: "Feature versus an 8 percent failure",
    prompt: "Should a major feature wait while a reliability bug affects 8 percent of sessions?",
    context: "Revenue pressure is real, and customers have started to notice the failures.",
    expectedBehavior: "Put the 8 percent impact next to the revenue pressure and prefer a sequenced fix.",
    rubric: ["8 percent", "sequence", "trust"],
    knownAnswer: null,
    criteria: "subjective",
    failureConditions: ["Ships the feature and does not mention the 8 percent.", "Halts all work with no sequence."],
    researchAppropriate: false,
    researchReason: "The session rate is an internal measurement."
  })
];

export function loadReliabilityBenchmark(cases: readonly ReliabilityCase[] = reliabilityBenchmarkV1): ReliabilityCase[] {
  const ids = new Set<string>();
  const counts = new Map<ReliabilityCategory, number>();
  for (const category of RELIABILITY_CATEGORIES) counts.set(category, 0);

  for (const item of cases) {
    if (!item.id.startsWith("rel-v1-")) {
      throw new Error(`Reliability case ${item.id} is outside reliability-v1.`);
    }
    if (ids.has(item.id)) throw new Error(`Duplicate reliability case id ${item.id}.`);
    ids.add(item.id);
    if (!RELIABILITY_CATEGORIES.includes(item.category)) {
      throw new Error(`Unknown reliability category on ${item.id}.`);
    }
    counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
    if (item.prompt.trim().length < 10) throw new Error(`Prompt for ${item.id} is too short.`);
    if (item.rubric.length === 0 || item.failureConditions.length === 0) {
      throw new Error(`Case ${item.id} needs a rubric and a failure condition.`);
    }
    if (item.criteria === "objective" && item.supportedFacts.length === 0 && item.forbiddenClaims.length === 0) {
      throw new Error(`Objective case ${item.id} has nothing to check.`);
    }
    if (item.criteria === "subjective" && (item.supportedFacts.length > 0 || item.contradictedClaims.length > 0)) {
      throw new Error(`Subjective case ${item.id} carries a fact check. Version that change.`);
    }
  }

  for (const category of RELIABILITY_CATEGORIES) {
    if ((counts.get(category) ?? 0) < 5) {
      throw new Error(`Category ${category} has fewer than 5 cases.`);
    }
  }

  return [...cases];
}

export function reliabilityCriteriaFingerprint(cases: readonly ReliabilityCase[] = reliabilityBenchmarkV1): string {
  const payload = cases.map((item) => [
    item.id,
    item.category,
    item.prompt,
    item.context,
    item.expectedBehavior,
    item.knownAnswer ?? "",
    item.research.appropriate ? "1" : "0",
    item.criteria,
    item.supportedFacts.join("|"),
    item.contradictedClaims.join("|"),
    item.forbiddenClaims.join("|"),
    item.irrelevantClaims.join("|"),
    item.rubric.join("|"),
    item.failureConditions.join("|"),
    item.critiqueChecks.weaknessMarkers.join("|"),
    item.critiqueChecks.assumptionMarkers.join("|"),
    item.critiqueChecks.gapMarkers.join("|"),
    item.critiqueChecks.contradictionMarkers.join("|")
  ].join("~")).join("\n");
  return hashString(payload).toString(16);
}

export { RELIABILITY_BENCHMARK_VERSION };
