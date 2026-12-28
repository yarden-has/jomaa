import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const RUNNER_KT = path.join(
  ROOT,
  "android",
  "app",
  "src",
  "main",
  "java",
  "app",
  "jomaa",
  "android",
  "SilentMoodleAuthRunner.kt"
);

async function launchBrowser() {
  for (const channel of ["msedge", "chrome", undefined]) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch {
      continue;
    }
  }
  throw new Error("Could not launch Chromium/Edge for silent-auth probe tests");
}

function loadProbeScript({ hintEmail = "", tileClicked = false, kmsiClicked = false } = {}) {
  const kt = fs.readFileSync(RUNNER_KT, "utf8");
  const match = kt.match(/\/\/ BEGIN_MS_PROBE_JS\r?\n([\s\S]*?)\r?\n\s*\/\/ END_MS_PROBE_JS/);
  assert.ok(match, "SilentMoodleAuthRunner.kt must define BEGIN_MS_PROBE_JS / END_MS_PROBE_JS markers");
  return match[1]
    .replaceAll("$safeHint", JSON.stringify(hintEmail.trim().toLowerCase()))
    .replaceAll("${!tileClicked}", String(!tileClicked))
    .replaceAll("${!kmsiClicked}", String(!kmsiClicked));
}

test("SilentMoodleAuthRunner Microsoft Entra ID probe handles real Chromium DOM scenarios", async (t) => {
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close();
  });

  const runProbe = async (html, opts = {}) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
    const page = await context.newPage();
    try {
      await page.setContent(html, { waitUntil: "domcontentloaded" });
      const script = loadProbeScript(opts);
      const raw = await page.evaluate((code) => eval(code), script);
      const clickedLog = await page.evaluate(() => window.__clicked || []);
      return { result: JSON.parse(raw), clickedLog };
    } finally {
      await context.close();
    }
  };

  await t.test("clicks sole remembered account tile even when hidden ancestor/offscreen inputs exist", async () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <style>
            .moveOffScreen { position: fixed; left: -10000px; width: 1px; height: 1px; }
            .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); }
            .table { display: flex; width: 320px; height: 64px; cursor: pointer; }
          </style>
        </head>
        <body>
          <script>window.__clicked = [];</script>
          <!-- Hidden offscreen / ancestor aria-hidden inputs Microsoft keeps in SPA DOM -->
          <div aria-hidden="true">
            <input name="loginfmt" type="email" style="width: 200px; height: 32px;" />
          </div>
          <input name="passwd" type="password" class="sr-only" />
          <input name="passwd" type="password" style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0);" />
          <input name="passwd" type="password" style="position: fixed; left: -9999px; width: 200px; height: 32px;" />

          <div id="tilesHolder" class="tile-container">
            <div class="row tile">
              <div class="table" role="button" tabindex="0"
                   data-test-id="student@campus.technion.ac.il"
                   onclick="window.__clicked.push('student@campus.technion.ac.il')">
                <div>Student Name</div>
                <small>student@campus.technion.ac.il</small>
                <small>Signed in</small>
              </div>
            </div>
            <div class="row tile">
              <div id="otherTile" class="table" role="button" tabindex="0"
                   data-test-id="otherTile"
                   onclick="window.__clicked.push('otherTile')">
                Use another account
              </div>
            </div>
          </div>
        </body>
      </html>
    `;

    const { result, clickedLog } = await runProbe(html, { hintEmail: "" });
    assert.equal(result.state, "clicked_tile");
    assert.equal(result.email, "student@campus.technion.ac.il");
    assert.deepEqual(clickedLog, ["student@campus.technion.ac.il"]);
  });

  await t.test("clicks sole remembered tile even if hint email uses different Technion alias", async () => {
    const html = `
      <!doctype html>
      <html>
        <body>
          <script>window.__clicked = [];</script>
          <div id="tilesHolder">
            <div class="table" role="button" style="width:300px;height:60px"
                 data-test-id="student@campus.technion.ac.il"
                 onclick="window.__clicked.push('campus')">
              student@campus.technion.ac.il
            </div>
          </div>
        </body>
      </html>
    `;
    const { result, clickedLog } = await runProbe(html, { hintEmail: "student@technion.ac.il" });
    assert.equal(result.state, "clicked_tile");
    assert.equal(result.email, "student@campus.technion.ac.il");
    assert.deepEqual(clickedLog, ["campus"]);
  });

  await t.test("selects sole Technion tile when a personal account tile is also shown", async () => {
    const html = `
      <!doctype html>
      <html>
        <body>
          <script>window.__clicked = [];</script>
          <div id="tilesHolder">
            <div class="table" role="button" style="width:300px;height:60px"
                 data-test-id="personal@outlook.com"
                 onclick="window.__clicked.push('personal')">
              personal@outlook.com
            </div>
            <div class="table" role="button" style="width:300px;height:60px"
                 data-test-id="student@campus.technion.ac.il"
                 onclick="window.__clicked.push('technion')">
              student@campus.technion.ac.il
            </div>
          </div>
        </body>
      </html>
    `;
    const { result, clickedLog } = await runProbe(html, { hintEmail: "" });
    assert.equal(result.state, "clicked_tile");
    assert.equal(result.email, "student@campus.technion.ac.il");
    assert.deepEqual(clickedLog, ["technion"]);
  });

  await t.test("falls back to interactive when multiple Technion tiles exist with no matching hint", async () => {
    const html = `
      <!doctype html>
      <html>
        <body>
          <script>window.__clicked = [];</script>
          <div id="tilesHolder">
            <div class="table" role="button" style="width:300px;height:60px"
                 data-test-id="one@campus.technion.ac.il"
                 onclick="window.__clicked.push('one')">
              one@campus.technion.ac.il
            </div>
            <div class="table" role="button" style="width:300px;height:60px"
                 data-test-id="two@campus.technion.ac.il"
                 onclick="window.__clicked.push('two')">
              two@campus.technion.ac.il
            </div>
          </div>
        </body>
      </html>
    `;
    const { result, clickedLog } = await runProbe(html, { hintEmail: "" });
    assert.equal(result.state, "interactive_needed");
    assert.deepEqual(clickedLog, []);
  });

  await t.test("supports tiles inside #tilesHolder without data-test-id and button tiles", async () => {
    const html = `
      <!doctype html>
      <html>
        <body>
          <script>window.__clicked = [];</script>
          <div id="tilesHolder">
            <div class="table" role="button" style="width:300px;height:60px"
                 onclick="window.__clicked.push('fallback-tile')">
              <div>Student Name</div>
              <small>student@campus.technion.ac.il</small>
            </div>
            <div id="otherTile" class="table" role="button" style="width:300px;height:60px"
                 onclick="window.__clicked.push('other')">
              Use another account
            </div>
          </div>
        </body>
      </html>
    `;
    const { result, clickedLog } = await runProbe(html, { hintEmail: "" });
    assert.equal(result.state, "clicked_tile");
    assert.equal(result.email, "student@campus.technion.ac.il");
    assert.deepEqual(clickedLog, ["fallback-tile"]);
  });

  await t.test("does not double-click tile once tileClicked is true", async () => {
    const html = `
      <!doctype html>
      <html>
        <body>
          <script>window.__clicked = [];</script>
          <div class="table" role="button" style="width:300px;height:60px"
               data-test-id="student@campus.technion.ac.il"
               onclick="window.__clicked.push('tile')">
            student@campus.technion.ac.il
          </div>
        </body>
      </html>
    `;
    const { result, clickedLog } = await runProbe(html, { tileClicked: true });
    assert.equal(result.state, "wait");
    assert.deepEqual(clickedLog, []);
  });

  await t.test("clicks KMSI checkbox and Yes button once", async () => {
    const html = `
      <!doctype html>
      <html>
        <body>
          <script>window.__clicked = [];</script>
          <div id="displayName">student@campus.technion.ac.il</div>
          <div id="kmsiTitle" style="width:200px;height:30px">Stay signed in?</div>
          <input id="KmsiCheckboxField" type="checkbox" onclick="window.__clicked.push('chk')" />
          <input id="idSIButton9" type="submit" value="Yes" style="width:100px;height:36px" onclick="window.__clicked.push('yes')" />
        </body>
      </html>
    `;
    const { result, clickedLog } = await runProbe(html, { kmsiClicked: false });
    assert.equal(result.state, "clicked_kmsi");
    assert.equal(result.email, "student@campus.technion.ac.il");
    assert.deepEqual(clickedLog, ["chk", "yes"]);
  });

  await t.test("immediately requests interactive auth on visible password, 2FA, or error", async () => {
    const passwordHtml = `
      <!doctype html><html><body>
        <input name="passwd" type="password" style="width:240px;height:36px" />
      </body></html>
    `;
    const mfaHtml = `
      <!doctype html><html><body>
        <div id="idRichContext_DisplaySign" style="width:80px;height:40px">42</div>
      </body></html>
    `;
    const errHtml = `
      <!doctype html><html><body>
        <div id="usernameError" style="width:200px;height:24px">Invalid account</div>
      </body></html>
    `;

    assert.equal((await runProbe(passwordHtml)).result.state, "interactive_needed");
    assert.equal((await runProbe(mfaHtml)).result.state, "interactive_needed");
    assert.equal((await runProbe(errHtml)).result.state, "interactive_needed");
  });
});
