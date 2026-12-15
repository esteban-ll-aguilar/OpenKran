// Run from the project root after npm install --prefix .qa playwright
// and .qa/node_modules/.bin/playwright install chromium. Requires rustc and git.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { copyFileSync, rmSync } from "node:fs";
const { chromium } = createRequire(resolve(".qa/package.json"))("playwright");
import { execFileSync as run } from "node:child_process";
import { mkdtempSync } from "node:fs";
const path = mkdtempSync(join(tmpdir(), "openkran-e2e-"));
const bridge = resolve(
  ".qa",
  process.platform === "win32" ? "bridge.exe" : "bridge",
);
run("rustc", ["--edition", "2021", "tests/bridge.rs", "-o", bridge]);
const git = (...args) => run("git", args, { cwd: path });
git("init", "-b", "main");
git("config", "user.name", "OpenKran Test");
git("config", "user.email", "example@example.com");
git("remote", "add", "origin", "https://github.com/example/repo.git");
const requests = [];
const terminals = new Map();
const terminalCalls = [];
const pushes = [];
let nextTerminal = 0;
function terminalBridge(cmd, a) {
  terminalCalls.push([cmd, a]);
  if (cmd === "terminal_open") {
    if (a.path !== path) throw Error("Terminal started outside the repository");
    const id = ++nextTerminal;
    terminals.set(id, { out: Array.from(Buffer.from("local-test-shell$ ")), input: [] });
    return { id, shell: "test-shell" };
  }
  const entry = terminals.get(a.id);
  if (!entry) throw Error("Missing terminal session");
  if (a.op === "read") return { bytes: entry.out.splice(0), done: false };
  if (a.op === "write") { entry.input.push(...a.bytes); return a.bytes.length; }
  if (a.op === "close") terminals.delete(a.id);
  return null;
}
const browser = await chromium.launch({
  executablePath: process.env.OPENKRAN_CHROMIUM,
  args: ["--allow-file-access-from-files"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
  });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e));
  await page.exposeFunction("bridge", (cmd, a) =>
    cmd.startsWith("terminal_") ? terminalBridge(cmd, a) :
    a?.op === "push-tracked" ? (pushes.push(a.args), "synthetic push") :
    cmd === "reviews"
      ? (requests.push(a),
        {
          provider: "GitHub",
          project: "example/repo",
          authenticated: false,
          more: false,
          rows:
            a.part === "files"
              ? [{ file: "theme.css", patch: "@@ -1 +1 @@\n-old\n+new" }]
              : a.part === "comments"
                ? [{ author: "owner", date: "2026-12-14", body: "looks good" }]
                : [
                    {
                      number: 42,
                      title: "Review <image> & styles",
                      head: git("rev-parse", "HEAD").toString().trim(),
                      author: "dev",
                      reviewers: ["owner"],
                      assignees: [],
                      labels: ["CSS"],
                      updated: "2026-12-14T09:00:00Z",
                      body: "Safe <script> text",
                    },
                  ],
        })
      : cmd === "dirty"
        ? Promise.reject("fallback")
        : cmd === "folder"
          ? path
          : run(bridge, [path, a.op, ...a.args], { encoding: "utf8" }),
  );
  await page.addInitScript(() => {
    window.__TAURI__ = { core: { invoke: window.bridge } };
    window.testTerminalBuffers = [];
    let Terminal;
    Object.defineProperty(window, "Terminal", {
      get: () => Terminal,
      set: ctor => {
        Terminal = new Proxy(ctor, { construct(target, args) {
          const instance = new target(...args);
          window.testTerminalBuffers.push(instance);
          return instance;
        }});
      },
    });
  });
  await page.goto(pathToFileURL(resolve("ui/index.html")).href);
  const click = (id) =>
    page
      .locator('[data-id="' + id + '"]')
      .first()
      .click();
  await click("open");
  await page.waitForSelector("#history");
  const dock = page.getByRole("region", { name: "Embedded terminal" });
  await click("terminal");
  await dock.waitFor();
  try {
    await page.waitForFunction(() => window.testTerminalBuffers[0]?.buffer.active.getLine(0)?.translateToString().includes("local-test-shell$"));
  } catch (error) {
    await page.screenshot({path: ".qa/terminal-diagnostic.png"});
    const detail = await dock.locator(".term-status").textContent();
    throw Error("Embedded terminal failed: " + detail + " / " + terminalCalls.map(([cmd, a]) => a.op || cmd).slice(0, 10).join(", "), { cause: error });
  }
  if (await page.locator("#center > #terminalDock").count() !== 1)
    throw Error("Terminal is not embedded in the graph column");
  const dockBefore = await dock.boundingBox();
  if ((await dock.locator(".term-body").boundingBox()).width < dockBefore.width - 2)
    throw Error("Terminal does not fill the center panel");
  const divider = dock.getByRole("separator", {name: "Resize terminal"});
  await divider.press("ArrowUp");
  if ((await dock.boundingBox()).height <= dockBefore.height) throw Error("Terminal did not resize");
  await dock.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("pwd");
  for (let i = 0; i < 20 && terminals.get(1).input.length < 3; i++)
    await new Promise(resolve => setTimeout(resolve, 25));
  if (Buffer.from(terminals.get(1).input).toString() !== "pwd")
    throw Error("Terminal keyboard input was not sent to the PTY");
  await dock.getByRole("button", {name: "Hide terminal panel", exact: true}).click();
  await dock.waitFor({state: "hidden"});
  await click("terminal");
  await dock.waitFor();
  if (nextTerminal !== 1) throw Error("Hiding the terminal destroyed its session");
  await dock.getByRole("button", {name: "New terminal"}).click();
  await page.waitForFunction(() => document.querySelectorAll(".term-tab").length === 2);
  await dock.getByRole("button", {name: "Close active terminal"}).click();
  await page.locator("dialog[open] .primary").click();
  await page.waitForFunction(() => document.querySelectorAll(".term-tab").length === 1);
  if (terminals.size !== 1 || !terminalCalls.some(([, args]) => args.op === "resize")) {
    await page.screenshot({path: ".qa/terminal-diagnostic.png"});
    throw Error("Terminal close or PTY resize was not sent: " + JSON.stringify({
      sessions: terminals.size, sizes: terminalCalls.filter(([,a]) => a.op === "resize"),
      errors: errors.map(error => error.message),
    }));
  }
  await page.screenshot({path: ".qa/terminal-dock.png"});
  await click("terminal");
  await dock.waitFor({state: "hidden"});

  if (await page.locator(".work").count())
    throw Error("Empty repository shows WIP");
  copyFileSync("ui/index.html", path + "/index.html");
  await page.fill("[name=summary]", "Draft");
  await click("diff0");
  await page.waitForSelector("#viewer:not([hidden])");
  if (
    (await page.locator("dialog[open]").count()) ||
    !(await page.isVisible("#detail")) ||
    (await page.isVisible("#center"))
  )
    throw Error("Viewer layout");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#center:visible");
  await click("stage0");
  await page.waitForSelector("[data-id=unstage0]");
  if ((await page.inputValue("[name=summary]")) !== "Draft")
    throw Error("draft lost");
  await page.locator("[data-action=suggest]").click();
  await page.locator("dialog[open]").waitFor();
  await click("close");
  if ((await page.inputValue("[name=summary]")) !== "Draft")
    throw Error("Suggestion overwrote an existing draft");
  copyFileSync("ui/app.css", path + "/local.css");
  await page.locator('button[title="local.css"]').waitFor();
  await page.fill("[name=summary]", "");
  await page.locator("[data-action=suggest]").click();
  await page.waitForFunction(() => document.querySelector("[name=summary]")?.value === "Add index.html");
  const draftDescription = await page.inputValue("[name=description]");
  if (draftDescription !== "- Add index.html" || requests.length)
    throw Error("Suggestion must be local and use only staged files");
  rmSync(path + "/local.css");
  await page.fill("[name=description]", "");
  await page.fill("[name=summary]", "Crear vista del historial");
  await click("commit");
  await page.waitForSelector(".row.head.active");
  await page.waitForSelector(".inspector");
  await click("summarize-commit");
  const digest = await page.locator("dialog[open]").textContent();
  if (!digest.includes("Add index.html")) throw Error("Existing commit summary did not read Git changes");
  await click("close");
  if (await page.locator(".work").count()) throw Error("Clean repo shows WIP");
  await page.locator(".row.head").evaluate(row =>
    row.dispatchEvent(new MouseEvent("contextmenu", {bubbles:true, cancelable:true, clientX:240, clientY:115})));
  await page.waitForSelector("#contextMenu");
  const context = page.locator("#contextMenu");
  const reset = context.getByRole("menuitem", {name: "Reset main to this commit"});
  const resetOptions = page.getByRole("menu", {name: "Reset main to this commit"});
  await reset.hover();
  await resetOptions.waitFor();
  if (await resetOptions.getByRole("menuitem").count() !== 3)
    throw Error("Reset does not have all three lateral choices");
  const [menuBox, subBox] = await Promise.all([context.boundingBox(), resetOptions.boundingBox()]);
  if (subBox.x < menuBox.x + menuBox.width - 3)
    throw Error("Reset options did not open to the right");
  await page.screenshot({path: ".qa/reset-submenu.png"});
  await page.keyboard.press("Escape");
  await resetOptions.waitFor({state:"detached"});
  await reset.press("ArrowRight");
  await resetOptions.waitFor();
  await resetOptions.getByRole("menuitem", {name:"Hard · discard tracked changes"}).click();
  await page.locator("dialog[open] input").waitFor();
  await click("close");
  await page.locator(".row.head").evaluate(row =>
    row.dispatchEvent(new MouseEvent("contextmenu", {bubbles:true, cancelable:true, clientX:1250, clientY:115})));
  await reset.hover();
  await resetOptions.waitFor();
  const [edgeMenu, edgeSub] = await Promise.all([context.boundingBox(), resetOptions.boundingBox()]);
  if (edgeSub.x + edgeSub.width > edgeMenu.x + 3 || edgeSub.x < 0)
    throw Error("Submenu was clipped instead of flipping left: " + JSON.stringify({edgeMenu, edgeSub}));
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#contextMenu", {state: "detached"});
  git("switch", "-c", "feature/graph");
  git("commit", "--allow-empty", "-m", "Dibujar ramas y etiquetas");
  git("switch", "main");
  git("commit", "--allow-empty", "-m", "Actualizar el inspector");
  git(
    "merge",
    "--no-ff",
    "feature/graph",
    "-m",
    "Integrar el grafo de commits",
  );
  const topic = git("rev-parse", "feature/graph").toString().trim();
  const trackBase = git("rev-parse", topic + "^").toString().trim();
  git("update-ref", "refs/remotes/origin/main", trackBase);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("branch", "--set-upstream-to=origin/main", "main");
  git("branch", "peer", topic);
  await page.keyboard.press("Control+r");
  await page.locator(".ref-line", {hasText: "main"}).locator(".ref-tracking").filter({hasText: "↑"}).waitFor();
  if (!(await page.locator(".ref-line", {hasText: "main"}).first().evaluate(row => {
    const name = row.querySelector(".ref-select").getBoundingClientRect();
    const counters = row.querySelector(".ref-tracking").getBoundingClientRect();
    const actions = row.querySelector(".ref-more").getBoundingClientRect();
    return counters.width > 0 && name.right <= counters.left + 1 && counters.right <= actions.left + 1 &&
      !row.querySelector(".ref-select .ref-direction");
  }))) throw Error("Tracking arrows should be between the branch name and three-dot menu");
  if ((await page.locator('[data-id=push]').getAttribute("title")) !== "Push to origin/main")
    throw Error("Push did not disclose the upstream destination");
  const remoteBadge = page.locator('.labels b[data-ref-k="1"]', {hasText: "origin/main"}).first();
  await remoteBadge.click({button:"right"});
  await context.getByRole("menuitem", {name:"Checkout", exact: true}).hover();
  const checkoutSub = page.getByRole("menu", {name:"Checkout", exact:true});
  await checkoutSub.getByRole("menuitem", {name:"origin/main", exact:true}).waitFor();
  await checkoutSub.getByRole("menuitem", {name:"This commit (detached HEAD)", exact:true}).waitFor();
  await context.getByRole("menuitem", {name:"Create worktree from", exact:true}).hover();
  await page.getByRole("menu", {name:"Create worktree from", exact:true})
    .getByRole("menuitem", {name:"origin/main", exact:true}).waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await click("push");
  await page.locator("footer", {hasText: "push-tracked"}).waitFor();
  if (await page.locator("dialog[open]").count() || pushes.length !== 1 || pushes[0].slice(2).join("/") !== "origin/refs/heads/main")
    throw Error("Push asked for its known target or sent a different target");
  await click("pullMenu");
  const options = page.getByRole("menu", {name: "Pull options"});
  await options.waitFor();
  if ((await options.getByRole("menuitemradio").count()) !== 4)
    throw Error("Pull split menu did not expose the Git modes");
  await page.screenshot({path: ".qa/pull-options.png"});
  await page.keyboard.press("Escape");
  await options.waitFor({state: "detached"});
  await click("pullMenu");
  await options.getByRole("menuitemradio", {name: "Pull (rebase)", exact: true}).click();
  if (await page.locator("dialog[open]").count()) throw Error("Selecting a default executed a pull");
  await click("pullMenu");
  if ((await options.getByRole("menuitemradio", {name: "Pull (rebase)", exact: true}).getAttribute("aria-checked")) !== "true")
    throw Error("The default pull mode was not saved");
  await page.keyboard.press("Escape");
  await click("pull");
  await page.locator("dialog[open]").waitFor();
  if (!(await page.locator("dialog[open]").textContent()).includes("new IDs"))
    throw Error("Rebase confirmation did not mention rewriting commits");
  await click("close");

  await page.locator(".ref-select", {hasText: "feature/graph"}).click();
  await page.locator(".row.active", {hasText: "Dibujar ramas y etiquetas"}).waitFor();
  const readBranch = () => git("branch", "--show-current").toString().trim();
  if (readBranch() !== "main" || await page.locator("dialog[open]").count())
    throw Error("Single click mutated branch or opened a dialog");
  const peerRow = page.locator(".row.active");
  if (await peerRow.locator(".labels b").count() !== 2 || await peerRow.locator(".ref-overflow").count())
    throw Error("Two references should show two badges, never +1");
  const chipColors = await peerRow.locator(".labels b").evaluateAll(nodes => nodes.map(n => n.style.getPropertyValue("--branch-tint")));
  if (!chipColors[0] || new Set(chipColors).size !== 2)
    throw Error("Different branches should keep their own color");
  if (await page.locator(".row").count() !== await page.locator(".row .commit-avatar").count())
    throw Error("Every commit, including merges, should have an author circle");
  if (await peerRow.locator(".labels").evaluate(el => getComputedStyle(el).justifyContent) !== "flex-start")
    throw Error("Branch labels should share the left edge of the branch column");
  git("branch", "third", topic);
  await page.keyboard.press("Control+r");
  const overflow = page.locator(".row.active .ref-overflow");
  await overflow.waitFor();
  if ((await overflow.textContent()) !== "+2") throw Error("Incorrect hidden ref count");
  await overflow.hover();
  await page.locator("#ref-popover button", {hasText: "third"}).waitFor();
  await page.locator("#ref-popover button", {hasText: "third"}).click({button: "right"});
  await page.waitForSelector("#contextMenu");
  await page.keyboard.press("Escape");
  await page.locator(".ref-select", {hasText: "feature/graph"}).dblclick();
  await page.locator("footer", {hasText: "feature/graph"}).waitFor();
  if (readBranch() !== "feature/graph" || await page.locator("dialog[open]").count())
    throw Error("Double click did not switch branch directly");
  await click("mergeTarget");
  const target = page.getByRole("dialog", {name: "Merge target"});
  await target.getByRole("button", {name: "Set target branch"}).click();
  await target.getByRole("textbox", {name: "Filter target branches"}).fill("origin/main");
  await target.getByRole("button", {name: "origin/main", exact: true}).click();
  await target.getByRole("heading", {name: "No conflicts detected"}).waitFor();
  if (readBranch() !== "feature/graph")
    throw Error("Choosing a merge target changed the checked-out branch");
  await page.screenshot({path: ".qa/merge-target.png"});
  await page.keyboard.press("Escape");
  await click("mergeTarget");
  await target.getByRole("heading", {name: "No conflicts detected"}).waitFor();
  await page.keyboard.press("Escape");
  await click("branchMenu");
  const list = page.getByRole("dialog", {name: "Switch branch"});
  await list.getByRole("textbox", {name: "Filter local branches"}).fill("mai");
  await list.locator('[data-branch="main"]').click();
  await page.locator("footer", {hasText: "main"}).waitFor();
  if (readBranch() !== "main" || await page.locator("dialog[open]").count())
    throw Error("Branch dropdown did not perform a direct checkout");
  git("branch", "-D", "peer", "third");
  git("branch", "--unset-upstream", "main");
  git("symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
  git("update-ref", "-d", "refs/remotes/origin/main");
  const oldWidth = (await page.locator("#side").boundingBox()).width;
  const seam = await page.getByRole("separator", {name: "Resize branches panel"}).boundingBox();
  await page.mouse.move(seam.x + 3, seam.y + 100);
  await page.mouse.down();
  await page.mouse.move(seam.x + 64, seam.y + 100, {steps: 4});
  await page.mouse.up();
  if ((await page.locator("#side").boundingBox()).width <= oldWidth + 20)
    throw Error("Branch panel did not resize");
  await click("detailToggle");
  if (await page.isVisible("#detail")) throw Error("Commit panel did not hide");
  await click("detailToggle");
  await page.waitForSelector("#detail:visible");
  await click("row3");
  await page.waitForSelector("[data-id=file0]");
  await page.screenshot({ path: ".qa/test.png" });
  await click("file0");
  await page.waitForSelector("#viewer:not([hidden])");
  if (
    (await page.locator("dialog[open]").count()) ||
    !(await page.isVisible("#detail")) ||
    (await page.isVisible("#center"))
  )
    throw Error("Viewer layout");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#center:visible");
  copyFileSync("ui/app.js", path + "/index.html");
  copyFileSync("ui/app.css", path + "/new.css");
  await page.waitForSelector('.work .change-total[data-change="A"]');
  const edits = page.locator(".work .change-total[data-change=M]");
  const additions = page.locator(".work .change-total[data-change=A]");
  if (await edits.getAttribute("aria-label") !== "1 modified" ||
      await additions.getAttribute("aria-label") !== "1 added")
    throw Error("WIP did not separate added and edited files");
  rmSync(path + "/new.css");
  if (!(await page.isVisible(".inspector")))
    throw Error("Selection lost on external edit");
  await click("work");
  await page.fill("[name=summary]", "Live draft");
  await page.waitForSelector("[data-id=stage0]");
  git("add", "index.html");
  await page.waitForSelector("[data-id=unstage0]");
  if ((await page.inputValue("[name=summary]")) !== "Live draft")
    throw Error("draft lost");
  await page.fill("[name=summary]", "");
  await page.setViewportSize({ width: 2550, height: 1354 });
  await page.screenshot({ path: ".qa/wide.png" });
  await page.locator("[data-action=unstageAll]").click();
  await page.locator("[data-action=tree]").click();
  await page.locator("[data-action=stageAll]").click();
  await page.waitForSelector("[data-id=unstage0]");
  git("switch", "-c", "external");
  await page.waitForSelector('.wk-count span:text("external")');
  await page.fill("[name=summary]", "Test undo");
  await click("commit");
  await page.waitForSelector("[data-id=back]:enabled");
  await page.waitForSelector(".inspector");
  await page.screenshot({ path: ".qa/clean.png" });
  await click("file0");
  await page.waitForSelector("#viewer:not([hidden])");
  await page.screenshot({ path: ".qa/review.png" });
  await page.keyboard.press("Escape");
  await click("back");
  await page.locator("dialog .primary").click();
  await page.waitForSelector("[data-id=forward]:enabled");
  await click("forward");
  await page.locator("dialog .primary").click();
  await page.waitForSelector("[data-id=back]:enabled");
  if (git("status", "--porcelain").length) throw Error("redo");
  const write = (await import("node:fs")).writeFileSync;
  const file = join(path, "theme.css");
  function theme(color) {
    write(file, ".alert-info {\n  color: " + color + ";\n}\n");
    git("add", "theme.css");
    git("commit", "-m", "Use " + color);
  }
  theme("#0D1017");
  git("switch", "-c", "alternative");
  theme("#9edcff");
  git("switch", "external");
  theme("#ffc870");
  await page.waitForSelector('.row.head:has-text("#ffc870")');
  await click("file0");
  await page.locator("[data-view=split]").click();
  await page.waitForSelector(".vpair .added mark");
  await page.screenshot({ path: ".qa/split.png" });
  await page.keyboard.press("Escape");
  try {
    git("merge", "alternative");
  } catch {
    if (!git("ls-files", "-u").length) throw Error("Expected merge conflict");
  }
  await page.waitForSelector(".operation");
  await click("diff0");
  await page.waitForSelector("[data-view=both]");
  await page.screenshot({ path: ".qa/conflict.png" });
  await page.locator("[data-view=theirs]").click();
  await page.locator("[data-view=save]").click();
  await page.locator("dialog .primary").click();
  await click("finish");
  await page.locator("dialog .primary").click();
  await page.waitForSelector(".inspector");
  if (
    git("status", "--porcelain").length ||
    !git("show", "HEAD:theme.css").toString().includes("#9edcff") ||
    git("rev-list", "--parents", "-n1", "HEAD").toString().trim().split(" ")
      .length !== 3
  )
    throw Error("Conflict resolution failed");
  if (requests.length)
    throw Error("Unexpected API access before explicit request");
  await click("requests");
  await page.locator("[data-kind=requests] .fetch-review").click();
  await page.waitForSelector(".pr-badge");
  await page.fill("[data-query=requests]", "styles");
  await page.locator("[data-number='42']").click();
  await page.waitForSelector(".review-info");
  if (!(await page.textContent(".review-info")).includes("<script>"))
    throw Error("Review markup not escaped");
  await page.screenshot({ path: ".qa/requests.png" });
  await page.locator("[data-review=comments]").click();
  await page.waitForSelector(".discussion pre:text('looks good')");
  await page.locator("[data-review=files]").click();
  await page.locator("[data-review=file]").click();
  await page.waitForSelector("#viewer .vhunk");
  if (
    await page
      .locator(
        "#viewer [data-view=edit], #viewer [data-view=stagefile], #viewer .vheading button",
      )
      .count()
  )
    throw Error("Remote diff must be read only");
  await page.locator("[data-review=locate]").click();
  await page.waitForSelector(".inspector");
  git("switch", "-c", "local-rewrite");
  const base = git("rev-parse", "HEAD").toString().trim();
  for (const name of ["first", "second", "third"]) {
    write(join(path, name), name);
    git("add", name);
    git("commit", "-m", "local " + name);
  }
  await page.waitForSelector('.row.head:has-text("local third")');
  await page
    .locator(".row.head .labels b")
    .dragTo(page.locator(".row[data-id=row3]"));
  await page
    .locator("#contextMenu button")
    .filter({ hasText: "Interactive Rebase" })
    .click();
  const rows = page.locator("#rebase .rb-row");
  await rows.first().press("s");
  if (!(await page.locator("[data-rb=start]").isDisabled()))
    throw Error("Invalid squash");
  await page.click("[data-rb=reset]");
  await rows.first().locator("[data-rb=down]").click();
  if (!(await rows.first().textContent()).includes("local second")) throw Error("Rebase reorder failed");
  await rows.first().locator("[data-rb=edit]").click();
  await page.fill("#rebase input", "new subject");
  await page.click("[data-rb=save]");
  await rows.last().locator("select").selectOption("drop");
  if (!(await rows.first().textContent()).includes("new subject")) throw Error("Reword did not apply to the selected commit");
  if ((await rows.last().locator("select").inputValue()) !== "drop") throw Error("Drop did not apply to the selected commit");
  await page.screenshot({ path: ".qa/rebase.png" });
  await page.click("[data-rb=start]");
  await page.locator("dialog[open]:not(#rebase) .primary").click();
  try {
    await page.waitForSelector('.row.head:has-text("local first")');
  } catch (error) {
    throw Error((await page.locator("dialog[open]").allTextContents()).join(" ") + "\n" + git("log", "-3", "--format=%s"), { cause: error });
  }
  if (
    git("log", "--format=%s", base + "..HEAD")
      .toString()
      .trim() !== "local first\nnew subject" ||
    git("status", "--porcelain").length
  )
    throw Error("Interactive rebase failed");
  if (errors.length) throw errors[0];
  console.log("OK");
} finally {
  await browser.close();
  rmSync(path, { recursive: true, force: true });
}
