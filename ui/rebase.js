const actions = {
  pick: "Pick",
  reword: "Reword",
  squash: "Squash",
  drop: "Drop",
};
export function readPlan(raw) {
  const fields = raw.split("\0"),
    rows = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const id = fields[i].trim();
    if (!/^[a-f0-9]{40,64}$/.test(id))
      throw Error("Unexpected revision in plan");
    rows.push({
      id,
      author: fields[i + 1],
      message: fields[i + 2].trimEnd(),
      action: "pick",
    });
  }
  return rows;
}
export function validate(rows) {
  let kept = 0;
  for (const r of rows) {
    if (r.action === "squash" && !kept)
      return "Squash needs a preceding commit.";
    if (r.action === "reword" && !r.message.trim())
      return "Enter a commit message.";
    if (["pick", "reword"].includes(r.action)) kept++;
  }
  return kept ? "" : "Keep at least one commit.";
}
export async function interactiveRebase({
  hash,
  title,
  data,
  git,
  change,
  esc,
  icons,
  ask,
}) {
  const args = [hash, data.head, data.branch];
  const original = readPlan(await git("plan", ...args));
  const editor = document.createElement("dialog");
  editor.id = "rebase";
  editor.setAttribute("aria-label", "Interactive Rebase");
  editor.innerHTML = `<header>${icons["git-branch"]}<strong>Interactive Rebase</strong><button data-rb="cancel" title="Cancel">${icons.x}</button></header>
 <div class="rb-target">Rebase <b>${esc(data.branch)}</b> onto <b>${esc(title)}</b> <code>${hash.slice(0, 8)}</code></div>
 <div class="rb-list"></div>
 <div class="rb-edit" hidden><label>Commit summary<input aria-label="Commit summary"></label><label>Description<textarea aria-label="Description" rows="4"></textarea></label><section><button data-rb="back">Cancel</button><button class="primary" data-rb="save">Save message</button></section></div>
 <div class="rb-footer"><button data-rb="reset">${icons["rotate-ccw"]} Reset</button><span role="status"></span><button data-rb="cancel">Cancel</button><button data-rb="start" class="primary">Start Rebase</button></div>`;
  document.body.append(editor);
  const q = (sel) => editor.querySelector(sel);
  const list = q(".rb-list"),
    edit = q(".rb-edit"),
    summary = q("input"),
    description = q("textarea");
  let rows = structuredClone(original),
    index = 0,
    drag = null,
    previous;
  function draw(focus = true) {
    list.innerHTML = rows
      .map(
        (
          r,
          i,
        ) => `<div class="rb-row ${r.action}" data-index="${i}" tabindex="0" draggable="true" aria-selected="${index === i}">
    <div class="rb-grip" title="Drag to reorder">⠿</div>
    <select aria-label="Action for ${r.id.slice(0, 8)}">${Object.entries(
      actions,
    )
      .map(
        ([key, label]) =>
          '<option value="' +
          key +
          '" ' +
          (key === r.action ? "selected" : "") +
          ">" +
          label +
          "</option>",
      )
      .join("")}</select>
    <code>${r.id.slice(0, 8)}</code>
    <span class="subject" title="${esc(r.message)}">${esc(r.message.split("\n")[0])}</span>
    <small>${esc(r.author)}</small>
    <button data-rb="edit" title="Reword">${icons.pencil}</button>
    <button data-rb="up" title="Move up" ${i ? "" : "disabled"}>↑</button>
    <button data-rb="down" title="Move down" ${i + 1 === rows.length ? "disabled" : ""}>↓</button></div>`,
      )
      .join("");
    const error = validate(rows);
    q("[role=status]").textContent =
      error || rows.length + " commits · Oldest first · P / R / S / D";
    q("[data-rb=start]").disabled = !!error;
    if (focus) list.children[index]?.focus();
  }
  function move(to) {
    if (to < 0 || to >= rows.length || to === index) return;
    rows.splice(to, 0, rows.splice(index, 1)[0]);
    index = to;
    draw();
  }
  function action(name) {
    const r = rows[index];
    if (name === "reword") {
      previous = r.action;
      summary.value = r.message.split("\n")[0];
      description.value = r.message.split("\n").slice(1).join("\n").trimStart();
      list.inert = true;
      q(".rb-footer").inert = true;
      edit.hidden = false;
      summary.focus();
      summary.select();
    } else {
      r.action = name;
      r.message = original.find((o) => o.id === r.id).message;
      draw();
    }
  }
  function finishEdit(save) {
    if (save && !summary.value.trim()) {
      summary.focus();
      return;
    }
    if (save) {
      rows[index].action = "reword";
      rows[index].message =
        summary.value.trim() +
        (description.value.trim() ? "\n\n" + description.value.trim() : "");
    } else rows[index].action = previous;
    edit.hidden = true;
    list.inert = false;
    q(".rb-footer").inert = false;
    draw();
  }
  function locate(e) {
    return e.target.closest(".rb-row");
  }
  list.onfocusin = (e) => {
    const row = locate(e);
    if (!row) return;
    list.children[index]?.setAttribute("aria-selected", "false");
    index = Number(row.dataset.index);
    row.setAttribute("aria-selected", "true");
  };
  list.onchange = (e) => {
    index = Number(locate(e).dataset.index);
    action(e.target.value);
  };
  list.ondragstart = (e) => {
    drag = Number(locate(e).dataset.index);
    e.dataTransfer.setData("text/plain", rows[drag].id);
    e.dataTransfer.effectAllowed = "move";
  };
  list.ondragover = (e) => {
    if (drag !== null) e.preventDefault();
  };
  list.ondrop = (e) => {
    e.preventDefault();
    if (drag !== null && locate(e)) {
      index = drag;
      move(Number(locate(e).dataset.index));
    }
    drag = null;
  };
  list.ondragend = () => (drag = null);
  editor.oncancel = (e) => {
    if (!edit.hidden) {
      e.preventDefault();
      finishEdit(false);
    }
  };
  editor.onkeydown = (e) => {
    e.stopPropagation();
    if (!edit.hidden || e.target.tagName === "SELECT" || e.ctrlKey || e.metaKey)
      return;
    const row = locate(e);
    if (row) index = Number(row.dataset.index);
    const key = e.key.toLowerCase();
    const cmd = Object.keys(actions).find((k) => k[0] === key);
    if (cmd) {
      e.preventDefault();
      action(cmd);
    }
    if (["arrowup", "arrowdown"].includes(key)) {
      e.preventDefault();
      const next = index + (key === "arrowup" ? -1 : 1);
      if (e.altKey) move(next);
      else list.children[next]?.focus();
    }
  };
  editor.onclick = (e) => {
    e.stopPropagation();
    const row = locate(e);
    if (row) index = Number(row.dataset.index);
    switch (e.target.closest("button")?.dataset.rb) {
      case "up":
        move(index - 1);
        break;
      case "down":
        move(index + 1);
        break;
      case "edit":
        action("reword");
        break;
      case "save":
        finishEdit(true);
        break;
      case "back":
        finishEdit(false);
        break;
      case "reset":
        rows = structuredClone(original);
        index = 0;
        draw();
        break;
      case "cancel":
        editor.close("cancel");
        break;
      case "start":
        editor.close("start");
        break;
    }
  };
  draw(false);
  try {
    while (true) {
      editor.returnValue = "";
      editor.showModal();
      list.children[index]?.focus();
      await new Promise((r) => (editor.onclose = r));
      if (editor.returnValue !== "start") return;
      const drops = rows.filter((r) => r.action === "drop").length;
      const kept = rows.filter((r) =>
        ["pick", "reword"].includes(r.action),
      ).length;
      if (
        await ask(
          "Rewrite " + data.branch + "?",
          rows.length +
            " → " +
            kept +
            " commits. " +
            drops +
            " dropped. Base " +
            hash.slice(0, 8) +
            ". Local commit IDs may change. No push will be made.",
          "Start Rebase",
        )
      )
        break;
    }
  } finally {
    editor.remove();
  }
  await change(
    "replay",
    ...args,
    ...rows.flatMap((r) => [
      r.action,
      r.id,
      r.action === "reword" ? r.message : "",
    ]),
  );
}
