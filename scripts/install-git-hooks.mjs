import { chmodSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

if (existsSync(".git/hooks") && existsSync(".githooks/pre-commit")) {
  chmodSync(".githooks/pre-commit", 0o755);
  execFileSync("git", ["config", "--local", "core.hooksPath", ".githooks"], {
    stdio: "inherit",
  });
}
