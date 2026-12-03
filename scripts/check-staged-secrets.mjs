import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
let paths;
let revision = "";
if (args.length === 0) {
  paths = execFileSync(
    "git",
    ["diff", "--cached", "--name-only", "--diff-filter=ACMRTUXB", "-z"],
    {
      encoding: "utf8",
    },
  );
} else if (args.length === 3 && args[0] === "--range") {
  revision = args[2];
  paths = execFileSync(
    "git",
    ["diff", "--name-only", "--diff-filter=ACMRTUXB", "-z", args[1], args[2]],
    {
      encoding: "utf8",
    },
  );
} else {
  console.error(
    "Usage: node scripts/check-staged-secrets.mjs [--range <base> <head>]",
  );
  process.exit(2);
}

const staged = paths.split("\0").filter(Boolean);
const sensitivePath = /(^|\/)data\/(providers|settings)\//i;
const sensitiveFile =
  /(^|\/)(?:(?:\.?[^/]*\.env)(?:\..*)?|[^/]*(?:credentials?|secrets?)[^/]*|[^/]*\.(?:pem|p12|pfx|key))$/i;
const pathViolations = staged.filter(
  (file) =>
    file !== ".env.example" &&
    file !== "scripts/check-staged-secrets.mjs" &&
    file !== "scripts/check-staged-secrets.test.mjs" &&
    (sensitivePath.test(file) || sensitiveFile.test(file)),
);
const sensitiveContent = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bghp_[A-Za-z0-9]{36}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{50,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{32,}\b/,
];
const contentViolations = staged.filter((file) => {
  if (pathViolations.includes(file)) return false;
  try {
    const specification = revision ? `${revision}:${file}` : `:${file}`;
    const content = execFileSync("git", ["show", specification], {
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    });
    return sensitiveContent.some((pattern) => pattern.test(content));
  } catch {
    return false;
  }
});
const violations = [...new Set([...pathViolations, ...contentViolations])];

if (violations.length) {
  console.error("Refusing staged local credential or secret-bearing files:");
  for (const file of violations) console.error(`  ${file}`);
  process.exitCode = 1;
} else {
  console.log(
    "No staged provider stores, seat settings, environment files, or named secret files found.",
  );
}
