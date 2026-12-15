import test from "node:test";
import assert from "node:assert/strict";
import { graph, branchHue, branchColor } from "../ui/graph.js";

const commit = (hash, ...parents) => ({ hash, parents });

test("empty and linear histories have the minimum width and terminate at the root", () => {
  assert.deepEqual(graph([]), { width: 70, rows: [] });
  const { width, rows } = graph([commit("a", "b"), commit("b", "c"), commit("c")]);
  assert.equal(width, 70);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /M14 17V34/);
  assert.doesNotMatch(rows[0], /M14 0/);
  assert.match(rows[1], /M14 0V17.*M14 17V34/);
  assert.match(rows[2], /M14 0V17/);
  assert.doesNotMatch(rows[2], /V34/);
});

test("merge branches keep their colors and converge on one shared ancestor", () => {
  const { rows: [merge, right, left, root] } = graph([
    commit("m", "l", "r"), commit("r", "base"), commit("l", "base"), commit("base"),
  ]);
  assert.match(merge, /M14 17V34.*M14 17C[^"]*41 34/);
  assert.equal(merge.match(/<circle/g).length, 1);
  const strokes = row => [...row.matchAll(/<path stroke="([^"]+)"/g)].map(m => m[1]);
  const [main, branch] = strokes(merge);
  assert.notEqual(main, branch);
  assert.deepEqual(strokes(right), [main, branch, branch]);
  assert.match(right, /M14 0V34.*cx="41"/);
  assert.match(left, /M14 0V17.*M41 0C[^"]*14 17.*M14 17V34/);
  assert.match(root, /M14 0V17.*cx="14"/);
  assert.equal(strokes(root).length, 1);
});

test("wide forks set one standalone SVG size for all rows and reuse freed slots", () => {
  const parents = ["a", "b", "c", "d", "e"];
  const { width, rows } = graph([
    commit("tip", "m"), commit("m", ...parents), commit("b"), commit("other"),
    commit("a"), commit("c"), commit("d"), commit("e"),
  ]);
  assert.ok(width > 90);
  for (const row of rows) {
    assert.ok(row.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="34" viewBox="0 0 ${width} 34"`));
    assert.ok(row.endsWith("</svg>"));
  }
  assert.equal(rows[1].match(/17C/g).length, 4);
  assert.match(rows[3], /cx="41"/);
  assert.match(rows.at(-1), /cx="122"/);
});

test("an existing first parent leaves room for a distinct second edge", () => {
  const { rows } = graph([commit("a", "base"), commit("m", "base", "b")]);
  assert.match(rows[1], /M41 17C[^"]*14 34.*M41 17C[^"]*68 34/);
});

test("hashes never enter markup, including parents outside the visible history", () => {
  const payload = '"><script>alert(1)</script>';
  const input = [commit(payload, "b"), commit("b", payload + "&")];
  assert.deepEqual(graph(input), graph([commit("a", "b"), commit("b", "missing")]));
  assert.match(graph(input).rows[1], /M14 17V34/);
});

test("named branch colors follow their commits rather than the lane slot", () => {
  const main = branchHue("main"), topic = branchHue("feature/graph");
  assert.notEqual(main, topic);
  const { laneColors } = graph([
    { ...commit("merge", "a", "b"), hue: main },
    { ...commit("b", "a"), hue: topic },
    commit("a", "z"), commit("z"),
  ]);
  assert.deepEqual(laneColors, [branchColor(main), branchColor(topic), branchColor(main), branchColor(main)]);
  assert.equal(branchColor('blue"></path>'), "");
});
