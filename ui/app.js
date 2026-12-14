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
const basename = (p) => p.split("/").pop(),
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
  drafts = {},
  offset = 0;
const git = (op, ...args) => invoke("run", { path, op, args });
function modal(title, body, ok = "", value = null) {
  dialog.innerHTML = `<form><h2>${esc(title)}</h2>${body}${value === null ? "" : '<input autofocus required autocomplete="off" value="' + esc(value) + '">'}<section><button type="button" data-id="close">${ok ? "Cancelar" : "Cerrar"}</button>${ok ? '<button class="primary">' + esc(ok) + "</button>" : ""}</section></form>`;
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(null);
    $("form").onsubmit = (e) => {
      e.preventDefault();
      resolve($("dialog input")?.value.trim() ?? true);
      dialog.close();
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
function bar() {
  $("header").innerHTML =
    '<img src="mark.svg"><b>OpenKran</b>' +
    tabs
      .map(
        (p, i) =>
          `<div class="tab ${p === path ? "active" : ""}">${btn("tab" + i, basename(p), "folder-git-2", p)}${btn("del" + i, "", "x", "Cerrar")}</div>`,
      )
      .join("") +
    btn("home", "", "plus", "Abrir repositorio");
  $("nav").innerHTML =
    btn("open", "Abrir", "folder-open") +
    btn("clone", "Clonar", "git-fork") +
    btn("init", "Iniciar", "circle-plus") +
    (path
      ? "<i></i>" +
        btn("fetch", "Fetch", "cloud-download") +
        btn("pull", "Pull", "arrow-down-to-line") +
        btn("push", "Push", "arrow-up-from-line") +
        "<i></i>" +
        btn("create", "Rama", "git-branch") +
        btn("stash", "Stash", "archive") +
        btn("pop", "Pop", "archive-restore") +
        '<div class="grow"></div>' +
        btn("find", "Buscar", "search") +
        btn("refresh", "Actualizar", "refresh-cw")
      : "");
}
function home() {
  path = "";
  bar();
  $("footer").textContent = "OpenKran  ·  0.1.0";
  main.innerHTML = `<article><img src="mark.svg"><h1>OpenKran</h1><p>Abre un repositorio para explorar su historial.</p><section>${btn("open", "Abrir repositorio", "folder-open", "", "primary")}${btn("clone", "Clonar", "git-fork")}${btn("init", "Iniciar", "plus")}</section>${recent.length ? "<h3>Recientes</h3>" : ""}${recent.map((p, i) => btn("recent" + i, p, "folder-git-2", p, "wide")).join("")}</article>`;
}
async function open(p) {
  if (!p) return;
  document.body.classList.add("loading");
  const root = (await invoke("run", { op: "root", path: p, args: [] })).replace(
    /\n$/,
    "",
  );
  if (!tabs.includes(root)) tabs.push(root);
  recent = [root, ...recent.filter((x) => x !== root)].slice(0, 10);
  localStorage.recent = JSON.stringify(recent);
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
    list.push({ code, file });
  }
  return list;
}
async function refresh() {
  document.body.classList.add("loading");
  const [branch, head, refs, log, status, stashes, remotes] = await Promise.all(
    ["branch", "head", "refs", "log", "status", "stashes", "remotes"].map(
      (op) => (op === "log" ? git(op, String(limit)) : git(op)),
    ),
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
    stashes: stashes.trim(),
    remotes: remotes.trim().split("\n").filter(Boolean),
  };
  layout = graph(commits);
  if (!commits.some((c) => c.hash === selected)) selected = "";
  main.innerHTML =
    '<aside></aside><div id="center"><div id="filter">' +
    icons.search +
    '<input placeholder="Buscar mensaje, autor, rama o SHA" value="' +
    esc(query) +
    '"></div><div id="history"></div></div><aside id="detail"></aside>';
  $("aside").innerHTML =
    "<h3>" +
    icons["folder-git-2"] +
    esc(basename(path)) +
    "</h3>" +
    btn("work", "Cambios   " + data.changes.length, "files", "", "wide") +
    groups
      .map(
        (g, k) =>
          `<details open><summary>${["Locales", "Remotos", "Etiquetas"][k]} <small>${g.length}</small></summary>${g.map(({ name }, i) => btn("ref" + k + "-" + i, name, ["git-branch", "globe", "tag"][k], name, "wide " + (!k && name === data.branch ? "active" : ""))).join("")}${k === 1 ? btn("remote", "Añadir remoto", "plus", "", "wide muted") : ""}</details>`,
      )
      .join("") +
    "<details open><summary>Stashes</summary><pre>" +
    esc(data.stashes || "Sin entradas") +
    "</pre></details>";
  $("#filter input").oninput = (e) => {
    query = e.target.value;
    offset = 0;
    historyRows();
  };
  $("footer").innerHTML =
    icons["git-branch"] +
    esc(data.branch || "HEAD separado") +
    "<i></i>" +
    esc(path) +
    '<div class="grow"></div>' +
    commits.length +
    " commits cargados";
  historyRows();
  await detail();
}
function historyRows() {
  const h = $("#history");
  h.innerHTML =
    btn(
      "work",
      data.changes.length + " cambios en el directorio de trabajo",
      "circle-dot",
      "",
      "wide work " + (!selected ? "active" : ""),
    ) +
    data.commits
      .map((c, i) => {
        const refs = data.labels[c.hash] || [];
        if (
          query &&
          ![c.msg, c.author, c.hash, ...refs.map((r) => r.name)]
            .join(" ")
            .toLowerCase()
            .includes(query.toLowerCase())
        )
          return "";
        return `<button data-id="row${i}" class="row ${selected === c.hash ? "active" : ""}" title="${esc(c.msg)}"><div class="labels">${refs.map((r) => '<b class="k' + r.k + '">' + esc(r.name) + "</b>").join("")}${data.head === c.hash ? "<em>HEAD</em>" : ""}</div><div class="lane" style="width:${layout.width}px">${query ? "" : layout.rows[i]}</div><span>${esc(c.msg)}</span><small>${esc(c.author)}</small><time>${new Date(c.time * 1000).toLocaleDateString("es", { day: "numeric", month: "short" })}</time></button>`;
      })
      .join("") +
    (data.commits.length >= limit ? btn("more", "Cargar más", "plus") : "");
  h.scrollTop = offset;
  h.onscroll = () => (offset = h.scrollTop);
}

let files = [];
async function detail() {
  const el = $("#detail");
  if (selected) {
    const [body, list] = await Promise.all([
      git("show", selected),
      git("files", selected),
    ]);
    files = split(list);
    const c = data.commits.find((c) => c.hash === selected);
    const [email, description] = body.split("\0");
    el.innerHTML =
      btn("work", "Volver a cambios", "files", "", "wide") +
      `<div class="info"><code title="${selected}">${selected.slice(0, 10)}</code>
      <h2>${esc(c.msg)}</h2><b>${esc(c.author)}</b>
      <div>${esc(email)}</div><time>${new Date(c.time * 1000).toLocaleString("es")}</time>
      <input aria-label="SHA completo" readonly value="${selected}">
      <pre>${esc(description?.trim())}</pre></div><section>` +
      btn("tag", "Tag", "tag") +
      btn("cherry", "Cherry-pick", "cherry") +
      btn("revert", "Revert", "rotate-ccw") +
      "</section><h3>Archivos · " +
      files.length +
      "</h3>" +
      files
        .map((f, i) => btn("file" + i, f, "file-code-2", f, "wide"))
        .join("");
    return;
  }
  const rows = (staged) =>
    data.changes
      .map(({ code, file }, i) => {
        const c = code[staged ? 0 : 1];
        if (c === " " || (staged && c === "?")) return "";
        return (
          '<section class="file"><strong>' +
          esc(c) +
          "</strong>" +
          btn((staged ? "cached" : "diff") + i, file, "", file, "grow") +
          btn(
            (staged ? "unstage" : "stage") + i,
            "",
            staged ? "circle-minus" : "circle-plus",
            staged ? "Quitar del índice" : "Preparar",
          ) +
          "</section>"
        );
      })
      .join("");
  const staged = rows(true);
  el.innerHTML =
    "<h3>" +
    icons.files +
    "Cambios locales</h3><h4>Sin preparar</h4>" +
    (rows(false) || "<p>Sin cambios pendientes</p>") +
    "<h4>Preparados</h4>" +
    (staged || "<p>Usa + para preparar un archivo</p>") +
    '<div class="composer"><textarea placeholder="Mensaje del commit" rows="5"></textarea>' +
    btn(
      "commit",
      "Commit en " + (data.branch || "HEAD"),
      "git-commit-horizontal",
      "",
      "primary wide",
    ) +
    "</div>";
  $("textarea").value = drafts[path] || "";
  $("textarea").oninput = (e) => (drafts[path] = e.target.value);
  $("[data-id=commit]").disabled = !staged;
}
async function select(id) {
  selected = id;
  historyRows();
  await detail();
}
async function change(op, ...args) {
  document.body.classList.add("loading");
  let result;
  try {
    result = await git(op, ...args);
  } catch (e) {
    await refresh();
    throw e;
  }
  if (op === "commit") drafts[path] = "";
  selected = "";
  await refresh();
  $("footer").insertAdjacentHTML("beforeend", "<i></i>✓ " + esc(op));
}
async function click(id) {
  const n = Number(id.match(/\d+$/)?.[0]);
  if (id === "home") return home();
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
  if (!path) return;
  if (id === "refresh") return refresh();
  if (id === "find") return $("#filter input").focus();
  if (id === "more") {
    limit += 500;
    return refresh();
  }
  if (id === "work") return select("");
  if (id.startsWith("row")) return select(data.commits[n].hash);
  if (id.startsWith("ref")) {
    const k = Number(id[3]),
      { name, id: hash } = data.groups[k][n];
    const index = data.commits.findIndex((c) => c.hash === hash);
    if (index >= 0) {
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
  if (id === "commit") {
    const msg = drafts[path]?.trim();
    if (!msg) throw "Escribe un mensaje para el commit.";
    return change("commit", msg);
  }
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
  const file = op === "file" ? files[n] : data.changes[n].file;
  if (["stage", "unstage"].includes(op)) return change(op, file);
  const patch =
    op === "file"
      ? await git("patch", selected, file)
      : await git(
          op === "diff" && data.changes[n].code === "??" ? "untracked" : op,
          file,
        );
  modal(
    file,
    '<pre class="patch">' +
      patch
        .split("\n")
        .map(
          (l) =>
            '<div class="' +
            (l.startsWith("+")
              ? "add"
              : l.startsWith("-")
                ? "remove"
                : l.startsWith("@@")
                  ? "hunk"
                  : "") +
            '">' +
            esc(l) +
            "</div>",
        )
        .join("") +
      "</pre>",
  );
}
document.onclick = (e) => {
  const id = e.target.closest("button")?.dataset.id;
  if (id === "close") dialog.close();
  else if (id) task(() => click(id));
};
document.onkeydown = (e) => {
  if (dialog.open || (e.key === "Enter" && e.target.tagName !== "TEXTAREA"))
    return;
  if (e.ctrlKey && ["o", "f", "r", "Enter"].includes(e.key)) {
    e.preventDefault();
    task(() =>
      click({ o: "open", f: "find", r: "refresh", Enter: "commit" }[e.key]),
    );
  }
};
home();
