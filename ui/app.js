import { renderWork, submitWork } from "./work.js";
import { interactiveRebase } from "./rebase.js";
import { reviews, reviewBadge, showReviews } from "./reviews.js";
import { renderInspector } from "./inspector.js";
import { renderViewer, editing, release } from "./viewer.js";
import { showMenu } from "./menu.js";
let viewing = null,
  follow = true,
  soloName = "",
  pinned = new Set(),
  visibleRows = [];
function applyView() {
  document.body.classList.toggle("meta", localStorage.meta === "true");
  document.body.style.zoom = Number(localStorage.scale || 100) / 100;
  document.body.style.height = 10000 / Number(localStorage.scale || 100) + "vh";
  const z = document.querySelector("[data-id=zoom] span");
  if (z) z.textContent = (localStorage.scale || 100) + "%";
}
applyView();
import { graph } from "./graph.js";
import { icons } from "./icons.js";
const $ = (q) => document.querySelector(q),
  invoke = (...a) => window.__TAURI__.core.invoke(...a);
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const btn = (id, label = "", ic = "", title = label, cls = "") =>
  `<button class="${cls}" title="${esc(title)}" data-id="${esc(id)}">${icons[ic] || ""}<span>${esc(label)}</span></button>`;
const basename = (p) => p.split(/[\\/]/).pop(),
  split = (s) => s.split("\0").filter(Boolean);
const dialog = $("dialog"),
  main = $("main");
let path = "",
  recent = JSON.parse(localStorage.recent || "[]"),
  tabs = [],
  limit = 500,
  selected = "",
  query = "",
  data,
  layout,
  busy = false,
  offset = 0;
const git = (op, ...args) => invoke("run", { path, op, args });
function modal(title, body, ok = "", value = null) {
  dialog.innerHTML = `<form><h2>${esc(title)}</h2>${body}${value === null ? "" : '<input autofocus required autocomplete="off" value="' + esc(value) + '">'}<section><button type="button" data-id="close">${ok ? "Cancelar" : "Cerrar"}</button>${ok ? '<button class="primary">' + esc(ok) + "</button>" : ""}</section></form>`;
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.onclose = () => { if(!dialog.open)resolve(null) };
    dialog.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      const answer = dialog.querySelector("input")?.value.trim() ?? true;
      dialog.close();
      resolve(answer);
    };
  });
}
const ask = (title, msg, ok, val) =>
  modal(title, "<p>" + esc(msg) + "</p>", ok, val);
async function task(fn) {
  if (busy) return;
  busy = true;
  try {
    await fn();
  } catch (e) {
    if (dialog.open) dialog.close();
    modal("OpenKran", "<pre>" + esc(e) + "</pre>");
  } finally {
    busy = false;
    document.body.classList.remove("loading");
  }
}
let snapshot = "",
  checking = false,
  nextCheck = 0,
  retryNative = 0,
  filter = "",
  collapsed = false;
