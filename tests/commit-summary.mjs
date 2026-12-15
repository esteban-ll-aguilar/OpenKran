import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeStaged } from "../ui/commit-summary.js";
import { pullActions } from "../ui/pull.js";
import { workingCounts } from "../ui/change-counts.js";

test("a single staged rename produces a subject and names both paths", () => {
  assert.deepEqual(summarizeStaged("R100\0ui/old.js\0ui/new.js\0"), {
    summary: "Rename old.js → new.js",
    description: "- Rename ui/old.js → ui/new.js",
  });
});
test("groups staged operations, preserves unusual names safely, and sorts deterministically", () => {
  const a = "D\0ui/z.js\0", b = "M\0ui/a\nb.js\0";
  const text = summarizeStaged(a + b);
  assert.deepEqual(text, summarizeStaged(b + a));
  assert.equal(text.summary, "Update 2 files in ui");
  assert.equal(text.description, "- Update ui/a\\u000ab.js\n- Remove ui/z.js");
});
test("does not make up missing changes and keeps large messages bounded", () => {
  assert.equal(summarizeStaged(""), null);
  assert.throws(() => summarizeStaged("R100\0old\0"), /Incomplete staged/);
  assert.throws(() => summarizeStaged("U\0a\0"), /conflicts/);
  assert.equal(Array.from(summarizeStaged("A\0" + "😀".repeat(150) + "\0").summary).length, 72);
  const text = summarizeStaged(Array.from({ length: 50 }, (_, i) => "M\0docs/" + i + "\0").join(""));
  assert.equal(text.summary, "Update 50 files in docs");
  assert.equal(text.description.split("\n").length, 17);
  assert.match(text.description, /34 more staged files$/);
});
test("pull choices distinguish fetch-only, merge, fast-forward, and rebase", () => {
  const calls = [];
  const feed = { hasRemotes: true, pull: mode => calls.push(mode),
    fetchAll: () => calls.push("fetch-all") };
  for (const item of pullActions({ ...feed, canPull: true })) item.run();
  assert.deepEqual(calls, ["fetch-all", "merge", "ff-only", "rebase"]);
  assert.deepEqual(pullActions({ ...feed, canPull: false }).map(item => item.enabled),
    [true, false, false, false]);
});

test("WIP counts additions, modifications and conflicts separately, once per path", () => {
  const entries = [
    ...Array.from({length: 7}, () => ({code: " M"})),
    {code: "MM"}, {code: "AM"}, {code: "??"},
    {code: "D "}, {code: "RM"}, {code: "AA", conflict: true},
  ];
  assert.deepEqual(workingCounts(entries), { M: 8, A: 2, D: 1, R: 1, U: 1 });
});
