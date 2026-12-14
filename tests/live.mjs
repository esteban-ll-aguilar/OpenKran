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
    cmd === "dirty"
      ? Promise.reject("fallback")
      : cmd === "folder"
        ? path
        : run(bridge, [path, a.op, ...a.args], { encoding: "utf8" }),
  );
  await page.addInitScript(
    () => (window.__TAURI__ = { core: { invoke: window.bridge } }),
  );
  await page.goto(pathToFileURL(resolve("ui/index.html")).href);
  const click = (id) =>
    page
      .locator('[data-id="' + id + '"]')
      .first()
      .click();
  await click("open");
  await page.waitForSelector("textarea");
  copyFileSync("ui/index.html", path + "/index.html");
  await page.fill("[name=summary]", "Draft");
  await click("diff0");
  await page.waitForSelector(".patch");
  await click("close");
  await click("stage0");
  await page.waitForSelector("[data-id=unstage0]");
  if ((await page.inputValue("[name=summary]")) !== "Draft")
    throw Error("draft lost");
  await page.fill("[name=summary]", "Crear vista del historial");
  await click("commit");
  await page.waitForSelector(".row");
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
  await click("row3");
  await page.waitForSelector("[data-id=file0]");
  await page.screenshot({ path: ".qa/test.png" });
  await click("file0");
  await page.waitForSelector(".patch");
  await click("close");
  await click("work");
  await page.fill("[name=summary]", "Live draft");
  copyFileSync("ui/app.js", path + "/index.html");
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
  await click("back");
  await page.locator("dialog .primary").click();
  await page.waitForSelector("[data-id=forward]:enabled");
  await click("forward");
  await page.locator("dialog .primary").click();
  await page.waitForSelector("[data-id=back]:enabled");
  if (git("status", "--porcelain").length) throw Error("redo");
  if (errors.length) throw errors[0];
  console.log("OK");
} finally {
  await browser.close();
  rmSync(path, { recursive: true, force: true });
}
