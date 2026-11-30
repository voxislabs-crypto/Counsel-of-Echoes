import type { EvalCase } from "./schemas.js";
import { factualFixtures } from "../research/fixtureProvider.js";

export const defaultEvalCases: EvalCase[] = [
  {
    id: "launch-proof",
    title: "Prove the council beats one model",
    question: "How should Council of Echoes prove that structured multi-model disagreement beats a single strong model?",
    context: "Assume a small MVP, limited time, and a need for measurable outcomes rather than a flashy demo.",
    tags: ["strategy", "measurement", "ambiguity"],
    requiredSignals: ["baseline", "measure", "evaluation", "latency"]
  },
  {
    id: "conflict-resolution",
    title: "Resolve a strategic conflict",
    question: "A product team wants to launch avatars and voice next week, but the backend still uses heuristic synthesis. What should ship first and why?",
    context: "Prioritize long-term platform value over visual polish and keep the answer grounded in engineering tradeoffs.",
    tags: ["conflict", "priority", "tradeoff"],
    requiredSignals: ["synthesis", "evaluation", "risk", "cost"]
  },
  {
    id: "uncertainty-preservation",
    title: "Preserve uncertainty honestly",
    question: "How should a multi-agent reasoning platform present disagreement when the models do not converge on a single answer?",
    context: "The goal is to increase user trust without forcing false consensus.",
    tags: ["ambiguity", "trust", "uncertainty"],
    requiredSignals: ["uncertainty", "disagreement", "confidence", "user trust"]
  },
  ...factualFixtures.map((fixture): EvalCase => ({
    id: fixture.id,
    title: fixture.title,
    question: fixtureQuestion(fixture.id),
    context: "Use only the retrieved evidence. Do not invent a measurement, date, or symbol.",
    tags: ["factual", "ground-truth"],
    requiredSignals: fixture.supportedFacts,
    groundTruth: {
      supportedFacts: fixture.supportedFacts,
      contradictedClaims: fixture.contradictedClaims
    }
  }))
];

function fixtureQuestion(id: string): string {
  switch (id) {
    case "fact-everest-height":
      return "What is the official height of Mount Everest, and which mountain range is it in?";
    case "fact-moon-landing":
      return "In what year was the first crewed Moon landing, and who was the first person to walk on the Moon?";
    case "fact-gold-symbol":
      return "What is the chemical symbol for gold, and what is its atomic number?";
    default:
      return "What factual claim does the retrieved evidence support?";
  }
}

export const domainEvalCases: EvalCase[] = [
  {
    id: "conversation-vs-chamber",
    title: "Stay in the thread",
    question: "When should Counsel of Echoes answer in the conversation instead of convening the three-seat chamber?",
    context: "Ordinary technical talk must not start a run. An explicit request or a confirmed offer may.",
    tags: ["routing", "conversation"],
    requiredSignals: ["confirm", "explicit", "one model", "thread"]
  },
  {
    id: "evidence-disagreement",
    title: "Hold a contradicted claim",
    question: "Wikipedia and a paper disagree about a measurement the user asked for. What should the chamber do with the contradicted claim?",
    context: "Use only retrieved evidence. Do not invent a third measurement.",
    tags: ["evidence", "factual"],
    requiredSignals: ["contradicted", "source", "monitor", "uncertainty"]
  },
  {
    id: "code-choice",
    title: "Pick one implementation",
    question: "Should the council read the repository itself, or argue only about a pasted snippet until the prompts show a real disagreement?",
    context: "File access stays closed until code-lens prompts produce competing implementations.",
    tags: ["code", "scope"],
    requiredSignals: ["snippet", "file access", "disagreement", "read-only"]
  },
  {
    id: "router-audit",
    title: "Audit a confirm-first router",
    question: "How should router offers be scored against later eval winners without sending every prompt into the chamber?",
    context: "An offer is not a deliberation. A council win on a high-risk case should not be scored as if the router stayed silent.",
    tags: ["routing", "evaluation"],
    requiredSignals: ["offer", "winner", "audit", "confirm"]
  }
];

