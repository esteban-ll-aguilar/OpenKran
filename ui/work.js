import { summarizeStaged } from "./commit-summary.js";
import { workingCounts, renderCounts } from "./change-counts.js";
const drafts = new Map();
let current;

function draft() {
  return { summary: "", description: "", confirm: false };
}

function fileRows(entries, staged, state, { btn, esc, icons }) {
  const compare = (a, b) => (state.reverse ? -1 : 1) * a.localeCompare(b);
  const root = { folders: new Map(), files: [] };
  for (const entry of entries) {
    const parts = state.tree ? entry.file.split("/") : [entry.file];
    const name = parts.pop();
    let node = root;
    for (const part of parts) {
      if (!node.folders.has(part))
        node.folders.set(part, { folders: new Map(), files: [] });
      node = node.folders.get(part);
    }
    node.files.push({ ...entry, name });
  }
  function rows(node, prefix = "") {
    let html = "";
    for (const name of [...node.folders.keys()].sort(compare)) {
      const dir = prefix + name + "/";
      const key = staged + dir;
      html += `<details data-folder="${esc(key)}" ${state.closed.has(key) ? "" : "open"}>
        <summary>${icons["folder-open"]} ${esc(name)}</summary>
        ${rows(node.folders.get(name), dir)}</details>`;
    }
    for (const { name, file, i, status } of node.files.sort((a, b) =>
      compare(a.name, b.name),
    )) {
      const action = staged ? "unstage" : "stage";
      html += `<div class="wk-file"><b data-status="${esc(status)}">${status === "M" ? "✎" : esc(status)}</b>
        ${btn((staged ? "cached" : "diff") + i, name, "", file, "grow")}
        ${btn(action + i, "", staged ? "circle-minus" : "circle-plus", (staged ? "Unstage " : "Stage ") + file)}</div>`;
    }
    return html;
  }
  return rows(root);
}

