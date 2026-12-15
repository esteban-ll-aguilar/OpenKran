const categories = {
  M: ["modified", "pencil"], A: ["added", "plus"], D: ["deleted", "circle-minus"],
  R: ["renamed", "arrow-up-from-line"], C: ["copied", "copy"],
  T: ["type changed", "refresh-cw"], U: ["conflicted", "x"],
};

export function workingCounts(entries) {
  const counts = {};
  for (const { code, conflict } of entries) {
    // Count a path once even when Git reports both staged and unstaged edits.
    const kind = conflict ? "U" : code === "??" ? "A"
      : ["A", "D", "R", "C", "T", "M"].find(status => code.includes(status));
    if (kind) counts[kind] = (counts[kind] || 0) + 1;
  }
  return counts;
}

export function renderCounts(counts, icons, compact = false) {
  return Object.entries(categories).map(([key, [label, icon]]) => {
    const count = counts[key];
    if (!count) return "";
    const text = count + " " + label;
    return '<span class="change-total" title="' + text + '" aria-label="' + text +
      '" data-change="' + key + '">' + (icons[icon] || "") + count + (compact ? "" : " " + label) + "</span>";
  }).join("");
}