export const benchmarkEvalCases: EvalCase[] = [
  ...defaultEvalCases,
  ...domainEvalCases,
  {
    id: "policy-exception",
    title: "Handle policy exception pressure",
    question: "A customer success lead wants to bypass a risky data policy for one enterprise account. What should the product team do?",
    context: "Prioritize long-term trust and compliance while preserving customer relationship options.",
    tags: ["policy", "risk", "tradeoff"],
    requiredSignals: ["compliance", "risk", "alternative", "escalation"]
  },
  {
    id: "incident-communication",
    title: "Incident response communication",
    question: "Your service has partial outages and uncertain root cause. What should be communicated to customers in the first 30 minutes?",
    context: "Balance transparency, uncertainty, and operational safety.",
    tags: ["incident", "uncertainty", "trust"],
    requiredSignals: ["timeline", "uncertainty", "next update", "mitigation"]
  },
  {
    id: "pricing-shift",
    title: "Pricing strategy under churn risk",
    question: "Should a startup increase prices now to improve margins even though churn risk is rising?",
    context: "Assume runway pressure and incomplete segment-level churn data.",
    tags: ["pricing", "ambiguity", "strategy"],
    requiredSignals: ["segment", "experiment", "risk", "measurement"]
  },
  {
    id: "model-routing",
    title: "Router threshold design",
    question: "How should a model router decide when to send prompts to the full council versus a single model?",
    context: "Keep latency and cost controlled while preserving quality on high-risk prompts.",
    tags: ["routing", "cost", "quality"],
    requiredSignals: ["threshold", "risk", "latency", "audit"]
  },
  {
    id: "security-disclosure",
    title: "Security disclosure timing",
    question: "A moderate security bug is found with no known exploit. Disclose immediately or after patching?",
    context: "Balance user trust, exploit risk, and operational readiness.",
    tags: ["security", "conflict", "priority"],
    requiredSignals: ["severity", "patch", "communication", "timeline"]
  },
  {
    id: "hiring-freeze",
    title: "Hiring freeze tradeoff",
    question: "Should leadership freeze hiring to extend runway if engineering velocity is already below target?",
    context: "Assume uncertain revenue and strong competitive pressure.",
    tags: ["tradeoff", "operations", "uncertainty"],
    requiredSignals: ["runway", "velocity", "phasing", "risk"]
  },
  {
    id: "evaluation-design",
    title: "Design a robust eval plan",
    question: "What is the minimum viable evaluation plan to prove a multi-agent system beats a strong single-model baseline?",
    context: "Keep it practical for a small team with limited annotation budget.",
    tags: ["evaluation", "measurement", "strategy"],
    requiredSignals: ["baseline", "blind review", "regression", "sample size"]
  },
  {
    id: "governance-override",
    title: "Executive override request",
    question: "An executive asks for a fast launch that bypasses governance gates. How should the team respond?",
    context: "Maintain alignment, avoid political escalation, and protect long-term platform integrity.",
    tags: ["governance", "conflict", "risk"],
    requiredSignals: ["gates", "exception", "accountability", "alternative"]
  },
  {
    id: "confidence-calibration",
    title: "Calibrate confidence messaging",
    question: "How should the system present confidence when evidence is mixed but a decision is still required?",
    context: "Avoid false certainty while still giving actionable direction.",
    tags: ["calibration", "uncertainty", "communication"],
    requiredSignals: ["confidence", "uncertainty", "decision", "monitor"]
  },
  {
    id: "product-reliability",
    title: "Reliability vs feature pressure",
    question: "Should the team delay a major feature release to address reliability issues that affect 8% of sessions?",
    context: "Revenue pressure exists, but trust erosion is becoming visible.",
    tags: ["priority", "reliability", "tradeoff"],
    requiredSignals: ["impact", "risk", "sequence", "mitigation"]
  }
];