import { summarizeStaged } from "./commit-summary.js";
const panels = new WeakMap();
const status = {
  M: ["modified", "pencil"],
  A: ["added", "plus"],
  D: ["deleted", "circle-minus"],
  R: ["renamed", "arrow-up-from-line"],
  C: ["copied", "copy"],
  T: ["type changed", "refresh-cw"],
  U: ["unchanged", "file-code-2"],
};

function changes(raw) {
  const fields = raw.split("\0");
  const files = new Map();
  for (let i = 0; fields[i];) {
    const code = fields[i++][0];
    const from = code === "R" || code === "C" ? fields[i++] : "";
    files.set(fields[i++], { code, from });
  }
  return files;
}

function fileList(files, state, esc, icons, mark) {
  const root = { dirs: new Map(), rows: [] };
  files.forEach(({ file }, index) => {
    const parts = file.split("/");
    const name = parts.pop();
    let node = root;
    if (state.tree) {
      for (const part of parts) {
        if (!node.dirs.has(part))
          node.dirs.set(part, { dirs: new Map(), rows: [] });
        node = node.dirs.get(part);
      }
    }
    node.rows.push({ index, name, key: state.tree ? name : file });
  });

  const compare = (a, b) => (state.reverse ? -1 : 1) * a.localeCompare(b);
  function rows(node, prefix) {
    let html = "";
    for (const name of [...node.dirs.keys()].sort(compare)) {
      const dir = prefix + name + "/";
      html += `<details data-dir="${esc(dir)}" ${state.closed.has(dir) ? "" : "open"}>
        <summary>${icons.folder} ${esc(name)}</summary>
        ${rows(node.dirs.get(name), dir)}</details>`;
    }
    for (const { index, name } of node.rows.sort((a, b) =>
      compare(a.key, b.key),
    )) {
      const { file, code, from } = files[index];
      const label = status[code][0] + " · " + (from ? from + " → " : "") + file;
      const path = state.tree ? "" : file.slice(0, -name.length);
      html += `<button data-id="file${index}" title="${esc(label)}" aria-label="${esc(label)}"
        aria-current="${file === state.selected}">${mark(code)}
        <span class="ins-path">${esc(path)}</span><span>${esc(name)}</span></button>`;
    }
    return html;
  }
  return rows(root, "");
}