const groupsOpen = new Set();
const remoteOpen = new Set();
let redo = null;
function bar() {
  $("header").innerHTML =
    btn("open", "", "folder", "Open repository") +
    btn("home", "Launchpad", "rocket") +
    tabs
      .map(
        (p, i) =>
          '<div class="tab ' +
          (p === path ? "active" : "") +
          '">' +
          btn("tab" + i, basename(p), "git-branch", p) +
          btn("del" + i, "", "x", "Close") +
          "</div>",
      )
      .join("") +
    btn("notes", "Release Notes", "clipboard-list") +
    '<div class="grow"></div>' +
    btn("settings", "", "settings", "View settings") +
    btn("profile", "Default Profile", "circle-user-round", "Git identity");
  $("nav").innerHTML = path
    ? `<div class="repo"><div>repository${btn("home", basename(path), "chevron-down", path)}</div>${icons["chevron-right"]}<div>branch${btn("branches", data?.branch || "HEAD", "chevron-down")}</div></div>
 <section class="actions">${btn("back", "Undo", "undo-2", "Undo local commit")}${btn("forward", "Redo", "redo-2", "Redo local commit")}${btn("pull", "Pull", "arrow-down-to-line")}${btn("fetch", "", "chevron-down", "Fetch")}${btn("push", "Push", "arrow-up-from-line")}${btn("create", "Branch", "git-branch")}${btn("stash", "Stash", "archive")}${btn("pop", "Pop", "archive-restore")}<i></i>${btn("terminal", "Terminal", "terminal")}</section>
 <section>${btn("actions", "Actions", "settings-2")}${btn("find", "Search", "search")}</section>`
    : btn("open", "Open", "folder-open") +
      btn("clone", "Clone", "git-fork") +
      btn("init", "Init", "circle-plus");
  if (path) {
    $("[data-id=back]").disabled =
      !data?.branch ||
      data.commits.find((c) => c.hash === data.head)?.parents.length !== 1 ||
      data.changes.length > 0;
    $("[data-id=forward]").disabled =
      !redo || redo.base !== data?.head || redo.branch !== data?.branch;
    $("[data-id=pop]").disabled = !data?.stashes;
    $("[data-id=stash]").disabled = !data?.changes?.length;
  }
}
function sidebar() {
  const { groups, branch, stashes } = data;
  const match = (v) => v.toLowerCase().includes(filter.toLowerCase());
  const list = groups.map((g, k) =>
    g
      .map(({ name }, i) =>
        match(name)
          ? btn(
              "ref" + k + "-" + i,
              name,
              ["git-branch", "globe", "tag"][k],
              name,
              "wide " + (!k && name === branch ? "active" : ""),
            )
          : "",
      )
      .filter(Boolean),
  );
  const sections = ["LOCAL", "REMOTE", "TAGS", "STASHES"];
  const remoteGroups = new Map(data.remotes.map((r) => [r, []]));
  groups[1].forEach(({ name }, i) => {
    if (!match(name)) return;
    const remote =
      data.remotes
        .filter((r) => name.startsWith(r + "/"))
        .sort((a, b) => b.length - a.length)[0] || name.split("/")[0];
    if (!remoteGroups.has(remote)) remoteGroups.set(remote, []);
    remoteGroups
      .get(remote)
      .push(
        btn(
          "ref1-" + i,
          name.slice(remote.length + 1),
          "git-branch",
          name,
          "wide",
        ),
      );
  });
  const remoteTree = [...remoteGroups]
    .map(([name, rows]) =>
      filter && !rows.length
        ? ""
        : `<details class="remote-group" data-name="${esc(name)}" ${remoteOpen.has(name) || filter ? "open" : ""}><summary>${icons.cloud}${esc(name)}<small>${rows.length}</small></summary>${rows.join("")}</details>`,
    )
    .join("");
  $("#refs").innerHTML =
    (soloName
      ? btn(
          "clearSolo",
          "Solo · " + soloName,
          "x",
          "Show all branches",
          "wide active",
        )
      : "") +
    data.groups[0]
      .map(({ name }, i) =>
        pinned.has(name) && match(name)
          ? btn("ref0-" + i, name, "git-branch", name, "wide pinned")
          : "",
      )
      .join("") +
    sections
      .map((name, k) => {
        const rows =
          list[k] ||
          stashes
            .split("\n")
            .filter((v) => v && match(v))
            .map((v) => "<pre>" + esc(v) + "</pre>");
        return `<details ${filter || groupsOpen.has(k) ? "open" : ""}><summary>${icons[["laptop", "cloud", "tag", "archive"][k]]}${name}<small>${rows.length}</small></summary>${k === 1 ? remoteTree : rows.join("")}${k === 1 ? btn("remote", "Add remote", "plus", "", "wide muted") : ""}</details>`;
      })
      .join("");
  $("#viewing").textContent = list.flat().length;
  const current = data.groups[0].findIndex((r) => r.name === data.branch);
  for (const node of document.querySelectorAll(
    '#refs [data-id="ref0-' + current + '"]',
  ))
    node.draggable = true;
  $("#refs")
    .querySelectorAll(":scope > details")
    .forEach(
      (d, i) =>
        (d.ontoggle = () => {
          if (!filter && d.isConnected)
            d.open ? groupsOpen.add(i) : groupsOpen.delete(i);
        }),
    );
  for (const d of document.querySelectorAll(".remote-group"))
    d.ontoggle = () => {
      if (!filter && d.isConnected)
        d.open
          ? remoteOpen.add(d.dataset.name)
          : remoteOpen.delete(d.dataset.name);
    };
}
async function monitor(force = false) {
  if (
    checking ||
    busy ||
    !path ||
    dialog.open ||
    editing($("#viewer")) ||
    $("#contextMenu") ||
    document.hidden
  )
    return;
  const root = path;
  checking = true;
  try {
    let dirty = false;
    if (Date.now() > retryNative) {
      try {
        dirty = await invoke("dirty", { path: root });
      } catch {
        retryNative = Date.now() + 60000;
      }
    }
    if (!force && !dirty && Date.now() < nextCheck) return;
    const stamp = await git("watch");
    if (root !== path || busy || dialog.open) {
      nextCheck = 0;
      return;
    }
    nextCheck = Date.now() + (retryNative > Date.now() ? 950 : 5000);
    if (stamp !== snapshot) await task(() => refresh(stamp));
  } catch (e) {
    if (path === root && $("footer")) $("footer").title = String(e);
  } finally {
    checking = false;
  }
}
setInterval(() => monitor(), 350);
window.addEventListener("focus", () => monitor(true));
document.addEventListener("visibilitychange", () => monitor(true));
function home() {
  closeViewer();
  if (path) invoke("dirty", { path: "" }).catch(() => {});
  path = "";
  bar();
  $("footer").textContent = "OpenKran  ·  0.1.0";
  main.innerHTML = `<article><img src="mark.svg"><h1>OpenKran</h1><p>Abre un repositorio para explorar su historial.</p><section>${btn("open", "Abrir repositorio", "folder-open", "", "primary")}${btn("clone", "Clonar", "git-fork")}${btn("init", "Iniciar", "plus")}</section>${recent.length ? "<h3>Recientes</h3>" : ""}${recent.map((p, i) => btn("recent" + i, p, "folder-git-2", p, "wide")).join("")}</article>`;
}
async function open(p) {
  if (!p) return;
  document.body.classList.add("loading");
  const root = (await invoke("run", { op: "root", path: p, args: [] })).replace(
    /\r?\n$/,
    "",
  );
  if (!tabs.includes(root)) tabs.push(root);
  recent = [root, ...recent.filter((x) => x !== root)].slice(0, 10);
  localStorage.recent = JSON.stringify(recent);
  filter = "";
  closeViewer();
  pinned = new Set(JSON.parse(localStorage.getItem("pins:" + root) || "[]"));
  soloName = "";
  follow = true;
  collapsed = false;
  main.classList.remove("collapsed");
  redo = null;
  data = null;
  path = root;
  query = "";
  limit = 500;
  offset = 0;
  selected = "";
  bar();
  main.innerHTML = "<article>Abriendo…</article>";
  await refresh();
}
function parseStatus(raw) {
  const parts = split(raw),
    list = [];
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i],
      code = line.slice(0, 2),
      file = line.slice(3);
    if (/[RC]/.test(code)) i++;
    list.push({
      code,
      file,
      conflict: ["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(code),
    });
  }
  return list;
}
async function refresh(stamp) {
  stamp ??= await git("watch");
  document.body.classList.add("loading");
  const [branch, head, refs, log, status, stashes, remotes, operation] =
    await Promise.all(
      [
        "branch",
        "head",
        "refs",
        "log",
        "status",
        "stashes",
        "remotes",
        "operation",
      ].map((op) => (op === "log" ? git(op, String(limit)) : git(op))),
    );
  const commits = log
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, p, author, time, msg] = line.split("\0");
      return { hash, parents: p ? p.split(" ") : [], author, time, msg };
    });
  const labels = {},
    groups = [[], [], []];
  for (let line of refs.trim().split("\n")) {
    const [ref, id] = line.split("\t"),
      m = ref.match(/^refs\/(heads|remotes|tags)\/(.+)$/);
    if (!m) continue;
    const k = ["heads", "remotes", "tags"].indexOf(m[1]),
      name = m[2];
    groups[k].push({ name, id });
    (labels[id] ??= []).push({ name, k });
  }
  data = {
    branch: branch.trim(),
    head: head.trim(),
    groups,
    labels,
    commits,
    changes: parseStatus(status),
    operation,
    stashes: stashes.trim(),
    remotes: remotes.trim().split("\n").filter(Boolean),
  };
  if (redo && (data.head !== redo.base || data.branch !== redo.branch))
    redo = null;
  if (!selected || !commits.some((c) => c.hash === selected)) follow = true;
  if (follow)
    selected =
      data.changes.length || data.operation
        ? ""
        : commits.find((c) => c.hash === data.head)?.hash ||
          commits[0]?.hash ||
          "";
  if (viewing && (viewing.hash !== selected || viewing.mode === "remote"))
    closeViewer();
  if (viewing && !selected) {
    const entry = data.changes.find((c) => c.file === viewing.file);
    if (!entry) closeViewer();
    else if (entry.conflict) viewing.mode = "conflict";
    else if (entry.code === "??") viewing.mode = "untracked";
    else if (entry.code[1] === " ") viewing.mode = "cached";
    else if (entry.code[0] === " " || viewing.mode === "untracked")
      viewing.mode = "diff";
  }
  buildLayout();
  bar();
  if (!$("#center")) {
    main.innerHTML = `<aside id="side"><section>${btn("collapse", "", "circle-chevron-left", "Toggle sidebar")}${btn("list", "List", "list", "", "active")}${btn("branches", "Branches", "git-branch")}</section><p>Viewing <b id="viewing"></b></p><div class="refsearch"><input placeholder="Filter (Ctrl + Alt + f)">${icons.search}</div><div id="refs"></div></aside><div id="center"><div id="filter" hidden><input placeholder="Search commits, author, branch or SHA">${btn("hidefind", "", "x", "Close search")}</div><div id="headings"><div>BRANCH / TAG</div><div>GRAPH</div><div>COMMIT MESSAGE</div>${btn("settings", "", "settings", "View settings")}</div><div id="history"></div></div><aside id="detail"></aside>`;
    $("#center").insertAdjacentHTML(
      "afterend",
      '<div hidden id="viewer"></div>',
    );
    $(".refsearch input").oninput = (e) => {
      filter = e.target.value;
      sidebar();
    };
    $("#filter input").oninput = (e) => {
      query = e.target.value;
      offset = 0;
      historyRows();
    };
  }
  sidebar();
  if (!$("#reviews"))
    $("#side").insertAdjacentHTML("beforeend", '<div id="reviews"></div>');
  reviews({
    path,
    remotes: data.remotes,
    invoke,
    esc,
    icons,
    go,
    task,
    historyRows,
    closeViewer,
    detail,
    openFile,
  });
  $("footer").innerHTML =
    btn("requests", "Pull Requests", "git-pull-request") +
    icons["git-branch"] +
    esc(data.branch || "HEAD") +
    "<span>" +
    commits.length +
    ' commits</span><div class="grow"></div>' +
    btn("refresh", "", "refresh-cw", "Refresh") +
    btn("keys", "", "keyboard", "Shortcuts") +
    btn("zoom", "100%", "search", "Zoom") +
    '<img src="mark.svg"> OpenKran 0.1.0';
  applyView();
  historyRows();
  await detail();
  if (viewing) await drawViewer();
  snapshot = stamp;
}
function buildLayout() {
  const tip = data.groups[0].find((r) => r.name === soloName);
  if (!tip) soloName = "";
  const allowed = new Set([tip?.id]);
  visibleRows = [];
  data.commits.forEach((c, i) => {
    if (tip && !allowed.has(c.hash)) return;
    visibleRows.push(i);
    if (tip) c.parents.forEach((h) => allowed.add(h));
  });
  const nodes = visibleRows.map((i) => data.commits[i]);
  if (data.changes.length)
    nodes.unshift({
      hash: "WIP",
      parents: data.head && (!tip || allowed.has(data.head)) ? [data.head] : [],
    });
  layout = graph(nodes);
}
function historyRows() {
  const h = $("#history");
  const width = Math.max(105, layout.width + 38);
  $("#center").style.setProperty("--lanes", width + "px");
  h.innerHTML =
    (data.changes.length
      ? `<button data-id="work" class="work ${!selected ? "active" : ""}"><div class="labels"></div><div class="lane">${query ? "" : layout.rows[0]}</div><b>// WIP</b>${icons.pencil}${data.changes.length}</button>`
      : "") +
    visibleRows
      .map((i, index) => {
        const c = data.commits[i];
        const refs = data.labels[c.hash] || [];
        if (
          query &&
          ![c.msg, c.author, c.hash, ...refs.map((r) => r.name)]
            .join(" ")
            .toLowerCase()
            .includes(query.toLowerCase())
        )
          return "";
        const head = data.head === c.hash;
        const ref = refs.find((r) => r.name === data.branch) || refs[0];
        const remote =
          ref?.k === 0 &&
          refs.find((r) => r.k === 1 && r.name.endsWith("/" + ref.name));
        const extra = refs.length - 1 - Number(!!remote);
        const lane = index + Number(!!data.changes.length);
        const avatar = c.author
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((w) => Array.from(w)[0])
          .join("")
          .toUpperCase();
        const badge = ref
          ? `<b class="k${ref.k}">${head ? icons.check : ""}<span>${esc(ref.name)}</span>${icons[["laptop", "cloud", "tag"][ref.k]]}${remote ? icons.cloud : ""}</b>${extra > 0 ? "<em>+" + extra + "</em>" : ""}`
          : "";
        const marker =
          badge && !query
            ? `<div class="author-dot" style="left:${30 + layout.centers[lane]}px">${esc(avatar)}</div>`
            : "";
        return `<button data-id="row${i}" class="row ${selected === c.hash ? "active" : ""} ${head ? "head" : ""}" title="${esc([c.msg, c.author, new Date(c.time * 1000).toLocaleString(), ...refs.map((r) => r.name)].join(" · "))}"><div class="labels">${badge}</div><div class="lane">${query ? "" : layout.rows[lane]}${marker}</div>${reviewBadge(c.hash, esc)}<span>${esc(c.msg)}</span><small>${esc(c.author)}</small><time>${new Date(c.time * 1000).toLocaleDateString()}</time></button>`;
      })
      .join("") +
    (data.commits.length >= limit ? btn("more", "Load more", "plus") : "");
  const badge = h.querySelector(".row.head .labels b.k0");
  if (badge && data.branch) badge.draggable = true;
  h.scrollTop = offset;
  h.onscroll = () => (offset = h.scrollTop);
}

