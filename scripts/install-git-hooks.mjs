import { chmodSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

try {
  execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
    stdio: "ignore",
  });
  if (existsSync(".githooks/pre-commit")) {
    chmodSync(".githooks/pre-commit", 0o755);
    execFileSync("git", ["config", "--local", "core.hooksPath", ".githooks"], {
      stdio: "inherit",
    });
  }
} catch {
  // Installation is a no-op outside a Git worktree.
}