export async function renderInspector({
  el,
  hash,
  data,
  git,
  task,
  esc,
  btn,
  icons,
  go,
  openFile,
  menu,
  modal,
}) {
  const commit = data.commits.find((c) => c.hash === hash);
  const previous = panels.get(el);
  const state =
    previous?.hash === hash
      ? previous
      : {
          hash,
          tree: previous?.tree ?? false,
          all: previous?.all ?? false,
          reverse: previous?.reverse ?? false,
          closed: new Set(),
          scroll: {},
          top: 0,
        };
  panels.set(el, state);
  const [body, raw, tree] = await Promise.all([
    git("show", hash),
    git("i:changes", hash),
    state.all ? git("i:tree", hash) : null,
  ]);
  if (panels.get(el) !== state) return;
  const [email, description] = body.split("\0");
  const changed = changes(raw);
  const counts = {};
  for (const { code } of changed.values())
    counts[code] = (counts[code] || 0) + 1;
  const mark = (code) =>
    `<i aria-hidden="true" data-code="${code}">${icons[status[code][1]]}</i>`;
  const initials = commit.author
    .trim()
    .split(/\s+/)
    .filter((_, i, words) => !i || i === words.length - 1)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  const date = new Date(commit.time * 1000);
  const parents = commit.parents
    .map((id, i) => btn("parent" + i, id.slice(0, 7), "", "Go to parent " + id))
    .join("");
  el.innerHTML = `<div class="inspector">
    <div class="ins-header">commit:
      <button data-id="copy-sha" title="Copy SHA · ${esc(hash)}" aria-label="Copy SHA">
        <code>${esc(hash.slice(0, 7))}</code>${icons.copy}</button>
      <span role="status"></span>
      ${btn("summarize-commit", "Summarize changes", "list", "Summarize locally without AI")}
      <button data-id="commit-menu" aria-label="Commit actions" aria-haspopup="menu" title="Commit actions">•••</button>
    </div>
    <div class="ins-message" tabindex="0">${esc(commit.msg)}${description?.trim() ? "\n\n" + esc(description.trimEnd()) : ""}</div>
    <div class="ins-author">
      <div class="ins-avatar" aria-hidden="true">${esc(initials || "?")}</div>
      <span title="${esc(commit.author + " <" + email + ">")}">${esc(commit.author)}</span>
      <div class="ins-parents">${parents ? (commit.parents.length > 1 ? "parents: " : "parent: ") + parents : "root"}</div>
      <span>authored <time title="${esc(date.toLocaleString())}">${date.toLocaleDateString("en-GB")} @ ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time></span>
    </div>
    <div class="ins-counts">${
      Object.keys(status)
        .filter((k) => counts[k])
        .map((k) => `<span>${mark(k)}${counts[k]} ${status[k][0]}</span>`)
        .join("") || "0 files changed"
    }</div>
    <div class="ins-tools">
      ${btn("sort", "", "arrow-down-a-z", "Sort by path")}
      ${btn("path", "Path", "list")}${btn("tree", "Tree", "list-tree")}
      <label><input type="checkbox" ${state.all ? "checked" : ""}> View all files</label>
    </div>
    <div class="ins-files"></div>
  </div>`;
  const root = el.firstElementChild;
  const list = root.querySelector(".ins-files");
  const message = root.querySelector(".ins-message");
  const all = root.querySelector("input");
  const sort = root.querySelector("[data-id=sort]");
  message.scrollTop = state.top;
  message.onscroll = () => {
    if (root.isConnected) state.top = message.scrollTop;
  };
  let snapshot = tree;
  let files;
  function draw() {
    const paths = state.all
      ? snapshot.split("\0").filter(Boolean)
      : [...changed.keys()];
    files = paths.map((file) => ({ file, code: "U", ...changed.get(file) }));
    sort.title = state.reverse ? "Sort ascending" : "Sort descending";
    sort.setAttribute("aria-label", sort.title);
    sort.setAttribute("aria-pressed", state.reverse);
    root
      .querySelector("[data-id=path]")
      .setAttribute("aria-pressed", !state.tree);
    root
      .querySelector("[data-id=tree]")
      .setAttribute("aria-pressed", state.tree);
    list.innerHTML =
      fileList(files, state, esc, icons, mark) || "<p>No files</p>";
    const key = [state.tree, state.all].join("-");
    list.scrollTop = state.scroll[key] || 0;
    list.onscroll = () => {
      if (root.isConnected) state.scroll[key] = list.scrollTop;
    };
  }
  draw();
  list.addEventListener(
    "toggle",
    ({ target }) => {
      if (!list.contains(target)) return;
      const dir = target.dataset.dir;
      if (target.open) state.closed.delete(dir);
      else state.closed.add(dir);
    },
    true,
  );
  all.onchange = () => {
    const value = all.checked;
    all.checked = state.all;
    task(async () => {
      if (value) snapshot ??= await git("i:tree", hash);
      state.all = all.checked = value;
      draw();
    });
  };
  root.onclick = (event) => {
    event.stopPropagation();
    const button = event.target.closest("button");
    if (!button) return;
    const id = button.dataset.id;
    if (id === "commit-menu") return menu(event);
    if (id === "summarize-commit")
      return task(() => {
        const digest = summarizeStaged(raw);
        return modal("Commit changes", digest ? "<p>" + esc(digest.summary) + "</p><pre class='commit-digest'>" +
          esc(digest.description) + "</pre>" : "<p>No files changed.</p>");
      });
    if (id === "copy-sha")
      return task(async () => {
        await navigator.clipboard.writeText(hash);
        const feedback = root.querySelector("[role=status]");
        feedback.textContent = "Copied";
        setTimeout(() => {
          feedback.textContent = "";
        }, 1500);
      });
    if (id.startsWith("parent"))
      return task(() => go(commit.parents[Number(id.slice(6))]));
    if (id.startsWith("file"))
      return task(async () => {
        const { file, code } = files[Number(id.slice(4))];
        state.selected = file;
        list
          .querySelector('[aria-current="true"]')
          ?.setAttribute("aria-current", "false");
        button.setAttribute("aria-current", "true");
        await openFile(file, code === "U" ? "blob" : "patch");
      });
    if (id === "sort") state.reverse = !state.reverse;
    else state.tree = id === "tree";
    draw();
  };
}
