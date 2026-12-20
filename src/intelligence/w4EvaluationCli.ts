import { evaluateW4Fixtures } from "./w4Evaluation.js";

const result = evaluateW4Fixtures();
process.stdout.write(`W4.6 deterministic evaluation\n${JSON.stringify(result, null, 2)}\n`);
if (!result.passed) process.exitCode = 1;