function closeViewer() {
  release($("#viewer"));
  $("#side")?.removeAttribute("inert");
  $("#detail")?.removeAttribute("inert");
  viewing = null;
  main.classList.remove("reviewing");
  const viewer = $("#viewer");
  if (viewer) {
    viewer.hidden = true;
    viewer.replaceChildren();
    $("#center").hidden = false;
    main.classList.toggle("collapsed", collapsed);
  }
  $("#detail .review-file")?.classList.remove("review-file");
}
async function openFile(file, mode, remotePatch) {
  viewing = { file, mode, hash: selected, remotePatch };
  await drawViewer();
}
async function drawViewer() {
  const el = $("#viewer");
  const { file, mode, hash } = viewing;
  main.classList.add("reviewing");
  main.classList.toggle("collapsed", !viewing.expanded);
  $("#center").hidden = true;
  el.hidden = false;
  $("#detail .review-file")?.classList.remove("review-file");
  const i = data.changes.findIndex((entry) => entry.file === file);
  const button = hash
    ? [...$("#detail").querySelectorAll("[data-id^=file]")].find(
        (b) => b.title === file,
      )
    : $('[data-id="' + (mode === "cached" ? "cached" : "diff") + i + '"]');
  button?.classList.add("review-file");
  try {
    await renderViewer({
      remotePatch: viewing.remotePatch,
      el,
      file,
      hash,
      mode,
      git,
      task,
      change,
      ask,
      esc,
      btn,
      icons,
      close: closeViewer,
      go,
    });
  } catch (e) {
    closeViewer();
    throw e;
  }
}
async function go(hash) {
  if (!data.commits.some((c) => c.hash === hash)) {
    const count = await git("position", hash);
    limit = Math.max(limit, Number(count));
    await refresh();
    if (!data.commits.some((c) => c.hash === hash))
      throw "Commit not found in this history";
  }
  if (soloName && !visibleRows.some((i) => data.commits[i].hash === hash))
    solo("");
  query = $("#filter input").value = "";
  await select(hash);
  const index = data.commits.findIndex((c) => c.hash === hash);
  $("[data-id=row" + index + "]")?.scrollIntoView({ block: "center" });
}
function pin(name) {
  if (pinned.has(name)) pinned.delete(name);
  else pinned.add(name);
  localStorage.setItem("pins:" + path, JSON.stringify([...pinned]));
  sidebar();
}
function solo(name) {
  soloName = name === soloName ? "" : name;
  buildLayout();
  sidebar();
  historyRows();
}
function menu(event, hash = selected, branch) {
  if (!hash || dialog.open || editing($("#viewer"))) return;
  event.preventDefault();
  const locals = (data.labels[hash] || []).filter((r) => r.k === 0);
  branch ??=
    locals.find((r) => r.name === data.branch)?.name || locals[0]?.name || "";
  showMenu({
    x: event.clientX,
    y: event.clientY,
    hash,
    branch,
    data,
    path,
    git,
    task,
    change,
    ask,
    modal,
    esc,
    btn,
    icons,
    invoke,
    go,
    click,
    pin,
    solo,
    rebase: (hash, title) =>
      interactiveRebase({ hash, title, data, git, change, esc, icons, ask }),
  });
}
let dragged, highlight;
function clearDrag() {
  highlight?.classList.remove("drop-target");
  highlight = dragged = null;
}
const workspace = $("main");
workspace.ondragstart = (e) => {
  if (busy || !e.target.closest("[draggable=true]") || !data.branch) return;
  dragged = data;
  e.dataTransfer.setData("text/plain", data.branch);
  e.dataTransfer.effectAllowed = "move";
};
workspace.ondragend = clearDrag;
workspace.ondragover = (e) => {
  if (!dragged || dragged !== data) return;
  const target = e.target.closest(
    ".row:not(.head), #refs button[data-id^=ref]",
  );
  if (target !== highlight) {
    highlight?.classList.remove("drop-target");
    highlight = target;
    target?.classList.add("drop-target");
  }
  if (target) e.preventDefault();
};
workspace.ondrop = (e) => {
  const valid = dragged && dragged === data && highlight?.contains(e.target);
  clearDrag();
  if (valid) {
    e.preventDefault();
    openTargetMenu(e);
  }
};
document.addEventListener("contextmenu", openTargetMenu);
function openTargetMenu(event) {
  const id = event.target.closest("button")?.dataset.id || "";
  if (/^row\d+$/.test(id)) menu(event, data.commits[Number(id.slice(3))].hash);
  const ref = id.match(/^ref(\d)-(\d+)$/);
  if (ref) {
    const { id: hash, name } = data.groups[ref[1]][ref[2]];
    menu(event, hash, ref[1] === "0" ? name : "");
  }
}
async function detail() {
  const el = $("#detail");
  if (selected)
    return renderInspector({
      el,
      hash: selected,
      data,
      git,
      task,
      esc,
      btn,
      icons,
      go,
      openFile,
      menu,
    });
  if (!data.changes.length && !data.operation) {
    el.innerHTML = "";
    return;
  }
  renderWork({ el, data, path, btn, esc, icons, git, change, ask, task });
}
async function select(id) {
  closeViewer();
  follow = !id;
  selected = id;
  bar();
  historyRows();
  await detail();
}
async function change(op, ...args) {
  document.body.classList.add("loading");
  let result;
  try {
    result = await git(op, ...args);
  } catch (e) {
    if (
      op === "replay" ||
      op === "m:rebase" ||
      op === "m:merge" ||
      op === "m:cherry" ||
      op === "m:revert"
    ) {
      follow = true;
      selected = "";
      closeViewer();
    }
    await refresh();
    throw e;
  }

  follow = true;
  selected = "";
  await refresh();
  $("footer").insertAdjacentHTML("beforeend", "<i></i>✓ " + esc(op));
}
async function click(id) {
  if (editing($("#viewer"))) throw "Save or cancel the current edit first.";
  const n = Number(id.match(/\d+$/)?.[0]);
  if (id === "home") return home();
  if (id === "requests") {
    if (main.classList.contains("collapsed")) await click("collapse");
    return showReviews();
  }
  if (id.startsWith("tab")) return open(tabs[n]);
  if (id.startsWith("recent")) return open(recent[n]);
  if (id.startsWith("del")) {
    if (tabs.splice(n, 1)[0] === path)
      return tabs.length ? open(tabs.at(-1)) : home();
    return bar();
  }
  if (["open", "init", "clone"].includes(id)) {
    const url =
      id === "clone"
        ? await ask(
            "Clonar",
            "Pega la URL SSH o HTTPS sin contraseñas. Luego selecciona una carpeta vacía.",
            "Elegir carpeta",
            "",
          )
        : null;
    if (id === "clone" && !url) return;
    const p = await invoke("folder");
    if (!p) return;
    if (id === "init" && !(await ask("Iniciar repositorio", p, "Iniciar")))
      return;
    document.body.classList.add("loading");
    if (id !== "open")
      await invoke("run", { op: id, path: p, args: url ? [url] : [] });
    return open(p);
  }
  if (id === "notes")
    return modal(
      "OpenKran 0.1.0",
      "<p>Live Git updates · Path and Tree · Amend · Stage all · Terminal</p>",
    );
  if (id === "keys")
    return modal(
      "Shortcuts",
      "<pre>Ctrl / ⌘ O    Open\nCtrl / ⌘ F    Search commits\nCtrl Alt F    Filter branches\nCtrl / ⌘ R    Refresh\nCtrl / ⌘ Enter    Commit</pre>",
    );
  if (id === "settings" || id === "zoom") {
    const ok = await modal(
      "View settings",
      '<label><input type="checkbox" id="meta" ' +
        (document.body.classList.contains("meta") ? "checked" : "") +
        '> Show author and date</label><label>Zoom <select id="scale">' +
        [80, 90, 100, 110, 125]
          .map(
            (n) =>
              "<option " +
              (n === Number(localStorage.scale || 100) ? "selected" : "") +
              ">" +
              n +
              "</option>",
          )
          .join("") +
        "</select>%</label>",
      "Apply",
    );
    if (ok) {
      localStorage.meta = $("#meta").checked;
      localStorage.scale = $("#scale").value;
      applyView();
    }
    return;
  }
  if (id === "profile")
    return modal(
      "Default Profile",
      "<pre>" +
        esc(
          await invoke("run", { path: path || ".", op: "identity", args: [] }),
        ) +
        "</pre>",
    );
  if (!path) return;
  if (id === "terminal") return invoke("terminal", { path });
  if (id === "actions") {
    if (selected)
      return menu(
        { clientX: innerWidth - 60, clientY: 100, preventDefault() {} },
        selected,
      );
    const choice = await modal(
      "Actions",
      '<select id="choice">' +
        ["refresh", "fetch", "open", "clone", "init", "remote", "keys"]
          .map((v) => "<option>" + v + "</option>")
          .join("") +
        "</select>",
      "Run",
    );
    if (choice) return click($("#choice").value);
    return;
  }
  if (id === "back" || id === "forward") {
    const undo = id === "back",
      next = undo
        ? data.commits.find((c) => c.hash === data.head)?.parents[0]
        : redo?.tip;
    if (!next) return;
    const { branch, head } = data;
    if (
      !(await ask(
        undo ? "Undo local commit" : "Redo local commit",
        branch +
          " · " +
          head.slice(0, 8) +
          " → " +
          next.slice(0, 8) +
          "\nFiles and index stay intact. Only move unpublished history.",
        undo ? "Undo" : "Redo",
      ))
    )
      return;
    if ((await git("watch")) !== snapshot) {
      await refresh();
      throw "Repository changed. Review the updated state first.";
    }
    await change(undo ? "undo" : "redo", branch, head, next);
    redo = undo ? { base: next, branch, tip: head } : null;
    bar();
    return;
  }
  if (id === "clearSolo") return solo("");
  if (id === "collapse") {
    if (viewing) {
      viewing.expanded = !viewing.expanded;
      main.classList.toggle("collapsed", !viewing.expanded);
      return;
    }
    collapsed = !collapsed;
    main.classList.toggle("collapsed", collapsed);
    $("[data-id=collapse]").innerHTML =
      icons[collapsed ? "circle-chevron-right" : "circle-chevron-left"];
    return;
  }
  if (id === "branches" || id === "list") {
    if (main.classList.contains("collapsed")) await click("collapse");
    $("#refs details").open = id === "branches" || !$("#refs details").open;
    $(".refsearch input").focus();
    return;
  }
  if (id === "refresh") return refresh();
  if (id === "find") {
    closeViewer();
    $("#filter").hidden = false;
    return $("#filter input").focus();
  }
  if (id === "hidefind") {
    $("#filter").hidden = true;
    $("#filter input").value = query = "";
    historyRows();
    return;
  }
  if (id === "more") {
    limit += 500;
    return refresh();
  }
  if (id === "work") return select("");
  if (id === "finish" || id === "abort") {
    const detail =
      id === "abort"
        ? "Discard conflict resolution edits and return to the previous state?"
        : "Continue with the staged resolution?";
    if (await ask(data.operation, detail, "Continue"))
      await change(id, data.operation, data.head);
    return;
  }
  if (id.startsWith("row")) return select(data.commits[n].hash);
  if (id.startsWith("ref")) {
    const k = Number(id[3]),
      { name, id: hash } = data.groups[k][n];
    const index = data.commits.findIndex((c) => c.hash === hash);
    if (index >= 0) {
      if (soloName) solo("");
      query = "";
      $("#filter input").value = "";
      await select(hash);
      $("[data-id=row" + index + "]").scrollIntoView({ block: "center" });
    }
    if (k === 0 && name !== data.branch) {
      const action = await modal(
        name,
        "<p>Rama actual · " +
          esc(data.branch) +
          '</p><label><input type="radio" name="action" checked> Cambiar a esta rama</label><label><input id="merge" type="radio" name="action"> Fusionar en la rama actual</label>',
        "Continuar",
      );
      if (action) return change($("#merge").checked ? "merge" : "switch", name);
    } else if (index < 0) throw "Carga más historial para ver esta referencia.";
    return;
  }
  if (id === "commit" && !selected) return submitWork();
  if (id === "create" || id === "tag") {
    const name = await ask(
      id === "create" ? "Crear y cambiar de rama" : "Crear etiqueta",
      "Nombre en " + (selected.slice(0, 8) || "HEAD"),
      "Crear",
      "",
    );
    if (name) return change(id, name, ...(selected ? [selected] : []));
    return;
  }
  if (id === "remote") {
    const name = await ask("Añadir remoto", "Nombre", "Siguiente", "origin");
    if (name) {
      const url = await ask(
        name,
        "URL SSH o HTTPS sin contraseñas",
        "Añadir",
        "",
      );
      if (url) return change("remote", name, url);
    }
    return;
  }
  if (id === "push") {
    const remote = await ask(
      "Publicar " + data.branch,
      "Remotos disponibles · " + data.remotes.join(", "),
      "Push",
      data.remotes.includes("origin") ? "origin" : data.remotes[0] || "",
    );
    if (remote) return change("publish", remote, data.branch);
    return;
  }
  if (["pull", "stash", "pop", "cherry", "revert"].includes(id)) {
    const desc = {
      pull: "Actualizar solo si es posible avanzar sin fusionar",
      stash: "Guardar y retirar cambios, incluidos archivos nuevos",
      pop: "Aplicar el último stash y retirarlo si se aplica correctamente",
      cherry: "Aplicar el commit " + selected.slice(0, 8),
      revert: "Crear un commit que revierta " + selected.slice(0, 8),
    };
    if (await ask(id, desc[id] + " en " + data.branch, "Continuar"))
      return change(
        id,
        ...(["cherry", "revert"].includes(id) ? [selected] : []),
      );
    return;
  }
  if (id === "fetch") return change(id);
  const op = id.replace(/\d+$/, "");
  if (!["stage", "unstage", "diff", "cached"].includes(op)) return;
  const { file, code, conflict } = data.changes[n];
  if (conflict) return openFile(file, "conflict");
  if (["stage", "unstage"].includes(op)) return change(op, file);
  return openFile(file, code === "??" ? "untracked" : op);
}
document.onclick = (e) => {
  const id = e.target.closest("button")?.dataset.id;
  if (id === "close") dialog.close();
  else if (id) task(() => click(id));
};
document.onkeydown = (e) => {
  if (
    e.key === "Escape" &&
    viewing &&
    !busy &&
    !dialog.open &&
    !$("#contextMenu") &&
    !e.defaultPrevented
  ) {
    if (editing($("#viewer"))) $("#viewer [data-view=cancel]")?.click();
    else closeViewer();
    return;
  }
  if (dialog.open || (e.key === "Enter" && !e.target.closest(".wk-editor")))
    return;
  if ((e.ctrlKey || e.metaKey) && ["o", "f", "r", "Enter"].includes(e.key)) {
    e.preventDefault();
    if (e.altKey && e.key === "f" && path) return $(".refsearch input").focus();
    task(() =>
      click({ o: "open", f: "find", r: "refresh", Enter: "commit" }[e.key]),
    );
  }
};
home();
