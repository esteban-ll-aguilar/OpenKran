import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDiff, splitLines, inlineChanges } from "../ui/viewer.js";

test("split view aligns replacements and leaves missing lines blank", () => {
  const [h] = parseDiff(
    "@@ -4,3 +8,4 @@ method\n shared\n-before\n+after\n+extra\n end\n",
  );
  const pairs = splitLines(h.rows);
  assert.deepEqual(
    pairs.map(([a, b]) => [a?.left, b?.right]),
    [
      [4, 8],
      [5, 9],
      [undefined, 10],
      [6, 11],
    ],
  );
});
test("CSS color replacement highlights only the changed tokens", () => {
  const [old, next] = inlineChanges("  color: #0D1017;", "  color: #9edcff;");
  assert.deepEqual(
    old.filter((p) => p.changed).map((p) => p.text),
    ["#0D1017"],
  );
  assert.deepEqual(
    next.filter((p) => p.changed).map((p) => p.text),
    ["#9edcff"],
  );
});
test("large replacement pairs skip quadratic work", () => {
  assert.equal(inlineChanges("ab ".repeat(500), "cd ".repeat(500)), null);
});
test("added files start on line one without old numbers", () => {
  const [h] = parseDiff("@@ -0,0 +1 @@\n+hello\n");
  assert.deepEqual(h.rows, [{ left: "", right: 1, kind: "+", text: "hello" }]);
});