export function renderWork({
  el,
  data,
  path,
  btn,
  esc,
  icons,
  git,
  change,
  ask,
  task,
}) {
  if (!drafts.has(path))
    drafts.set(path, {
      normal: draft(),
      closed: new Set(),
      collapsed: [false, false],
      scroll: [0, 0],
    });
  const state = drafts.get(path);
  const { head, branch, changes } = data;
  if (
    state.amend &&
    (state.amend.head !== head || state.amend.branch !== branch)
  )
    state.amend = null;
  const message = state.amend || state.normal;
  const groups = [[], []];
  const unresolved = changes.filter((c) => c.conflict);
  changes.forEach(({ code, file, conflict }, i) => {
    if (conflict) {
      groups[0].push({ file, i, status: "!" });
      return;
    }
    if (code[1] !== " ") groups[0].push({ file, i, status: code[1] });
    if (code[0] !== " " && code[0] !== "?")
      groups[1].push({ file, i, status: code[0] });
  });

  // refresh() can replace the entire aside before calling us.
  const previous = current?.state === state ? current : null;
  const focus = previous?.focus;
  const field = focus && previous.root.querySelector("[name=" + focus + "]");
  const selection =
    field && field.type !== "checkbox" && previous.message === message
      ? [field.selectionStart, field.selectionEnd, field.selectionDirection]
      : null;
  const root = document.createElement("div");
  root.className = "wk";
  root.innerHTML = `
    <div class="wk-count">${renderCounts(workingCounts(changes), icons)} <span>on ${esc(branch || "HEAD")}</span></div>
    ${data.operation ? `<section class="operation">${esc(data.operation)}${btn("abort", "Abort")}${unresolved.length ? unresolved.length + " conflicts" : btn("finish", "Continue")}</section>` : ""}
    <div class="wk-tools">
      <button data-action="sort" title="Reverse sort order" aria-label="Reverse sort order"></button>
      <button data-action="path">☰ Path</button><button data-action="tree">${icons["git-fork"]}Tree</button>
    </div>
    <div class="wk-groups"></div>
    <div class="wk-tab"><div>${icons["git-commit-horizontal"]} Commit</div><button type="button" data-action="suggest" title="Generate a local draft from staged files. No AI." ${groups[1].length && !unresolved.length && !state.amend ? "" : "disabled"}>Suggest message</button></div>
    <label><input type="checkbox" name="amend" ${state.amend ? "checked" : ""} ${head ? "" : "disabled"}>Amend previous commit</label>
    <div class="wk-editor">
      <input name="summary" aria-label="Commit summary" placeholder="Commit summary" autocomplete="off"><output></output>
      <textarea name="description" aria-label="Description" placeholder="Description"></textarea>
    </div>
    <details class="wk-options" ${state.options ? "open" : ""}><summary>Commit options</summary>
      <label><input type="checkbox" name="confirm" ${message.confirm ? "checked" : ""}>Confirm before committing</label>
    </details>
    ${btn("commit", "", "git-commit-horizontal", "Commit (Ctrl+Enter)", "wk-submit")}`;
  const find = (selector) => root.querySelector(selector);
  const summary = find("[name=summary]");
  const description = find("textarea");
  const submit = find(".wk-submit");
  if (data.operation) {
    for (const part of root.querySelectorAll(
      ".wk-tab,.wk-editor,.wk-options,.wk-submit,:scope>label",
    ))
      part.hidden = true;
  }
  const panel = { state, root, message, submit: commit, top: 0, left: 0 };
  current = panel;
  summary.value = message.summary;
  description.value = message.description;
  function update() {
    const remaining = 72 - Array.from(message.summary).length;
    find("output").textContent = remaining;
    find("output").classList.toggle("over", remaining < 0);
    submit.disabled =
      !!data.operation ||
      !!unresolved.length ||
      !message.summary.trim() ||
      (!state.amend && !groups[1].length);
    submit.querySelector("span").textContent = !message.summary.trim()
      ? "Type a Message to Commit"
      : state.amend
        ? "Amend previous commit"
        : groups[1].length
          ? "Commit to " + (branch || "HEAD")
          : "Stage Changes to Commit";
  }
  function lists() {
    find('[data-action="sort"]').textContent = state.reverse
      ? "↓ Z–A"
      : "↑ A–Z";
    for (const view of ["path", "tree"])
      find(`[data-action="${view}"]`).setAttribute(
        "aria-pressed",
        String(!!state.tree === (view === "tree")),
      );
    find(".wk-groups").innerHTML = groups
      .map((entries, i) => {
        const open = !state.collapsed[i];
        const all = i ? "Unstage" : "Stage";
        return `<div class="wk-area ${open ? "expanded" : ""}">
        <div class="wk-heading"><button data-action="toggle" data-index="${i}" aria-expanded="${open}">
        ${icons["chevron-down"]}${i ? "Staged" : "Unstaged"} Files (${entries.length})</button>
        ${entries.length && !unresolved.length ? `<button class="wk-all" data-action="${i ? "unstageAll" : "stageAll"}">${all} All Changes</button>` : ""}</div>
        <div class="wk-list" ${open ? "" : "hidden"}>${open ? fileRows(entries, i, state, { btn, esc, icons }) : ""}</div></div>`;
      })
      .join("");
    root.querySelectorAll(".wk-list").forEach((list, i) => {
      list.scrollTop = state.scroll[i];
      list.onscroll = () => {
        if (list.isConnected) state.scroll[i] = list.scrollTop;
      };
    });
  }
  root.addEventListener(
    "toggle",
    ({ target }) => {
      if (!target.isConnected) return;
      const key = target.dataset.folder;
      if (key) state.closed[target.open ? "delete" : "add"](key);
      else state.options = target.open;
    },
    true,
  );
  root.addEventListener("focusin", (e) => {
    panel.focus = e.target.name;
  });
  root.addEventListener("focusout", (e) => {
    if (e.relatedTarget) panel.focus = "";
  });
  description.onscroll = () => {
    if (root.isConnected) panel.top = description.scrollTop;
  };
  summary.onscroll = () => {
    if (root.isConnected) panel.left = summary.scrollLeft;
  };
  root.oninput = ({ target }) => {
    if (target === summary || target === description) {
      message[target.name] = target.value;
      update();
    }
    if (target.name === "confirm") message.confirm = target.checked;
  };
  root.onclick = (e) => {
    const button = e.target.closest("button");
    if (button?.dataset.id) return;
    e.stopPropagation();
    if (e.target.name === "amend") {
      e.preventDefault();
      task(async () => {
        if (state.amend) state.amend = null;
        else {
          if (
            !(await ask(
              "Amend previous commit?",
              "This will rewrite " +
                head.slice(0, 10) +
                ". Avoid amending shared history.",
              "Continue",
            ))
          )
            return;
          const [first, ...body] = (await git("message"))
            .trimEnd()
            .split(/\r?\n/);
          await checkHead();
          state.amend = {
            ...draft(),
            head,
            branch,
            summary: first,
            description: body.join("\n").replace(/^\n/, ""),
          };
        }
        if (current === panel && root.isConnected) {
          renderWork({
            el,
            data,
            path,
            btn,
            esc,
            icons,
            git,
            change,
            ask,
            task,
          });
          el.querySelector("[name=summary]").focus();
        }
      });
      return;
    }
    if (!button) return;
    const { action, index } = button.dataset;
    if (action === "suggest")
      return task(async () => {
        const suggestion = summarizeStaged(await git("staged-summary"));
        if (!root.isConnected || current !== panel) return;
        if (!suggestion) throw new Error("Stage files before generating a commit message.");
        if ((message.summary.trim() || message.description.trim()) &&
          !(await ask("Replace the commit draft?", suggestion.summary + "\n\n" + suggestion.description, "Replace draft")))
          return;
        if (!root.isConnected || current !== panel) return;
        summary.value = message.summary = suggestion.summary;
        description.value = message.description = suggestion.description;
        update();
        summary.focus();
      });
    if (action === "stageAll" || action === "unstageAll")
      return task(() => change(action));
    if (action === "toggle") state.collapsed[index] = !state.collapsed[index];
    if (action === "sort") state.reverse = !state.reverse;
    if (action === "tree" || action === "path") state.tree = action === "tree";
    lists();
    if (index) find(`[data-index="${index}"]`).focus();
  };
  async function checkHead() {
    const [id, name] = await Promise.all([git("head"), git("branch")]);
    if (
      current !== panel ||
      !root.isConnected ||
      id.trim() !== head ||
      name.trim() !== branch
    )
      throw new Error(
        "The repository changed. Refresh and review the commit before amending.",
      );
  }
  async function commit() {
    if (submit.disabled || !root.isConnected) return;
    const amend = state.amend === message;
    const text =
      message.summary.trim() +
      (message.description.trim()
        ? "\n\n" + message.description.trimEnd()
        : "");
    if (
      message.confirm &&
      !(await ask(
        amend ? "Amend commit?" : "Commit changes?",
        text,
        amend ? "Amend" : "Commit",
      ))
    )
      return;
    if (amend) await checkHead();
    if (current !== panel || !root.isConnected) return;
    // change refreshes before resolving. Keep the draft intact on failure.
    const { summary: sentSummary, description: sentDescription } = message;
    await change(amend ? "amend" : "commit", text);
    if (amend) state.amend = null;
    else if (
      state.normal === message &&
      message.summary === sentSummary &&
      message.description === sentDescription
    ) {
      message.summary = message.description = "";
      if (current?.message === message) current.clear();
    }
  }
  panel.clear = () => {
    summary.value = description.value = "";
    update();
  };
  update();
  el.replaceChildren(root);
  lists();
  if (selection) {
    const next = find("[name=" + focus + "]");
    next.focus({ preventScroll: true });
    next.setSelectionRange(...selection);
  }
  if (previous?.message === message) {
    description.scrollTop = panel.top = previous.top;
    summary.scrollLeft = panel.left = previous.left;
  }
}

export async function submitWork() {
  await current?.submit();
}
