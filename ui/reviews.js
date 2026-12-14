const feeds = new Map();
let session;
const empty = () => ({
  open: false,
  page: 0,
  rows: [],
  search: "",
  filter: "",
  busy: false,
});
export function reviewBadge(hash, esc) {
  const pr = session?.requests.byHash?.get(hash);
  if (!pr) return "";
  const label = pr.draft
    ? "Draft"
    : pr.reviewers.length
      ? "Review requested"
      : "Open";
  return (
    '<b class="pr-badge" title="' +
    esc(pr.title) +
    '">#' +
    pr.number +
    " · " +
    label +
    "</b>"
  );
}
export function showReviews() {
  const d = document.querySelector("#reviews details");
  if (d) {
    d.open = true;
    d.scrollIntoView({ block: "nearest" });
  }
}
export function reviews({
  path,
  remotes,
  invoke,
  esc,
  icons,
  go,
  task,
  historyRows,
  closeViewer,
  detail,
  openFile,
}) {
  const root = document.querySelector("#reviews");
  if (!root) return;
  const prev = feeds.get(path);
  if (!prev || !remotes.includes(prev.remote))
    feeds.set(path, {
      remote: remotes.includes("origin") ? "origin" : remotes[0],
      requests: empty(),
      issues: empty(),
    });
  session = feeds.get(path);
  const state = session;
  const remote = state.remote;
  const call = (kind, page, number = null, part = null) =>
    invoke("reviews", { path, remote, kind, page, number, part });
  const valid = () =>
    root.isConnected && state === session && remote === state.remote;
  function inspect(kind, row) {
    closeViewer();
    const el = document.querySelector("#detail");
    const feed = state[kind];
    el.innerHTML = `<div class="review-info">
 <section><span>${esc(feed.provider)} · ${esc(remote)}</span><button data-review="dismiss" title="Back to commit">${icons.x}</button></section>
 <h2>${esc(row.title)} <small>#${row.number}</small></h2>
 <p><b>${row.draft ? "Draft" : "Open"}</b> by ${esc(row.author)} · ${new Date(row.updated).toLocaleDateString()}</p>
 ${row.source ? `<p class="route">${esc(row.source)} → ${esc(row.target)}</p>` : ""}
 ${row.reviewers.length ? "<p>Review requested · " + esc(row.reviewers.join(", ")) + "</p>" : ""}
 ${row.assignees.length ? "<p>Assigned to " + esc(row.assignees.join(", ")) + "</p>" : ""}
 <div>${row.labels.map((t) => "<span>" + esc(t) + "</span>").join("")}</div>
 <pre>${esc(row.body || "No description")}</pre>
 ${row.head ? '<button data-review="locate">' + icons["git-commit-horizontal"] + " Show " + esc(row.head.slice(0, 7)) + " in graph</button>" : ""}
 <button data-review="web">Open in ${esc(feed.provider)} ↗</button>
 <section class="review-tabs">${kind === "requests" ? '<button data-review="files">Files changed</button>' : ""}<button data-review="comments">Comments</button></section>
 <div class="discussion"></div></div>`;
    let active = "",
      entries = [],
      page = 0;
    const box = el.querySelector(".discussion");
    async function fetchPart(part, more) {
      if (!more) {
        active = part;
        entries = [];
        page = 0;
        closeViewer();
      }
      let result;
      try {
        result = await call(kind, page + 1, row.number, part);
      } catch (e) {
        if (!box.isConnected) return;
        const info = document.createElement("p");
        info.setAttribute("role", "alert");
        info.textContent =
          String(e) +
          (String(e).includes("401")
            ? " · Start OpenKran with " +
              (feed.provider === "GitLab" ? "GITLAB_TOKEN" : "GH_TOKEN") +
              " for private API access."
            : "");
        box.append(info);
        return;
      }
      if (!box.isConnected || !valid()) return;
      entries.push(...result.rows);
      page++;
      box.innerHTML =
        (entries
          .map((item, i) =>
            part === "files"
              ? '<button data-review="file" data-index="' +
                i +
                '" title="' +
                esc(item.file) +
                '">' +
                icons["file-code-2"] +
                "<span>" +
                esc(item.file) +
                "</span></button>"
              : "<section><b>" +
                esc(item.author) +
                "</b><small>" +
                new Date(item.date).toLocaleDateString() +
                "</small></section><pre>" +
                esc(item.body) +
                "</pre>",
          )
          .join("") || "<p>No results</p>") +
        (result.more ? '<button data-review="more">Load more</button>' : "");
    }
    el.firstChild.onclick = (e) => {
      const id = e.target.closest("button")?.dataset.review;
      if (!id) return;
      e.stopPropagation();
      if (id === "files" || id === "comments" || id === "more")
        return task(() =>
          fetchPart(id === "more" ? active : id, id === "more"),
        );
      if (id === "file") {
        const item = entries[Number(e.target.closest("button").dataset.index)];
        return task(() =>
          openFile(
            item.file,
            "remote",
            item.patch ||
              "This file has no text diff available from the provider.",
          ),
        );
      }
      task(() => {
        if (id === "web") return call(kind, 1, row.number);
        closeViewer();
        return id === "locate" ? go(row.head) : detail();
      });
    };
  }
  async function load(kind, more = false) {
    const f = state[kind];
    if (!remote || f.busy) return;
    f.busy = true;
    f.error = "";
    draw();
    const page = more ? f.page + 1 : 1;
    try {
      const result = await call(kind, page);
      if (!valid() || state[kind] !== f) return;
      const rows = more ? [...f.rows, ...result.rows] : result.rows;
      Object.assign(f, result, {
        page,
        rows: [...new Map(rows.map((r) => [r.number, r])).values()],
      });
      f.byHash = new Map(f.rows.filter((r) => r.head).map((r) => [r.head, r]));
      historyRows();
    } catch (e) {
      f.error = String(e);
    } finally {
      f.busy = false;
      if (valid()) draw();
    }
  }
  function draw() {
    const focus = root.contains(document.activeElement)
      ? document.activeElement
      : null;
    const start = focus?.selectionStart;
    root.innerHTML = ["requests", "issues"]
      .map((kind) => {
        const f = state[kind];
        const pulls = kind === "requests";
        const title = pulls
          ? f.provider === "GitLab"
            ? "Merge requests"
            : "Pull requests"
          : "Issues";
        const q = f.search.trim().toLowerCase();
        const rows = f.rows.filter(
          (r) =>
            [
              r.title,
              "#" + r.number,
              r.author,
              r.source,
              ...r.assignees,
              ...r.reviewers,
              ...r.labels,
            ]
              .join(" ")
              .toLowerCase()
              .includes(q) &&
            (!f.filter || r[f.filter].length),
        );
        return `<details data-kind="${kind}" ${f.open ? "open" : ""}>
 <summary>${icons[pulls ? "git-pull-request" : "circle-dot"]}${title.toUpperCase()}<small>${f.page ? rows.length + (f.more ? "+" : "") : ""}</small></summary>
 ${
   remote
     ? `<section><select aria-label="Remote">${remotes.map((name) => "<option " + (name === remote ? "selected" : "") + ">" + esc(name) + "</option>").join("")}</select>
 <button data-act="reload" title="Load ${title}">${icons["refresh-cw"]}</button><button data-act="new" title="New on provider">${icons.plus}</button></section>
 ${f.error ? '<p role="alert">' + esc(f.error) + "</p>" : ""}
 ${
   f.busy
     ? "<p>Loading…</p>"
     : !f.page
       ? '<button data-act="reload" class="fetch-review">Load ' +
         title.toLowerCase() +
         "</button>"
       : `
 <input data-query="${kind}" placeholder="Search ${title.toLowerCase()}" value="${esc(f.search)}">
 <section>${["", "assignees", ...(pulls ? ["reviewers"] : [])].map((k) => '<button data-filter="' + k + '" class="' + (k === f.filter ? "active" : "") + '">' + (k === "assignees" ? "Assigned" : k ? "In review" : "All") + "</button>").join("")}</section>
 ${rows.map((r) => '<button class="wide" data-number="' + r.number + '" title="' + esc(r.title) + '"><small>#' + r.number + "</small><span>" + esc(r.title) + "</span></button>").join("") || "<p>No matching results</p>"}
 ${f.more ? '<button data-act="more">Load more</button>' : ""}
 <p>${esc(f.project)} · ${f.authenticated ? "Authenticated" : "Public"}</p>`
 }`
     : '<button data-id="remote">Add remote</button>'
 }
 </details>`;
      })
      .join("");
    for (const d of root.querySelectorAll("details")) {
      const kind = d.dataset.kind;
      const f = state[kind];
      d.ontoggle = () => {
        if (d.isConnected) f.open = d.open;
      };
      d.oninput = (e) => {
        if (e.target.matches("input")) {
          f.search = e.target.value;
          draw();
        }
      };
      d.onchange = (e) => {
        if (e.target.matches("select")) {
          state.remote = e.target.value;
          state.requests = empty();
          state.issues = empty();
          state[kind].open = true;
          task(async () => {
            await detail();
            reviews({
              path,
              remotes,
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
            historyRows();
          });
        }
      };
      d.onclick = (e) => {
        const b = e.target.closest("button");
        if (!b || b.dataset.id) return;
        e.stopPropagation();
        const { act, number, filter } = b.dataset;
        if (number)
          return task(() =>
            inspect(
              kind,
              f.rows.find((r) => String(r.number) === number),
            ),
          );
        if (filter !== undefined) {
          f.filter = filter;
          draw();
          return;
        }
        if (act === "new") return task(() => call(kind, 1, 0));
        if (act) load(kind, act === "more");
      };
    }
    if (focus?.dataset.query) {
      const input = root.querySelector(
        '[data-query="' + focus.dataset.query + '"]',
      );
      input?.focus();
      input?.setSelectionRange(start, start);
    }
  }
  draw();
}
