import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface GitPublishOptions {
  /** Repository root (the checkout the agent runs in). */
  root: string;
  /** Branch GitHub Pages serves. */
  branch: string;
  /** Directory holding snapshot.json. */
  dataDir: string;
  /** Built static site (`apps/web/dist`). Copied when `includeSite` is true. */
  siteDir: string;
  includeSite: boolean;
  message?: string;
}

export interface GitPublishResult {
  ok: boolean;
  /** False when there was nothing new to commit. */
  changed: boolean;
  detail: string;
}

class GitFailure extends Error {}

function git(cwd: string, args: string[]): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    }).trim();
  } catch (error) {
    const err = error as { stderr?: string | Buffer };
    const detail = (Buffer.isBuffer(err.stderr) ? err.stderr.toString("utf8") : (err.stderr ?? "")).trim();
    throw new GitFailure(detail || `git ${args[0]} failed`);
  }
}

function identityArgs(root: string): string[] {
  const read = (key: string): string | null => {
    try {
      return git(root, ["config", "--get", key]) || null;
    } catch {
      return null;
    }
  };
  const name = read("user.name") ?? "AfterHours Agent";
  const email = read("user.email") ?? "agent@afterhours.local";
  return ["-c", `user.name=${name}`, "-c", `user.email=${email}`];
}

function copyDir(from: string, to: string, filter: (name: string) => boolean = () => true): void {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (!filter(entry.name)) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(source, target, filter);
    else fs.copyFileSync(source, target);
  }
}

/**
 * Publishes the dashboard on a dedicated branch: the prebuilt static site once,
 * then just the data files on every later call. Uses a temporary worktree so the
 * working copy the agent runs from is never touched.
 */
export function publishToGit(options: GitPublishOptions): GitPublishResult {
  const { root, branch } = options;
  const worktree = path.join(root, ".publish-worktree");
  let createdWorktree = false;
  try {
    try {
      git(root, ["rev-parse", "--is-inside-work-tree"]);
    } catch {
      return { ok: false, changed: false, detail: "not a git repository" };
    }
    try {
      git(root, ["remote", "get-url", "origin"]);
    } catch {
      return { ok: false, changed: false, detail: "no `origin` remote configured" };
    }
    // The branch does not exist on the remote the first time; that is not an error.
    try {
      git(root, ["fetch", "--quiet", "origin", branch]);
    } catch {
      // Nothing to fetch yet.
    }

    const distIndex = path.join(options.siteDir, "index.html");
    const onRemote = git(root, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`]) !== "";
    const checkoutArgs = onRemote
      ? ["worktree", "add", "--force", "-B", branch, worktree, `origin/${branch}`]
      : ["worktree", "add", "--orphan", "-B", branch, worktree];
    try {
      git(root, checkoutArgs);
      createdWorktree = true;
    } catch {
      // The worktree directory may be left over from an interrupted run.
      if (fs.existsSync(worktree)) fs.rmSync(worktree, { recursive: true, force: true });
      try {
        git(root, ["worktree", "prune"]);
        git(root, checkoutArgs);
        createdWorktree = true;
      } catch (error) {
        return { ok: false, changed: false, detail: error instanceof Error ? error.message : String(error) };
      }
    }

    if (options.includeSite) {
      if (!fs.existsSync(distIndex)) return { ok: false, changed: false, detail: "site is not built (apps/web/dist missing)" };
      for (const entry of fs.readdirSync(worktree)) {
        if (entry !== ".git") fs.rmSync(path.join(worktree, entry), { recursive: true, force: true });
      }
      copyDir(options.siteDir, worktree);
      fs.writeFileSync(path.join(worktree, ".nojekyll"), "");
    } else if (!fs.existsSync(path.join(worktree, "index.html"))) {
      return { ok: false, changed: false, detail: "site not published yet: run `pnpm publish:site` once" };
    }

    copyDir(options.dataDir, path.join(worktree, "data"), (name) => name.endsWith(".json"));

    git(worktree, ["add", "-A"]);
    const id = identityArgs(root);
    const changed = (() => {
      try {
        git(worktree, ["diff", "--cached", "--quiet"]);
        return false;
      } catch {
        return true;
      }
    })();
    if (changed) {
      const subject = options.message ?? `data: ${new Date().toISOString()}`;
      git(worktree, [...id, "commit", "--quiet", "-m", subject]);
      git(worktree, ["push", "--quiet", "origin", branch]);
    }
    return { ok: true, changed, detail: changed ? `pushed to origin/${branch}` : "nothing to publish" };
  } catch (error) {
    return { ok: false, changed: false, detail: error instanceof Error ? error.message : String(error) };
  } finally {
    if (createdWorktree) {
      try {
        git(root, ["worktree", "remove", "--force", worktree]);
      } catch {
        // A leftover worktree is harmless; the next run prunes it.
      }
    }
  }
}
