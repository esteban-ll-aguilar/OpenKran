const verbs = { A: "Add", M: "Update", D: "Remove", R: "Rename", C: "Copy", T: "Change type of" };
const displayPath = path => path.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, c =>
  "\\u" + c.codePointAt(0).toString(16).padStart(4, "0"));
const basename = file => file.slice(file.lastIndexOf("/") + 1);
const limit = (value, size) => {
  const chars = Array.from(value);
  return chars.length <= size ? value : chars.slice(0, size - 1).join("") + "…";
};
function area(path) {
  if (/^(\.github\/workflows\/|\.gitlab-ci\.yml$)/.test(path)) return "CI";
  if (/^(docs\/|readme(?:\.|$)|changelog(?:\.|$))/i.test(path)) return "docs";
  if (/(^|\/)(tests?|__tests__)(\/|$)|\.(?:test|spec)\.[^./]+$/i.test(path)) return "tests";
  return path.includes("/") ? path.split("/")[0] : "";
}
export function summarizeStaged(raw) {
  if (!raw) return null;
  if (!raw.endsWith("\0")) throw new Error("Incomplete Git status output.");
  const tokens = raw.slice(0, -1).split("\0");
  const rows = [];
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++];
    if (status === "U") throw new Error("Resolve staged conflicts before generating a summary.");
    if (!/^(?:[AMDT]|[MRC]\d{1,3})$/.test(status)) throw new Error("Unexpected staged Git status.");
    const kind = status[0];
    const from = tokens[i++];
    const path = kind === "R" || kind === "C" ? tokens[i++] : from;
    if (!from || !path) throw new Error("Incomplete staged file path.");
    rows.push({ kind, from, path });
  }
  rows.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const kinds = new Set(rows.map(row => row.kind));
  const [first] = rows;
  const verb = kinds.size === 1 ? verbs[first.kind] : "Update";
  const areas = new Set(rows.flatMap(row => [area(row.path), area(row.from)]));
  const scope = areas.size === 1 ? area(first.path) : "";
  const one = first.kind === "R" || first.kind === "C"
    ? displayPath(basename(first.from) + " → " + basename(first.path))
    : displayPath(basename(first.path));
  const summary = limit(rows.length === 1 ? verb + " " + one
    : (first.kind === "T" && kinds.size === 1 ? "Change types of" : verb) +
      " " + rows.length + " files" + (scope ? " in " + displayPath(scope) : ""), 72);
  const shown = rows.slice(0, 16);
  const description = shown.map(row => "- " + verbs[row.kind] + " " +
    limit(displayPath(row.from === row.path ? row.path : row.from + " → " + row.path), 220));
  if (shown.length < rows.length) description.push("- " + (rows.length - shown.length) + " more staged files");
  return { summary, description: description.join("\n") };
}
