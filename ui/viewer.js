const sessions = new WeakMap();
export function editing(el) {
  return !!el && sessions.get(el)?.editing;
}
export function release(el) {
  sessions.delete(el);
}
// Token-level alignment for a replacement pair, bounded for minified files.
export function inlineChanges(a, b) {
  const words = (t) =>
    t.match(/#[\da-fA-F]{3,8}\b|[\p{L}\p{N}_]+|\s+|./gu) || [];
  if (a.length + b.length > 5000) return null;
  const x = words(a),
    y = words(b);
  if (x.length * y.length > 12000) return null;
  const table = Array.from(
    { length: x.length + 1 },
    () => new Uint16Array(y.length + 1),
  );
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      table[i][j] =
        x[i] === y[j]
          ? 1 + table[i + 1][j + 1]
          : Math.max(table[i + 1][j], table[i][j + 1]);
  if (!table[0][0]) return null;
  const left = [],
    right = [];
  function push(out, t, changed) {
    if (out.at(-1)?.changed === changed) out.at(-1).text += t;
    else out.push({ text: t, changed });
  }
  let i = 0,
    j = 0;
  while (i < x.length || j < y.length) {
    if (x[i] === y[j]) {
      push(left, x[i++], false);
      push(right, y[j++], false);
    } else if (
      j === y.length ||
      (i < x.length && table[i + 1][j] >= table[i][j + 1])
    )
      push(left, x[i++], true);
    else push(right, y[j++], true);
  }
  return [left, right];
}

export function parseDiff(patch) {
  const hunks = [];
  let old, next, h;
  for (const line of patch.split("\n")) {
    const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (match) {
      old = Number(match[1]);
      next = Number(match[2]);
      h = { header: match[0], rows: [] };
      hunks.push(h);
    } else if (h && line) {
      const kind = line[0];
      if (kind === "\\") {
        h.rows.push({ kind: "note", text: line });
        continue;
      }
      h.rows.push({
        kind,
        text: line.slice(1),
        left: kind === "+" ? "" : old++,
        right: kind === "-" ? "" : next++,
      });
    }
  }
  return hunks;
}
export function splitLines(rows) {
  const out = [];
  let removed = [],
    added = [];
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++)
      out.push([removed[i], added[i]]);
    removed = [];
    added = [];
  }
  for (const r of rows) {
    if (r.kind === "-") removed.push(r);
    else if (r.kind === "+") added.push(r);
    else {
      flush();
      out.push([r, r]);
    }
  }
  flush();
  return out;
}
export async function renderViewer({
  remotePatch,
  el,
  file,
  hash,
  mode,
  git,
  task,
  change,
  ask,
  esc,
  icons,
  close,
  go,
}) {
  const prev = sessions.get(el);
  if (prev?.editing) return;
  const key = JSON.stringify([file, hash, mode]);
  const s =
    prev?.key === key
      ? prev
      : {
          key,
          view: mode === "blob" ? "file" : "diff",
          split: localStorage.split === "1",
          index: -1,
          wrap: localStorage.wrap === "1",
          spaces: false,
        };
  sessions.set(el, s);
  const button = (id, label, icon = "", active = false, title = label) =>
    `<button data-view="${id}" title="${esc(title)}" aria-label="${esc(title)}" class="${active ? "chosen" : ""}">${icons[icon] || ""}${esc(label)}</button>`;
  const bg = (kind) => (kind === "+" ? "added" : kind === "-" ? "removed" : "");
  const code = (t) => {
    const plain = (text) =>
      esc(text).replace(/\t| /g, (m) =>
        s.spaces ? (m === " " ? "·" : "→   ") : m,
      );
    t ??= "";
    if (t.length > 6000) return plain(t);
    const markdown = /\.(md|mdx|markdown)$/i.test(file);
    const token = markdown
      ? /^#{1,6}\s.*$|`[^`]+`|^[-*+] (?=\S)/g
      : /(?:\/\/.*$|^\s*# .*$)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:let|var|const|fn|if|for|else|return|async|await|match|impl|import|from|class|function|pub|use|true|false|null|None|Some)\b/g;
    let pos = 0,
      result = "";
    for (const m of t.matchAll(token)) {
      const style = markdown
        ? "accent"
        : m[0].startsWith("/")
          ? "comment"
          : /^['"]/.test(m[0])
            ? "string"
            : "keyword";
      result +=
        plain(t.slice(pos, m.index)) +
        '<span class="syntax-' +
        style +
        '">' +
        plain(m[0]) +
        "</span>";
      pos = m.index + m[0].length;
    }
    return result + plain(t.slice(pos));
  };
  const line = (r) =>
    r?.parts
      ? r.parts
          .map((p) =>
            p.changed ? "<mark>" + code(p.text) + "</mark>" : code(p.text),
          )
          .join("")
      : code(r?.text);
  const unified = (r) =>
    `<div class="vline ${bg(r.kind)}"><i>${r.left ?? ""}</i><i>${r.right ?? ""}</i><b>${r.kind === "note" ? "" : r.kind}</b><code>${line(r)}</code></div>`;
  const cell = (r, key) =>
    `<div class="vcell ${bg(r?.kind)}"><i>${r?.[key] ?? ""}</i><code>${line(r)}</code></div>`;
  const message = (t) => '<p class="vnotice">' + esc(t) + "</p>";
  const q = (sel) => el.querySelector(sel);
  const toolbar =
    () => `<div class="vtitle">${icons.pencil}<span>${esc(file)}</span><small>UTF-8</small>${button("close", "", "x", false, "Close file (Esc)")}</div>
 <div class="vbar"><div>${button("edit", "Edit This File", "pencil")}${button("external", "Edit in VS Code")}</div>
 ${hash ? "" : button("stagefile", mode === "cached" ? "Staged" : "Unstaged", "", true, mode === "cached" ? "Unstage file" : "Stage file")}
 <div>${button("file", "File View", "", s.view === "file")}${button("diff", "Diff View", "", s.view === "diff")}</div>
 <div>${button("blame", "Blame", "", s.view === "blame")}${button("history", "History", "", s.view === "history")}</div>
 <div>${button("prev", "↑", "", false, "Previous hunk")}${button("next", "↓", "", false, "Next hunk")}</div>
 <div>${button("unified", "", "list", !s.split, "Unified diff")}${button("split", "", "panel-right", s.split, "Side by side")}</div>
 <div>${button("spaces", "¶", "", s.spaces, "Show whitespace")}${button("wrap", "↵", "", s.wrap, "Wrap lines")}</div></div>`;
  function diff(raw) {
    s.raw = raw;
    const hunks = parseDiff(raw);
    if (!hunks.length)
      return message(raw || "No text differences in this version.");
    const historical = hash && /^index .* 100(?:644|755)$/m.test(raw);
    return hunks
      .map(({ header, rows }, n) => {
        const pairs = splitLines(rows);
        for (const [a, b] of pairs) {
          if (a?.kind !== "-" || b?.kind !== "+") continue;
          const parts = inlineChanges(a.text, b.text);
          if (parts) [a.parts, b.parts] = parts;
        }
        const act = (name, label) => button(name + "-" + n, label + " Hunk");
        const actions =
          mode === "remote"
            ? ""
            : hash
              ? historical
                ? act("revert", "Revert")
                : ""
              : mode === "cached"
                ? act("unstage", "Unstage")
                : act("stage", "Stage") +
                  (mode === "diff" ? act("revert", "Revert") : "");
        return `<div class="vhunk"><div class="vheading"><code>${esc(header)}</code>${actions}</div>${
          s.split
            ? splitLines(rows)
                .map(
                  ([a, b]) =>
                    '<div class="vpair">' +
                    cell(a, "left") +
                    cell(b, "right") +
                    "</div>",
                )
                .join("")
            : rows.map(unified).join("")
        }</div>`;
      })
      .join("");
  }
  function blame(raw) {
    let id, author, n;
    return raw
      .split("\n")
      .map((line) => {
        const m = line.match(/^([a-f0-9]{40,64}) \d+ (\d+)/);
        if (m) {
          id = m[1];
          n = m[2];
        }
        if (line.startsWith("author ")) author = line.slice(7);
        if (!line.startsWith("\t")) return "";
        return (
          '<div class="vblame">' +
          (/^0+$/.test(id)
            ? "Working tree"
            : button("go-" + id, id.slice(0, 7) + " · " + author)) +
          "<i>" +
          n +
          "</i><code>" +
          code(line.slice(1)) +
          "</code></div>"
        );
      })
      .join("");
  }
  async function draw(keep = false) {
    const scroll = keep ? q(".vbody")?.scrollTop || 0 : 0;
    let content;
    try {
      if (s.view === "diff")
        content = diff(
          mode === "remote"
            ? remotePatch
            : await git("v:diff", file, mode, hash),
        );
      if (s.view === "history")
        content =
          (await git("v:history", file, hash))
            .split("\n")
            .filter(Boolean)
            .map((line) => {
              const [id, author, date, msg] = line.split("\0");
              return button(
                "go-" + id,
                id.slice(0, 8) + "   " + date + "   " + author + "   " + msg,
                "git-commit-horizontal",
              );
            })
            .join("") || message("No committed history.");
      if (s.view === "blame")
        content = blame(await git("v:blame", file, mode, hash));
      if (s.view === "file")
        content = (await git("v:file", file, mode, hash))
          .split("\n")
          .map(
            (t, i) =>
              '<div class="vcell"><i>' +
              (i + 1) +
              "</i><code>" +
              code(t) +
              "</code></div>",
          )
          .join("");
    } catch (e) {
      content = message(String(e));
    }
    if (sessions.get(el) !== s) return;
    el.innerHTML =
      toolbar() +
      '<div class="vbody ' +
      (s.wrap ? "wrap " : "") +
      s.view +
      '">' +
      content +
      "</div>";
    if (mode === "remote") {
      for (const id of [
        "edit",
        "external",
        "stagefile",
        "blame",
        "history",
        "file",
      ])
        q('[data-view="' + id + '"]')?.remove();
    }
    q(".vbody").scrollTop = scroll;
    for (const b of el.querySelectorAll("[data-view=prev],[data-view=next]"))
      b.disabled = !q(".vhunk");
  }
  async function edit() {
    const before = await git("v:file", file, "diff", "");
    s.editing = true;
    for (const node of document.querySelectorAll("#side,#detail"))
      node.inert = true;
    el.innerHTML =
      '<div class="vtitle">' +
      icons.pencil +
      "<span>" +
      esc(file) +
      " · Working tree</span>" +
      button("cancel", "Cancel") +
      button("save", "Save", "check", true) +
      '</div><textarea spellcheck="false" class="veditor"></textarea>';
    const field = q("textarea");
    field.value = before;
    field.focus();
    s.before = before;
    s.initial = field.value;
  }

  async function handle(action) {
    if (mode === "conflict") {
      if (action === "save") {
        if (
          !(await ask(
            "Resolve conflict",
            file + " · Save this result and stage the file?",
            "Save and stage",
          ))
        )
          return;
        let value = q("textarea").value;
        if (s.before.includes("\r\n")) value = value.replaceAll("\n", "\r\n");
        await git("v:resolve", file, s.before, value);
      } else if (
        q("textarea").value !== s.initial &&
        !(await ask("Discard editor changes?", file, "Discard"))
      )
        return;
      close();
      await change("watch");
      return;
    }
    if (action === "close") return close();
    if (action === "edit") return edit();
    if (action === "external") return git("v:external", file);
    if (action === "stagefile" && !hash)
      return change(mode === "cached" ? "unstage" : "stage", file);
    if (action === "save" || action === "cancel") {
      const field = q("textarea");
      if (field.value !== s.initial) {
        if (
          action === "cancel" &&
          !(await ask("Discard editor changes?", file, "Discard"))
        )
          return;
        if (action === "save") {
          const after = s.before.includes("\r\n")
            ? field.value.replaceAll("\n", "\r\n")
            : field.value;
          await git("v:save", file, s.before, after);
        }
      }
      s.editing = false;
      for (const node of document.querySelectorAll("#side,#detail"))
        node.inert = false;
      if (action === "save") {
        close();
        await change("watch");
        return;
      }
      return draw();
    }
    if (action === "prev" || action === "next") {
      const hs = [...el.querySelectorAll(".vhunk")];
      if (!hs.length) return;
      s.index =
        s.index < 0
          ? action === "next"
            ? 0
            : hs.length - 1
          : (s.index + (action === "next" ? 1 : -1) + hs.length) % hs.length;
      hs[s.index].scrollIntoView({ block: "start" });
      return;
    }
    if (["file", "diff", "history", "blame"].includes(action)) {
      s.view = action;
      s.index = -1;
      return draw();
    }
    if (action === "spaces" || action === "wrap") {
      s[action] = !s[action];
      localStorage.wrap = s.wrap ? "1" : "0";
      return draw(true);
    }
    if (["unified", "split"].includes(action)) {
      s.split = action === "split";
      localStorage.split = s.split ? "1" : "0";
      s.view = "diff";
      return draw(true);
    }
    const [op, n] = action.split("-");
    if (op === "go") return go(n);
    if (
      op === "revert" &&
      !(await ask(
        "Revert Hunk",
        "Reverse this block in the working file " +
          file +
          "? This changes local contents.",
        "Revert",
      ))
    )
      return;
    await change("v:" + op, file, mode, ...(hash ? [hash] : []), n, s.raw);
  }
  el.onclick = (e) => {
    e.stopPropagation();
    const action = e.target.closest("[data-view]")?.dataset.view;
    if (action) task(() => handle(action));
  };
  el.onkeydown = (e) => {
    if (!s.editing) return;
    e.stopPropagation();
    if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "s")) {
      e.preventDefault();
      task(() => handle(e.key === "Escape" ? "cancel" : "save"));
    }
  };
  if (mode === "conflict") {
    await edit();
    q("[data-view=save]").textContent = "Save and stage";
    const field = q("textarea");
    const choices = document.createElement("div");
    choices.className = "choices";
    field.before(choices);
    const re =
      /^<{7}(?: [^\n]*)?\n([\s\S]*?)(?:^\|{7}[^\n]*\n[\s\S]*?)?^={7}\n([\s\S]*?)^>{7}[^\n]*(?:\n|$)/gm;
    for (const [marker, ours, theirs] of s.initial.matchAll(re)) {
      const part = document.createElement("div");
      part.innerHTML =
        "<section><b>Current</b>" +
        button("ours", "Accept current") +
        "<b>Incoming</b>" +
        button("theirs", "Accept incoming") +
        button("both", "Accept both") +
        '</section><div class="vpair"><pre>' +
        esc(ours) +
        "</pre><pre>" +
        esc(theirs) +
        "</pre></div>";
      part.onclick = (e) => {
        e.stopPropagation();
        const op = e.target.closest("button")?.dataset.view;
        if (!op) return;
        const text =
          op === "both" ? ours + theirs : op === "ours" ? ours : theirs;
        const start = field.value.indexOf(marker);
        if (start >= 0)
          field.setRangeText(text, start, start + marker.length, "end");
        part.remove();
      };
      choices.append(part);
    }
  } else await draw(true);
}
