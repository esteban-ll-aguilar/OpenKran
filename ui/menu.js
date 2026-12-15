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
  const close = () => {
    root.remove();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", keys, true);
    window.removeEventListener("resize", close);
    window.removeEventListener("blur", close);
    dismiss = null;
  };
  dismiss = close;
  const outside = (e) => {
    if (!root.contains(e.target)) close();
  };
  const keys = (e) => {
    if (e.key === "Escape" || e.key === "Tab") {
      close();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      if (e.ctrlKey || e.metaKey) close();
      return;
    }
    e.preventDefault();
    const items = [...root.querySelectorAll("button:enabled")].filter(
      (b) => b.offsetHeight,
    );
    const i = items.indexOf(document.activeElement);
    items[
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : (i + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length
    ].focus();
  };
  function item(label, run, enabled = true, parent = root) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.textContent = b.title = label;
    b.disabled = !enabled;
    b.onclick = () => {
      close();
      task(run);
    };
    parent.append(b);
    return b;
  }
  function options(label, choices) {
    const b = item(label);
    const panel = document.createElement("div");
    panel.hidden = true;
    b.setAttribute("aria-expanded", "false");
    b.onclick = () => {
      panel.hidden = !panel.hidden;
      b.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) panel.scrollIntoView({ block: "nearest" });
    };
    root.append(panel);
    for (const [text, fn] of choices) item(text, fn, true, panel);
  }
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
  const checkout = [
    [
      "Detached HEAD · " + short,
      () => confirm("Checkout", "Detach HEAD at " + short + "?", "detach"),
    ],
  ];
  if (sources)
    checkout.unshift([
      branch,
      () => confirm("Checkout", "Switch to " + branch + "?", "checkout"),
    ]);
  options("Checkout", checkout);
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
    item("Merge " + branch + " into " + destination, () => mutate("merge"));
  line();
  const worktree = async (source) => {
    const folder = await invoke("folder");
    if (folder)
      await confirm(
        "Create worktree",
        (source === "branch" ? branch : "Detached " + short) + " → " + folder,
        "worktree",
        folder,
        source,
      );
  };
  const trees = [["Detached HEAD · " + short, () => worktree("detach")]];
  if (sources) trees.unshift([branch, () => worktree("branch")]);
  options("Create worktree from", trees);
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
      ["soft", "mixed"].map((mode) => {
        const label =
          mode === "soft"
            ? "Soft · keep changes staged"
            : "Mixed · unstage changes";
        return [
          label,
          () =>
            confirm(
              "Reset " + current,
              head.slice(0, 8) +
                " → " +
                short +
                ". " +
                label +
                ". Files stay intact.",
              "reset",
              mode,
            ),
        ];
      }),
    );
  const tip = hash === head && !!current;
  const editMessage = item(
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
    false,
  );
  const target =
    short + " on " + destination + ". Merge commits use the first parent.";
  item("Revert commit", () => confirm("Revert commit", target, "revert"));
  item(
    "Cherry-pick commit",
    () => confirm("Cherry-pick commit", target, "cherry"),
    hash !== head,
  );
  const dropCommit = item(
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
    false,
  );
  const oneParent = data.commits.find(commit => commit.hash === hash)?.parents.length === 1;
  if (!tip) {
    dropCommit.title = editMessage.title = "Only the current branch tip can be rewritten here.";
  } else if (data.operation) {
    dropCommit.title = editMessage.title = "Finish the current Git operation first.";
  } else {
    const note = document.createElement("p");
    note.className = "menu-rewrite-note";
    note.setAttribute("role", "status");
    note.hidden = true;
    root.append(note);
    dropCommit.title = editMessage.title = "Checking whether this commit is published…";
    git("m:contains-remote", hash).then(result => {
      if (!root.isConnected) return;
      if (result.trim() === "false") {
        editMessage.disabled = false;
        editMessage.title = "Edit commit message";
        dropCommit.disabled = !oneParent;
        dropCommit.title = oneParent ? "Drop commit" : "Drop needs a commit with exactly one parent. Use Revert instead.";
      } else {
        note.hidden = false;
        note.textContent = "Published commit. Use Revert to undo its changes without rewriting history.";
        dropCommit.title = editMessage.title = note.textContent;
      }
    }).catch(() => {
      if (!root.isConnected) return;
      note.hidden = false;
      note.textContent = "Could not verify if this commit is published. Refresh before rewriting it.";
      dropCommit.title = editMessage.title = note.textContent;
    });
  }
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
    item("Pin to Left", () => pin(branch));
    item("Solo", () => solo(branch));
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
  root.querySelector("button:enabled").focus({ preventScroll: true });
}
