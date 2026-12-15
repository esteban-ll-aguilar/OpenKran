const modes = [
  ["ff-only", "Pull (fast-forward only)", "Update only if no merge or rebase is needed."],
  ["merge", "Pull (fast-forward if possible)", "If both branches have new commits, Git creates a merge commit."],
  ["rebase", "Pull (rebase)", "Replay your local commits on top of the remote. Replayed commits get new IDs."],
];

export function pullActions({ canPull, hasRemotes, pull, fetchAll }) {
  return [
    { id: "fetch-all", label: "Fetch All", detail: "Update remote references without changing your working files.",
      enabled: hasRemotes, run: fetchAll },
    ...[modes[1], modes[0], modes[2]].map(([id, label, detail]) => ({
      id, label, detail, enabled: canPull, run: () => pull(id, label, detail),
    })),
  ];
}

let close;
export function closePullMenu() { close?.(); }
export function showPullMenu(anchor, actions, selected, choose) {
  if (close) return close(true);
  const panel = document.createElement("div");
  panel.id = "pullOptions";
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", "Pull options");
  const intro = document.createElement("p");
  intro.textContent = "Choose what the main Pull button does.";
  panel.append(intro);
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", String(action.id === selected));
    button.setAttribute("aria-label", action.label);
    button.textContent = action.label;
    button.title = action.detail;
    button.onclick = () => { close(true); choose(action.id); };
    panel.append(button);
  }
  function outside(e) {
    if (!panel.contains(e.target) && !anchor.contains(e.target)) close();
  }
  function key(e) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === "Tab") { close(true); return; }
    const items = [...panel.querySelectorAll("button:enabled")];
    const i = items.indexOf(document.activeElement);
    const target = {
      ArrowDown: items[(i + 1) % items.length],
      ArrowUp: items[(i - 1 + items.length) % items.length],
      Home: items[0], End: items.at(-1),
    }[e.key];
    if (target) { e.preventDefault(); target.focus(); }
  }
  const onBlur = () => close();
  close = (focus = false) => {
    close = null;
    panel.remove();
    anchor.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", key, true);
    window.removeEventListener("resize", onBlur);
    window.removeEventListener("blur", onBlur);
    if (focus && anchor.isConnected) anchor.focus();
  };
  anchor.setAttribute("aria-expanded", "true");
  document.body.append(panel);
  const zoom = Number(document.body.style.zoom) || 1;
  const bounds = anchor.closest(".pull-split").getBoundingClientRect();
  const w = panel.getBoundingClientRect().width;
  panel.style.left = Math.max(6, Math.min(bounds.left, innerWidth - w - 6)) / zoom + "px";
  panel.style.top = (bounds.bottom + 4) / zoom + "px";
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", key, true);
  window.addEventListener("resize", onBlur);
  window.addEventListener("blur", onBlur);
  (panel.querySelector('[aria-checked="true"]') || panel.querySelector("button"))?.focus();
}
