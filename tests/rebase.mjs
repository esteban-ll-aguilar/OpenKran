import { execFileSync as run } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "openkran rebase "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const exe = join(cwd, process.platform === "win32" ? "editor.exe" : "editor");
  run("rustc", ["--edition", "2021", "tests/bridge.rs", "-o", exe]);
  const dir = join(cwd, "repo");
  run("git", ["init", "-q", "-b", "main", dir]);
  const git = (...args) =>
    run("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }).trimEnd();
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "OpenKran");
  git("config", "commit.gpgsign", "false");
  const app = (...args) =>
    run(exe, [dir, ...args], { encoding: "utf8", stdio: "pipe" });
  function commit(file, content = file) {
    writeFileSync(join(dir, file), content + "\n");
    git("add", file);
    git("commit", "-m", content);
    return git("rev-parse", "HEAD");
  }
  return { git, app, commit, dir };
}
test("interactive rebase validates the checkout then reorders, rewords, squashes and drops", (t) => {
  const { git, app, commit } = fixture(t);
  const base = commit("base"),
    a = commit("first"),
    b = commit("second"),
    c = commit("third"),
    d = commit("fourth");
  const plan = [
    "reword",
    b,
    "New title\n\nDetailed message",
    "pick",
    a,
    "",
    "squash",
    c,
    "",
    "drop",
    d,
    "",
  ];
  assert.ok(app("plan", base, d, "main").startsWith(a));
  assert.throws(() => app("replay", base, c, "main", ...plan));
  assert.equal(git("rev-parse", "HEAD"), d);
  app("replay", base, d, "main", ...plan);
  assert.equal(
    git("log", "--format=%s", "--reverse", base + "..HEAD"),
    "New title\nfirst",
  );
  assert.equal(
    git("log", "-1", "--format=%B", "HEAD~"),
    "New title\n\nDetailed message",
  );
  assert.match(git("log", "-1", "--format=%B"), /third/);
  assert.equal(git("ls-files"), "base\nfirst\nsecond\nthird");
  assert.equal(git("status", "--porcelain"), "");
});
test("interactive conflict supports abort and continue", (t) => {
  const { git, app, commit, dir } = fixture(t);
  commit("example");
  git("switch", "-c", "topic");
  const head = commit("example", "topic");
  git("switch", "main");
  const target = commit("example", "main");
  git("switch", "topic");
  const start = () => app("replay", target, head, "topic", "pick", head, "");
  assert.throws(start);
  assert.equal(app("operation"), "rebase");
  app("abort", "rebase", git("rev-parse", "HEAD"));
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.throws(start);
  app(
    "v:resolve",
    "example",
    readFileSync(join(dir, "example"), "utf8"),
    "both\n",
  );
  app("finish", "rebase", git("rev-parse", "HEAD"));
  assert.equal(git("branch", "--show-current"), "topic");
  assert.equal(git("rev-parse", "HEAD~"), target);
  assert.equal(git("status", "--porcelain"), "");
});
