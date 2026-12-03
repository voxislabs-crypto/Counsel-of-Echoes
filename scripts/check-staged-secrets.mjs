import { execFileSync } from "node:child_process";

const staged = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], {
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);
const sensitivePath = /(^|\/)data\/(providers|settings)\//i;
const sensitiveFile =
  /(^|\/)(?:(?:\.?[^/]*\.env)(?:\..*)?|[^/]*(?:credentials?|secrets?)[^/]*|[^/]*\.(?:pem|p12|pfx|key))$/i;
const violations = staged.filter(
  (file) =>
    file !== ".env.example" &&
    file !== "scripts/check-staged-secrets.mjs" &&
    file !== "scripts/check-staged-secrets.test.mjs" &&
    (sensitivePath.test(file) || sensitiveFile.test(file)),
);

if (violations.length) {
  console.error("Refusing staged local credential or secret-bearing files:");
  for (const file of violations) console.error(`  ${file}`);
  process.exitCode = 1;
} else {
  console.log(
    "No staged provider stores, seat settings, environment files, or named secret files found.",
  );
}
