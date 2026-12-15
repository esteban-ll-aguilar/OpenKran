const repositories = new Map();
const encoder = new TextEncoder();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let context, root, body, tabs, status, kill, observer, timer;

const active = () => context?.state.tabs.find(tab => tab.id === context.state.active);
export const terminalVisible = () => !!context?.state.visible;
function toolbarButton(text, label, run) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.onclick = run;
  return button;
}

function setVisible(value) {
  context.state.visible = value;
  root.hidden = !value;
  document.querySelector('[data-id="terminal"]')?.setAttribute("aria-pressed", String(value));
}

function fit() {
  const tab = active();
  if (!tab?.opened || !root.offsetHeight || !body.clientWidth) return;
  // Fit normally uses the measured glyph. Fall back at startup if the webview
  // hasn't rendered a font cell yet, then remeasure on the next layout.
  const measured = tab.fit.proposeDimensions();
  const font = tab.term.options.fontSize;
  const dim = measured?.rows > 1 && measured?.cols > 1 ? measured : {
    rows: Math.floor((body.clientHeight - 16) / (font * 1.23)),
    cols: Math.floor((body.clientWidth - 35) / (font * .61)),
  };
  const rows = Math.max(2, Math.min(500, dim.rows));
  const cols = Math.max(2, Math.min(1000, dim.cols));
  if (tab.term.rows !== rows || tab.term.cols !== cols) tab.term.resize(cols, rows);
  tab.syncSize({ cols, rows });
}

function warn(error) { status.textContent = String(error?.message || error); }

function update(focus = false) {
  if (!context) return;
  tabs.replaceChildren();
  const { state } = context;
  for (const tab of state.tabs) {
    const button = toolbarButton(">_ " + tab.shell + (tab.done ? " · exited" : ""), tab.shell + " terminal", () => {
      state.active = tab.id;
      update(true);
    });
    button.className = "term-tab";
    button.setAttribute("aria-pressed", String(tab.id === state.active));
    tabs.append(button);
  }
  tabs.append(toolbarButton("+", "New terminal", () => create().catch(warn)));
  const tab = active();
  kill.disabled = !tab;
  if (tab) {
    if (body.firstElementChild !== tab.host) body.replaceChildren(tab.host);
    if (!tab.opened && !root.hidden) {
      tab.term.open(tab.host);
      tab.opened = true;
    }
    requestAnimationFrame(() => { fit(); if (focus && active() === tab && !root.hidden) tab.term.focus(); });
  } else body.replaceChildren();
}

async function poll() {
  timer = undefined;
  const pending = [...repositories.values()].flatMap(state => state.tabs).filter(tab => !tab.done);
  for (const tab of pending) {
    if (tab.done) continue;
    try {
      const result = await tab.io("read");
      if (tab.closed) continue;
      if (result.bytes.length)
        await new Promise(resolve => tab.term.write(Uint8Array.from(result.bytes), resolve));
      if (result.done) {
        tab.done = true;
        tab.term.options.disableStdin = true;
        tab.term.writeln("\r\n[Terminal exited]");
        if (tab.path === context?.path) update();
      }
    } catch (error) {
      if (tab.closed) continue;
      tab.done = true;
      tab.term.options.disableStdin = true;
      tab.term.writeln("\r\n[Terminal disconnected]");
      if (tab.path === context?.path) { warn(error); update(); }
    }
  }
  if ([...repositories.values()].some(state => state.tabs.some(tab => !tab.done))) schedule();
}
let reading = false;
function schedule() {
  if (timer || reading) return;
  timer = setTimeout(async () => {
    reading = true;
    try { await poll(); } finally {
      reading = false;
      if ([...repositories.values()].some(state => state.tabs.some(tab => !tab.done))) schedule();
    }
  }, 55);
}

