let dismiss;

async function copy(value) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const field = document.createElement("textarea");
    field.style.position = "fixed";
    document.body.append(field);
    try {
      field.value = value;
      field.select();
      if (!document.execCommand("copy")) throw Error("Clipboard unavailable");
    } finally {
      field.remove();
    }
  }
}

function link(raw, ref, isBranch) {
  const address = raw
    .trim()
    .replace(/^([^@/:]+@)?([^/:]+):(?=[^/])/, "ssh://$1$2/");
  const url = new URL(address);
  if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol))
    throw Error("Remote has no web URL");
  const base =
    (url.protocol === "http:" ? "http://" : "https://") +
    (url.protocol === "ssh:" ? url.hostname : url.host) +
    url.pathname.replace(/\/?$/, "").replace(/\.git$/, "");
  const route = url.hostname.includes("bitbucket")
    ? isBranch
      ? "branch"
      : "commits"
    : (url.hostname.includes("gitlab") ? "-/" : "") +
      (isBranch ? "tree" : "commit");
  return (
    base + "/" + route + "/" + ref.split("/").map(encodeURIComponent).join("/")
  );
}

export function showMenu({
  x,
  y,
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
  rebase,
}) {
  dismiss?.();
  x = Number.isFinite(x) ? x : 12;
  y = Number.isFinite(y) ? y : 12;
  const root = document.createElement("div");
  root.id = "contextMenu";
  root.setAttribute("role", "menu");
  root.setAttribute("aria-label", branch || hash);
  const current = data.branch,
    head = data.head,
    short = hash.slice(0, 8);
  const destination = current || "detached HEAD";
  const title = branch || short;
  const mutate = (op, ...args) =>
    change("m:" + op, hash, branch, head, current, ...args);
  const confirm = async (label, detail, op, ...args) => {
    if (await ask(label, detail, "Continue")) await mutate(op, ...args);
  };
  let child, opener, hoverTimer;
  const flies = new Map();
  const zoomFactor = () => Number(document.body.style.zoom) || 1;
  function closeChild(focus = false) {
    clearTimeout(hoverTimer);
    child?.remove();
    opener?.setAttribute("aria-expanded", "false");
    if (focus) opener?.focus({ preventScroll: true });
    child = opener = null;
  }
  function placeChild() {
    if (!child || !opener) return;
    const bounds = opener.getBoundingClientRect(), parent = root.getBoundingClientRect();
    if (bounds.bottom <= parent.top || bounds.top >= parent.bottom) return closeChild();
    const s = zoomFactor(), rect = child.getBoundingClientRect();
    const right = parent.right - 1;
    const left = parent.left - rect.width + 1;
    const x = right + rect.width <= innerWidth - 6 ? right : left;
    child.style.left = Math.max(6, Math.min(x, innerWidth - rect.width - 6)) / s + "px";
    child.style.top = Math.max(6, Math.min(bounds.top, innerHeight - rect.height - 6)) / s + "px";
  }
  function openChild(button, focus = false) {
    clearTimeout(hoverTimer);
    const panel = flies.get(button);
    if (!panel) return;
    if (button !== opener) {
      closeChild();
      opener = button;
      child = panel;
      opener.setAttribute("aria-expanded", "true");
      document.body.append(child);
      placeChild();
    }
    if (focus) child.querySelector("button:enabled")?.focus({ preventScroll: true });
  }
  const close = () => {
    closeChild();
    root.remove();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", keys, true);
    window.removeEventListener("resize", close);
    window.removeEventListener("blur", close);
    dismiss = null;
  };
  dismiss = close;
  const outside = (event) => {
    if (!root.contains(event.target) && !child?.contains(event.target)) close();
  };
  const keys = (event) => {
    const active = document.activeElement;
    const inside = child?.contains(active);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (child) closeChild(true);
      else close();
      return;
    }
    if (event.key === "Tab") { close(); return; }
    if (event.key === "ArrowLeft" && child) { event.preventDefault(); closeChild(true); return; }
    if (event.key === "ArrowRight" && flies.has(active)) { event.preventDefault(); openChild(active, true); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      if (event.ctrlKey || event.metaKey) close();
      return;
    }
    event.preventDefault();
    const items = [...(inside ? child : root).querySelectorAll(":scope > button:enabled")];
    if (!items.length) return;
    const i = items.indexOf(active);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
      (i + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
    if (!inside && items[next] !== opener) closeChild();
    items[next].focus();
  };
  function item(label, run, enabled = true, parent = root) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.setAttribute("aria-label", label);
    b.textContent = b.title = label;
    b.disabled = !enabled;
    b.onclick = () => { close(); task(run); };
    if (parent === root) b.onpointerenter = () => {
      if (flies.has(b)) openChild(b);
      else if (child) {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(closeChild, 130);
      }
    };
    parent.append(b);
    return b;
  }
  function options(label, choices, singleLabel = "") {
    if (choices.length === 1 && singleLabel) return item(singleLabel, choices[0][1]);
    const b = item(label);
    const panel = document.createElement("div");
    panel.className = "context-submenu";
    panel.id = "subOptions" + flies.size;
    panel.setAttribute("role", "menu");
    panel.setAttribute("aria-label", label);
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-controls", panel.id);
    b.setAttribute("aria-expanded", "false");
    b.onclick = () => openChild(b, true);
    for (const [text, fn, enabled = true] of choices) item(text, fn, enabled, panel);
    panel.onpointerenter = () => clearTimeout(hoverTimer);
    panel.oncontextmenu = (event) => { event.preventDefault(); event.stopPropagation(); };
    flies.set(b, panel);
  }
  root.addEventListener("scroll", placeChild);
  const line = () => root.append(document.createElement("hr"));
  const remotes = data.remotes;
  const preferred = remotes.includes("origin") ? "origin" : remotes[0];
  const tracking = data.groups[1].filter((r) => !r.name.endsWith("/HEAD"));
  const matches = remotes.filter((r) =>
    tracking.some((t) => t.name === r + "/" + branch && t.id === hash),
  );
  if (branch) {
    item(
      "Pull (fast-forward only)",
      () => confirm("Pull", "Update " + branch + " from its upstream.", "pull"),
      branch === current,
    );
    item(
      "Push",
      async () => {
        const name = await ask(
          "Push " + branch,
          "Publish to the same branch name and set upstream. Remote: " +
            remotes.join(", "),
          "Push",
          matches[0] || preferred,
        );
        if (name) await mutate("push", name);
      },
      !!preferred,
    );
    item(
      "Set Upstream",
      async () => {
        const target = await ask(
          "Set Upstream · " + branch,
          tracking.map((r) => r.name).join(", "),
          "Set Upstream",
          (matches[0] || preferred) + "/" + branch,
        );
        if (target) await mutate("upstream", target);
      },
      !!tracking.length,
    );
    line();
  }
  const sources = branch && branch !== current;
  const localChoices = data.groups[0].filter(ref => ref.id === hash && ref.name !== current);
  const pickedLocal = data.groups[0].find(ref => ref.name === branch);
  const remoteChoices = tracking.filter(ref => ref.id === hash ||
    "refs/remotes/" + ref.name === pickedLocal?.upstream);
  const remoteLocalName = (ref) => {
    const remote = remotes.filter(r => ref.name.startsWith(r + "/")).sort((a, b) => b.length - a.length)[0];
    const base = remote ? ref.name.slice(remote.length + 1) : ref.name;
    return data.groups[0].some(r => r.name === base) ? base + "-tracking" : base;
  };
  const remoteCheckout = ref => async () => {
    const name = await ask("Checkout " + ref.name,
      "Create a local tracking branch. Existing branches are not moved.", "Checkout", remoteLocalName(ref));
    if (name) await mutate("checkoutRemote", ref.name, ref.id, name);
  };
  const checkout = [
    ...localChoices.map(({name}) => [name, () => change("m:checkout", hash, name, head, current)]),
    ...remoteChoices.map(ref => [ref.name, remoteCheckout(ref)]),
    ["This commit (detached HEAD)", () => confirm("Checkout", "Detach HEAD at " + short + "?", "detach")],
  ];
  options("Checkout", checkout, "Checkout this commit");
  if (current && hash !== head)
    item("Interactive Rebase " + current + " onto " + title, () =>
      rebase(hash, title),
    );
  if (current && hash !== head)
    item("Rebase " + current + " onto " + title, () =>
      confirm(
        "Rebase " + current,
        "Replay local commits on " + short + ". This rewrites their IDs.",
        "rebase",
      ),
    );
  if (sources)
    item("Merge " + branch + " into " + destination, () =>
      confirm("Merge", title + " → " + destination, "merge"),
    );
  line();
  const worktree = async (name = "") => {
    const folder = await invoke("folder");
    if (folder && await ask("Create worktree", (name || "Detached " + short) + " → " + folder, "Create")) {
      await change("m:worktree", hash, name, head, current, folder, name ? "branch" : "detach");
    }
  };
  const remoteTree = ref => async () => {
    const folder = await invoke("folder");
    if (!folder) return;
    const name = await ask("Worktree from " + ref.name,
      "Create a new local tracking branch in " + folder, "Create", remoteLocalName(ref));
    if (name) await mutate("worktreeRemote", folder, ref.name, ref.id, name);
  };
  options("Create worktree from", [
    ...localChoices.map(({name}) => [name, () => worktree(name)]),
    ...remoteChoices.map(ref => [ref.name, remoteTree(ref)]),
    ["This commit (detached HEAD)", () => worktree()],
  ], "Create worktree from this commit");
  line();
  item("Create branch here", async () => {
    const name = await ask(
      "Create and checkout branch",
      "Branch name at " + short,
      "Create",
      "",
    );
    if (name) await mutate("create", name);
  });
  if (current)
    options(
      "Reset " + current + " to this commit",
      [
        ["Soft · keep index and working files", () =>
          confirm("Reset " + current, head.slice(0, 8) + " → " + short + ". Staged and unstaged changes stay intact.", "reset", "soft")],
        ["Mixed · reset index, keep working files", () =>
          confirm("Reset " + current, head.slice(0, 8) + " → " + short + ". Changes will be unstaged.", "reset", "mixed")],
        ["Hard · discard tracked changes", async () => {
          const stamp = await git("watch");
          if ((await ask("Hard reset " + current + "?",
            "Move to " + short + " and discard staged and unstaged tracked changes. Type " + current + " to confirm.",
            "Discard tracked changes", "")) !== current) return;
          if (stamp !== await git("watch")) throw Error("Repository changed. Reopen the menu.");
          await mutate("reset", "hard", current);
        }],
      ],
    );
  const tip = hash === head && !!current;
  item(
    "Edit commit message",
    async () => {
      const message = await git("m:message", hash);
      if (
        await modal(
          "Rewrite local commit " + short,
          '<textarea id="menuMessage" required autofocus rows="7">' +
            esc(message.trimEnd()) +
            "</textarea>",
          "Rewrite commit",
        )
      ) {
        const next = document.getElementById("menuMessage").value.trim();
        if (next && next !== message.trim()) await mutate("reword", next);
      }
    },
    tip,
  );
  const target =
    short + " on " + destination + ". Merge commits use the first parent.";
  item("Revert commit", () => confirm("Revert commit", target, "revert"));
  item(
    "Cherry-pick commit",
    () => confirm("Cherry-pick commit", target, "cherry"),
    hash !== head,
  );
  item(
    "Drop commit",
    () =>
      confirm(
        "Drop commit",
        "Move " +
          current +
          " to the parent of " +
          short +
          " and keep changes staged.",
        "drop",
      ),
    tip,
  );
  line();
  item("Apply patch", async () => {
    const file = await invoke("choose_patch");
    if (file)
      await confirm(
        "Apply patch to " + destination,
        file + " · Changes remain unstaged.",
        "apply",
        file,
      );
  });
  if (branch) {
    item("Rename " + branch, async () => {
      const name = await ask(
        "Rename " + branch,
        "New local branch name",
        "Rename",
        branch,
      );
      if (name && name !== branch) await mutate("rename", name);
    });
    const remove = (label, ...args) =>
      confirm(
        label,
        "Delete " +
          label.slice(7) +
          " at " +
          short +
          "? Remote deletion affects everyone.",
        ...args,
      );
    item(
      "Delete " + branch,
      () =>
        confirm(
          "Delete " + branch,
          "Delete local branch at " + short + "?",
          "delete",
        ),
      branch !== current,
    );
    for (const name of matches) {
      const remote = name + "/" + branch;
      item("Delete " + remote, () =>
        remove("Delete " + remote, "deleteRemote", name),
      );
      item(
        "Delete " + branch + " and " + remote,
        () => remove("Delete " + branch + " and " + remote, "deleteBoth", name),
        branch !== current,
      );
    }
  }
  line();
  if (branch) item("Copy branch name", () => copy(branch));
  item("Copy commit sha", () => copy(hash));
  for (const name of remotes) {
    const web = async (isBranch) =>
      copy(link(await git("m:url", name), isBranch ? branch : hash, isBranch));
    if (branch && tracking.some((t) => t.name === name + "/" + branch))
      item("Copy link to branch: " + name + "/" + branch, () => web(true));
    item("Copy link to this commit on remote: " + name, () => web(false));
  }
  item("Create patch from commit", async () => {
    const saved = await invoke("export_patch", { path, hash });
    if (saved) await modal("Patch saved", "<p>" + esc(saved) + "</p>");
  });
  item("Preview and copy patch", async () => {
    const patch = await git("m:patch", hash);
    if (!patch) throw Error("This commit has no changes.");
    if (
      await modal(
        "Patch · " + short,
        '<pre class="patch">' + esc(patch) + "</pre>",
        "Copy patch",
      )
    )
      await copy(patch);
  });
  if (branch) {
    line();
    const refs = data.groups[0].filter(ref => ref.id === hash);
    options("Pin to Left", refs.map(ref => [ref.name, () => pin(ref.name)]), "Pin to Left");
    options("Solo", refs.map(ref => [ref.name, () => solo(ref.name)]), "Solo");
  }
  line();
  for (const annotated of [false, true]) {
    const label = annotated ? "Create annotated tag here" : "Create tag here";
    item(label, async () => {
      const name = await ask(
        label,
        "Tag name at " + short,
        annotated ? "Next" : "Create",
        "",
      );
      if (!name) return;
      if (!annotated) return mutate("tag", name);
      const msg = await ask(name, "Annotation", "Create", "");
      if (msg) await mutate("annotate", name, msg);
    });
  }
  item("View commit " + short, () => go(hash));
  root.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };
  document.body.append(root);
  const scale = Number(document.body.style.zoom) || 1;
  const top = Math.min(y, Math.max(6, innerHeight - 350));
  root.style.maxHeight = (innerHeight - top - 6) / scale + "px";
  root.style.width = Math.min(512, innerWidth - 12) / scale + "px";
  root.style.fontSize = (innerWidth > 1800 ? 20 : 15) / scale + "px";
  root.style.maxWidth = (innerWidth - 12) / scale + "px";
  const rect = root.getBoundingClientRect();
  root.style.left =
    Math.max(6, Math.min(x, innerWidth - rect.width - 6)) / scale + "px";
  root.style.top =
    Math.max(6, Math.min(y, innerHeight - rect.height - 6)) / scale + "px";
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", keys, true);
  window.addEventListener("resize", close);
  window.addEventListener("blur", close);
  root.querySelector("button:enabled")?.focus({ preventScroll: true });
}
