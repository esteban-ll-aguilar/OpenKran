let close;
export function closeBranchPopover(focus = false) { close?.(focus); }

function button(label, action, cls = "") {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = label;
  el.className = cls;
  el.onclick = action;
  return el;
}

function popup(anchor, label) {
  const previous = document.getElementById("branchPopover");
  const toggle = previous?.dataset.trigger === anchor.dataset.id;
  closeBranchPopover();
  if (toggle) return;
  const panel = document.createElement("div");
  panel.id = "branchPopover";
  panel.dataset.trigger = anchor.dataset.id;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", label);
  function outside(event) {
    if (!anchor.contains(event.target) && !panel.contains(event.target)) closeBranchPopover();
  }
  function escape(event) {
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      closeBranchPopover(true);
    }
  }
  const blur = () => closeBranchPopover();
  close = (restore = false) => {
    close = null;
    anchor.setAttribute("aria-expanded", "false");
    panel.remove();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", escape, true);
    window.removeEventListener("resize", blur);
    window.removeEventListener("blur", blur);
    if (restore && anchor.isConnected) anchor.focus();
  };
  anchor.setAttribute("aria-expanded", "true");
  document.body.append(panel);
  const zoom = Number(document.body.style.zoom) || 1;
  const bounds = anchor.getBoundingClientRect();
  panel.style.left = Math.max(6, Math.min(bounds.left, innerWidth - panel.offsetWidth * zoom - 6)) / zoom + "px";
  panel.style.top = (bounds.bottom + 4) / zoom + "px";
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", escape, true);
  window.addEventListener("resize", blur);
  window.addEventListener("blur", blur);
  return panel;
}

function listView(panel, refs, choose, selected, placeholder) {
  const input = document.createElement("input");
  input.placeholder = placeholder;
  input.setAttribute("aria-label", placeholder);
  const list = document.createElement("div");
  list.className = "branch-control-list";
  function draw() {
    const query = input.value.trim().toLowerCase();
    const matches = refs.filter(ref => ref.name.toLowerCase().includes(query));
    list.replaceChildren(...matches.map(ref => {
      const entry = button((selected === ref.key ? "✓  " : "") + ref.name, () => choose(ref));
      entry.dataset.branch = ref.name;
      if (selected === ref.key) entry.setAttribute("aria-current", "true");
      return entry;
    }));
    if (!matches.length) list.textContent = "No matching branches.";
  }
  input.oninput = draw;
  input.onkeydown = event => {
    if (event.key === "ArrowDown" || event.key === "Enter") {
      event.preventDefault();
      const first = list.querySelector("button");
      if (event.key === "Enter" && list.childElementCount === 1) first?.click();
      else first?.focus();
    }
  };
  list.onkeydown = event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (event.key === "ArrowUp") (event.target.previousElementSibling || input).focus();
      else event.target.nextElementSibling?.focus();
    }
  };
  panel.append(input, list);
  draw();
  input.focus();
}

export function showBranches(anchor, refs, current, change) {
  const panel = popup(anchor, "Switch branch");
  if (!panel) return;
  listView(panel, refs.map(ref => ({ ...ref, key: ref.name })), ref => {
    closeBranchPopover(true);
    if (ref.name !== current) change(ref.name);
  }, current, "Filter local branches");
}

export function showTarget(anchor, { refs, current, head, saved, save, compare, request }) {
  const panel = popup(anchor, "Merge target");
  if (!panel) return;
  panel.classList.add("merge-target");
  let version = 0;
  const choose = () => {
    ++version;
    panel.replaceChildren();
    const title = document.createElement("h3");
    title.textContent = "Set target branch · " + current;
    panel.append(title);
    listView(panel, refs, ref => { save(ref.key); render(ref); }, saved(), "Filter target branches");
    if (saved()) panel.append(button("Clear target", () => { save(""); render(null); }));
  };
  async function render(ref) {
    const token = ++version;
    panel.replaceChildren();
    const title = document.createElement("h3");
    const body = document.createElement("p");
    body.setAttribute("role", "status");
    panel.append(title, body);
    if (ref) {
      title.textContent = "Checking merge target…";
      body.textContent = current + " → " + ref.name;
      if (ref.request) panel.append(button("Open pull request to " + ref.name, () => {
        closeBranchPopover(true);
        request(ref.request);
      }));
    } else {
      title.textContent = "No merge target selected";
      body.textContent = "Choose the branch you plan to merge into.";
    }
    const settings = button("Set target branch", choose);
    panel.append(settings);
    settings.focus();
    if (!ref) return;
    try {
      const [state, ahead, behind] = (await compare(head, ref.id)).trim().split("\t");
      if (!panel.isConnected || token !== version) return;
      const messages = {
        included: "Already included in merge target",
        clean: "No conflicts detected",
        conflict: "Merge conflicts detected",
        "custom-driver": "Preview unavailable with custom merge drivers",
        unknown: "Cannot verify this merge",
      };
      title.textContent = messages[state] || messages.unknown;
      title.dataset.result = state;
      body.textContent = current + " → " + ref.name + " · " + ahead + " ahead, " + behind + " behind" +
        (ref.k === 1 ? " (last Fetch)." : ".");
    } catch {
      if (panel.isConnected && token === version) title.textContent = "Cannot verify this merge";
    }
  }
  render(refs.find(ref => ref.key === saved()));
}