async function create() {
  const owner = context;
  if (!owner || owner.state.opening) return;
  if (!window.Terminal || !window.FitAddon?.FitAddon) throw Error("Terminal renderer is unavailable.");
  owner.state.opening = true;
  status.textContent = "";
  let opened;
  try {
    opened = await owner.invoke("terminal_open", { path: owner.path });
    const tab = {
      ...opened, path: owner.path, host: document.createElement("div"), pending: [],
      io: (op, args = {}) => owner.invoke("terminal_io", { id: opened.id, op, ...args }),
    };
    tab.host.className = "term-host";
    tab.term = new window.Terminal({
      cursorBlink: true, scrollback: 2000, fontSize: 13, fontFamily: "monospace",
      theme: { background: "#111516", foreground: "#e6eaea" },
      linkHandler: { activate() {} },
    });
    // PTY output is not trusted to read/write the clipboard or navigate the webview.
    tab.term.parser.registerOscHandler(52, () => true);
    tab.fit = new window.FitAddon.FitAddon();
    tab.term.loadAddon(tab.fit);
    const send = async bytes => {
      if (tab.done || tab.closed) return;
      // Keep pastes local and bounded while the PTY has backpressure.
      if (tab.pending.length + bytes.length > 65536) {
        if (active() === tab) warn("Terminal input is busy; paste a smaller block.");
        return;
      }
      for (const byte of bytes) tab.pending.push(byte);
      if (tab.writing) return;
      tab.writing = true;
      try {
        while (tab.pending.length && !tab.closed && !tab.done) {
          const n = await tab.io("write", { bytes: tab.pending.slice(0, 8192) });
          if (n) tab.pending.splice(0, n);
          else await delay(20);
        }
      } catch (error) {
        tab.pending.length = 0;
        if (!tab.closed && !tab.done && active() === tab) warn(error);
      } finally { tab.writing = false; }
    };
    tab.term.onData(data => send(encoder.encode(data)));
    tab.term.onBinary(data => send(Uint8Array.from(data, c => c.charCodeAt(0))));
    tab.syncSize = ({ cols, rows }) => {
      const size = rows + "x" + cols;
      if (tab.done || tab.closed || cols < 2 || rows < 2 || tab.size === size) return;
      tab.size = size;
      tab.io("resize", { rows, cols }).catch(error => {
        if (tab.size === size) tab.size = null;
        if (!tab.done && !tab.closed && active() === tab) warn(error);
      });
    };
    tab.term.onResize(tab.syncSize);
    owner.state.tabs.push(tab);
    owner.state.active = tab.id;
    if (context === owner) update(true);
    schedule();
  } catch (error) {
    if (opened) await owner.invoke("terminal_io", { id: opened.id, op: "close" }).catch(() => {});
    throw error;
  } finally { owner.state.opening = false; }
}

async function closeTab() {
  const tab = active(), owner = context;
  if (!tab || (!tab.done && !(await owner.ask("Close terminal?", "This ends the shell and may stop commands running in it.", "Close terminal")))) return;
  await tab.io("close");
  tab.done = tab.closed = true;
  tab.term.dispose();
  owner.state.tabs = owner.state.tabs.filter(item => item !== tab);
  owner.state.active = owner.state.tabs.at(-1)?.id;
  if (context === owner) update(true);
}

function makeDock() {
  root = document.createElement("section");
  root.id = "terminalDock";
  root.setAttribute("aria-label", "Embedded terminal");
  root.hidden = true;
  root.innerHTML = '<div class="term-resize" role="separator" aria-label="Resize terminal" aria-orientation="horizontal" tabindex="0"></div><div class="term-bar"><div class="term-tabs"></div><span class="term-status" role="status"></span><div class="term-actions"></div></div><div class="term-body"></div>';
  body = root.querySelector(".term-body");
  tabs = root.querySelector(".term-tabs");
  status = root.querySelector(".term-status");
  const actions = root.querySelector(".term-actions");
  kill = toolbarButton("⌫", "Close active terminal", () => closeTab().catch(warn));
  actions.append(
    toolbarButton("⌄", "Hide terminal", () => setVisible(false)),
    kill,
    toolbarButton("×", "Hide terminal panel", () => setVisible(false)),
  );
  const handle = root.querySelector(".term-resize");
  const resize = height => {
    const safe = Math.max(130, Math.min(Math.round(height), root.parentElement.clientHeight * .72));
    root.style.height = safe + "px";
    localStorage.setItem("terminal-height", String(safe));
  };
  const saved = Number(localStorage.getItem("terminal-height"));
  if (saved >= 130) root.style.height = saved + "px";
  handle.onpointerdown = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    const y = event.clientY, h = root.offsetHeight;
    const zoom = root.getBoundingClientRect().height / h || 1;
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove = move => resize(h + (y - move.clientY) / zoom);
    handle.onlostpointercapture = () => { handle.onpointermove = null; };
  };
  handle.onkeydown = event => {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    resize(root.offsetHeight + (event.key === "ArrowUp" ? 16 : -16));
  };
  observer = new ResizeObserver(fit);
  observer.observe(body);
}

export function attachTerminal(center, path, invoke, ask) {
  if (!root) makeDock();
  if (!repositories.has(path)) repositories.set(path, { visible: false, tabs: [] });
  context = { path, state: repositories.get(path), invoke, ask };
  center.append(root);
  status.textContent = "";
  setVisible(context.state.visible);
  update();
}
export function detachTerminal() {
  root?.remove();
  context = null;
}
export async function toggleTerminal() {
  if (!context) return;
  setVisible(!context.state.visible);
  if (root.hidden) return;
  if (!active()) await create().catch(warn);
  else update(true);
}
