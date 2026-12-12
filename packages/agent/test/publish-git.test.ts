import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { publishToGit } from "../src/publish-git.ts";

function run(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();
}

function makeRepo(dir: string): { root: string; origin: string; siteDir: string; dataDir: string } {
  const origin = path.join(dir, "origin.git");
  const root = path.join(dir, "repo");
  run(dir, ["init", "--bare", "--initial-branch=main", origin]);
  fs.mkdirSync(root, { recursive: true });
  run(root, ["init", "--initial-branch=main"]);
  run(root, ["config", "user.name", "Test"]);
  run(root, ["config", "user.email", "test@example.com"]);
  fs.writeFileSync(path.join(root, "README.md"), "test\n");
  run(root, ["add", "-A"]);
  run(root, ["commit", "--quiet", "-m", "init"]);
  run(root, ["remote", "add", "origin", origin]);
  run(root, ["push", "--quiet", "-u", "origin", "main"]);
  const siteDir = path.join(dir, "site");
  const dataDir = path.join(dir, "data");
  fs.mkdirSync(path.join(siteDir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(siteDir, "index.html"), "<html>AfterHours</html>");
  fs.writeFileSync(path.join(siteDir, "assets", "app.js"), "console.log('app')");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "snapshot.json"), JSON.stringify({ generatedAt: "1" }));
  return { root, origin, siteDir, dataDir };
}

test("the site is published once, then only the data moves", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aha-publish-"));
  try {
    const { root, origin, siteDir, dataDir } = makeRepo(dir);
    const filesOn = () => run(origin, ["ls-tree", "-r", "--name-only", "gh-pages"]).split("\n");

    const site = publishToGit({ root, branch: "gh-pages", dataDir, siteDir, includeSite: true, message: "site" });
    assert.equal(site.ok, true, site.detail);
    assert.equal(site.changed, true);
    assert.deepEqual(filesOn().sort(), [".nojekyll", "assets/app.js", "data/snapshot.json", "index.html"]);

    const same = publishToGit({ root, branch: "gh-pages", dataDir, siteDir, includeSite: false, message: "data" });
    assert.equal(same.ok, true, same.detail);
    assert.equal(same.changed, false, "identical data must not create a commit");

    fs.writeFileSync(path.join(dataDir, "snapshot.json"), JSON.stringify({ generatedAt: "2" }));
    const update = publishToGit({ root, branch: "gh-pages", dataDir, siteDir, includeSite: false, message: "data" });
    assert.equal(update.ok, true, update.detail);
    assert.equal(update.changed, true);
    assert.ok(filesOn().includes("index.html"), "a data-only publish keeps the site files");
    const blob = run(origin, ["show", "gh-pages:data/snapshot.json"]);
    assert.equal(blob, JSON.stringify({ generatedAt: "2" }));

    // The agent's own working copy is untouched and no worktree is left behind.
    assert.equal(fs.existsSync(path.join(root, ".publish-worktree")), false);
    assert.equal(run(root, ["status", "--porcelain"]), "");
    assert.equal(run(root, ["branch", "--show-current"]), "main");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("data-only publishing explains itself when the site was never published", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aha-publish-"));
  try {
    const { root, siteDir, dataDir } = makeRepo(dir);
    const result = publishToGit({ root, branch: "gh-pages", dataDir, siteDir, includeSite: false });
    assert.equal(result.ok, false);
    assert.match(result.detail, /site not published/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("publishing reports, instead of throwing, when git is not set up", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aha-publish-"));
  try {
    const empty = path.join(dir, "not-a-repo");
    fs.mkdirSync(empty);
    const siteDir = path.join(dir, "site");
    const dataDir = path.join(dir, "data");
    fs.mkdirSync(siteDir);
    fs.mkdirSync(dataDir);
    assert.match(publishToGit({ root: empty, branch: "gh-pages", dataDir, siteDir, includeSite: true }).detail, /not a git repository/);

    run(dir, ["init", "--initial-branch=main", empty]);
    assert.match(publishToGit({ root: empty, branch: "gh-pages", dataDir, siteDir, includeSite: true }).detail, /no `origin` remote/);

    const origin = path.join(dir, "o.git");
    run(dir, ["init", "--bare", "--initial-branch=main", origin]);
    run(empty, ["remote", "add", "origin", origin]);
    assert.match(publishToGit({ root: empty, branch: "gh-pages", dataDir, siteDir, includeSite: true }).detail, /site is not built/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
