import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Page } from "@playwright/test";
import { buildSync } from "esbuild";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { auditPage, auditUrl } from "../packages/devtools/playwright.ts";

async function mountOverlay(page: Page) {
  const bundle = buildSync({
    entryPoints: ["packages/devtools/dist/overlay.js"],
    bundle: true,
    write: false,
    globalName: "overlay",
  });
  const output = bundle.outputFiles[0];
  assert.ok(output, "overlay bundle should emit an output file");
  await page.addScriptTag({
    content: `${output.text}\noverlay.mountAxiomaticDevtools();`,
  });
  return page.locator("axm-devtools");
}

describe("nightly experimental checks & <axm-devtools> overlay", () => {
  it("mounts <axm-devtools> Shadow DOM overlay without polluting host findings and highlights exact element refs", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1024, height: 600 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head><style>
            body { margin: 0; font-size: 1rem; }
            .dup-card { width: 120px; height: 24px; }
          </style></head>
          <body>
            <main data-axm="Stack">
              <div class="dup-card" data-axm="Grid">First grid</div>
              <div class="dup-card" data-axm="Grid">Second grid</div>
            </main>
            <aside data-axm="Switcher" style="position:absolute;right:0;top:3px;width:8px;height:40px"></aside>
          </body>
        </html>`);
      await page.addScriptTag({
        path: "packages/devtools/dist/engine.iife.js",
      });
      const audit = () =>
        page.evaluate(() =>
          (
            window as unknown as {
              __axmDevtools: typeof import("../packages/devtools/engine.ts");
            }
          ).__axmDevtools.runEngineAudit(),
        );
      const clean = await audit();
      assert.equal(clean.findings.length, 0);
      const overlay = await mountOverlay(page);
      await overlay.getByRole("button", { name: /Axm/ }).click();
      await overlay.getByRole("button", { name: "Outlines" }).click();
      assert.deepEqual(await audit(), clean);

      // Clicking (pinning) the second duplicate-selector Grid row highlights ONLY
      // that 1 element (not both siblings) and stays pinned regardless of mouse position.
      await overlay.getByRole("button", { name: "Outlines" }).click();
      await overlay.getByRole("tab", { name: /Layout Groups/ }).click();
      const rows = overlay.getByRole("tabpanel").getByRole("button");
      await rows.nth(2).click();
      assert.equal(await overlay.locator(".hl-box").count(), 1);
      const boxTop = await overlay
        .locator(".hl-box")
        .evaluate((el) => el.getBoundingClientRect().top);
      const secondGridTop = await page
        .locator(".dup-card")
        .nth(1)
        .evaluate((el) => el.getBoundingClientRect().top);
      assert.ok(
        Math.abs(boxTop - secondGridTop) <= 1,
        `expected highlight on 2nd .dup-card (${secondGridTop}px), got ${boxTop}px`,
      );
    } finally {
      await browser.close();
    }
  });

  it("previews and pins results from the keyboard without losing focus", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 600 },
      });
      await page.setContent(`<!doctype html><style>body { font-size: 14px; }</style>
        <main data-axm="Grid" style="display:grid;gap:8px 12px">Content</main>`);
      const overlay = await mountOverlay(page);
      const trigger = overlay.getByRole("button", { name: /Axm/ });
      await trigger.press("Enter");
      await overlay.getByRole("tab", { name: /Findings/ }).press("Tab");
      const row = overlay.getByRole("tabpanel").getByRole("button");
      assert.match(
        await overlay.locator(".hl-tag").innerText(),
        /zoom-readiness/,
      );
      await page.keyboard.press("Space");
      assert.equal(await row.getAttribute("aria-pressed"), "true");
      await page.keyboard.press("Shift+Tab");
      assert.equal(await overlay.locator(".hl-tag:visible").count(), 1);
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Tab");
      assert.match(
        await overlay.locator(".hl-tag").innerText(),
        /Grid.*8px × 12px/,
      );
      await page.keyboard.press("Enter");
      assert.equal(await row.getAttribute("aria-pressed"), "true");
      await page.keyboard.press("Escape");
      assert.equal(await trigger.getAttribute("aria-expanded"), "false");
      assert.ok(await trigger.evaluate((button) => button.matches(":focus")));
      assert.equal(await overlay.locator(".hl-box").count(), 0);
    } finally {
      await browser.close();
    }
  });

  it("physically excludes nightly checks from stable bundles and runs them end-to-end through auditPage and <axm-devtools> on nightly", async () => {
    const distDir = join(process.cwd(), "packages/devtools/dist");
    assert.equal(
      existsSync(join(distDir, "features.generated.ts")),
      false,
      "unused dist/features.generated.ts must not be emitted",
    );
    const pkg = JSON.parse(
      readFileSync(
        join(process.cwd(), "packages/devtools/package.json"),
        "utf8",
      ),
    ) as { exports?: Record<string, unknown>; files?: string[] };
    assert.equal(pkg.exports?.["./features.json"], "./features.json");
    assert.ok(pkg.files?.includes("features.json"));

    const collectFiles = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        return statSync(full).isDirectory() ? collectFiles(full) : [full];
      });

    const channel = process.env.AXM_CHANNEL ?? "alpha";
    const isNightly = channel === "nightly";
    const hasAlpha = channel === "nightly" || channel === "alpha";
    if (!isNightly) {
      const forbiddenTokens = [
        "optical-grouping",
        "AXM_DEVTOOLS_OPTICAL_GROUPING",
        "color-contrast",
        "AXM_DEVTOOLS_COLOR_CONTRAST",
        ...(hasAlpha
          ? []
          : [
              "sticky-viewport.share",
              "sticky-viewport.scroll-padding",
              "sibling-coherence.mixed-switcher",
              "forced-colors.inverted-surface-border",
              "forced-colors.switch-boundary",
              "forced-colors.active-state-indistinguishable",
            ]),
      ];
      for (const file of collectFiles(distDir)) {
        const text = readFileSync(file, "utf8");
        for (const token of forbiddenTokens) {
          assert.equal(
            text.includes(token),
            false,
            `stable build artifact ${file} must not leak nightly token "${token}"`,
          );
        }
      }
    }

    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 500 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              html { scroll-padding-top: 40px; }
              body { margin: 0; font: 1rem/1.3 system-ui, sans-serif; }
              header { position: sticky; top: 0; height: 150px; width: 100%; }
              .rack { display: flex; flex-direction: column; }
              .unit { position: relative; display: flex; flex-direction: column; row-gap: 2px; margin-top: 6px; }
              .unit::before { content: ""; position: absolute; inset: 0; pointer-events: none; }
              .row-btn { display: flex; align-items: center; min-height: 28px; border: 0; background: none; padding: 0; font: 13px/1.3 system-ui, sans-serif; }
            </style>
          </head>
          <body>
            <header class="topbar">Tall sticky bar (30% of 500px)</header>
            <ul id="delegates">
              <li><div class="head" data-axm="Switcher" data-axm-arrangement="row">A</div></li>
              <li><div class="head" data-axm="Switcher" data-axm-arrangement="column">B</div></li>
              <li><div class="head" data-axm="Switcher" data-axm-arrangement="column">C</div></li>
            </ul>
            <div class="rack">
              <div id="proj-bench" class="unit">
                <button class="row-btn">bench</button>
                <button class="row-btn">web</button>
              </div>
              <div id="proj-daily" class="unit">
                <button class="row-btn">daily</button>
                <button class="row-btn">web</button>
              </div>
            </div>
          </body>
        </html>`);

      // Calling auditPage with experimental: true behaves honestly on both channels.
      const report = await auditPage(
        page,
        { name: "mobile-390", width: 390, height: 500, fontScale: 1 },
        { interaction: false, checkLatch: false, experimental: true },
      );

      if (!isNightly) {
        assert.equal(report.engine.channel, channel);
        assert.equal(
          report.findings.some(
            (f) => f.rule === "sibling-coherence.mixed-switcher" && !f.feature,
          ),
          hasAlpha,
          hasAlpha
            ? "alpha-channel sibling-coherence must run by default on alpha builds without a nightly feature badge"
            : "alpha-channel sibling-coherence must be stripped from beta/stable builds",
        );
        assert.equal(
          report.findings.some(
            (f) => f.rule === "sticky-viewport.share" && !f.feature,
          ),
          hasAlpha,
          hasAlpha
            ? "alpha-channel sticky-viewport.share must run by default on alpha builds without a nightly feature badge"
            : "alpha-channel sticky-viewport.share must be stripped from beta/stable builds",
        );
        assert.equal(
          report.findings.some(
            (f) => f.rule === "sticky-viewport.scroll-padding" && !f.feature,
          ),
          hasAlpha,
          hasAlpha
            ? "alpha-channel sticky-viewport.scroll-padding must run by default on alpha builds without a nightly feature badge"
            : "alpha-channel sticky-viewport.scroll-padding must be stripped from beta/stable builds",
        );
        assert.ok(
          report.checkStatuses.some((s) => s.status === "unsupported"),
          "non-nightly build must report CheckStatus 'unsupported' when experimental checks are requested",
        );
        assert.equal(
          report.findings.some((f) => Boolean(f.feature)),
          false,
        );
        const overlay = await mountOverlay(page);
        await overlay.getByRole("button", { name: /Axm/ }).click();
        assert.equal(
          await overlay.getByRole("button", { name: "Nightly" }).count(),
          0,
          "non-nightly overlay must not render Nightly toggle",
        );
        return;
      }

      assert.equal(report.engine.channel, "nightly");
      assert.ok(
        report.findings.some(
          (f) => f.rule === "sticky-viewport.share" && !f.feature,
        ),
        "graduated sticky-viewport.share should run as a default check on nightly too",
      );
      assert.ok(
        report.findings.some(
          (f) => f.rule === "sticky-viewport.scroll-padding" && !f.feature,
        ),
        "graduated sticky-viewport.scroll-padding should run as a default check on nightly too",
      );
      assert.ok(
        report.findings.some(
          (f) => f.rule === "sibling-coherence.mixed-switcher" && !f.feature,
        ),
        "graduated sibling-coherence should run as a stable check on nightly too",
      );
      assert.ok(
        report.findings.some(
          (f) =>
            f.rule === "optical-grouping.collapse" &&
            f.selector === "div#proj-bench",
        ),
        "nightly auditPage should detect optical-grouping.collapse on plain flex lists too",
      );

      // Nightly overlay shows graduated alpha checks immediately and reveals nightly checks on click.
      const overlay = await mountOverlay(page);
      await overlay.getByRole("button", { name: /Axm/ }).click();
      const beforeNightlyText = await overlay.getByRole("tabpanel").innerText();
      assert.match(beforeNightlyText, /sticky-viewport/);
      assert.doesNotMatch(beforeNightlyText, /optical-grouping\.collapse/);
      const nightlyToggle = overlay.getByRole("button", {
        name: "Nightly",
        exact: true,
      });
      assert.equal(await nightlyToggle.count(), 1);
      assert.equal(await nightlyToggle.getAttribute("aria-pressed"), "false");
      await nightlyToggle.click();
      assert.equal(await nightlyToggle.getAttribute("aria-pressed"), "true");
      const findingsText = await overlay.getByRole("tabpanel").innerText();
      assert.match(findingsText, /optical-grouping\.collapse/);
      assert.match(findingsText, /sticky-viewport/);
    } finally {
      await browser.close();
    }
  });

  it("does not false-positive optical-grouping when a 2-edge indent step or rail cue separates children", async () => {
    if (process.env.AXM_CHANNEL !== "nightly") return;
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 320, height: 600 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              body { margin: 0; font: 13px/1.3 system-ui, sans-serif; }
              .rack { display: flex; flex-direction: column; }
              .unit { display: flex; flex-direction: column; row-gap: 0; margin-block: 4px; }
              .parent-btn { display: flex; align-items: center; min-height: 24px; padding-inline: 8px; border: 0; background: none; font: inherit; }
              .child-btn { display: flex; align-items: center; min-height: 24px; padding-inline: 24px 8px; border: 0; background: none; font: inherit; }
            </style>
          </head>
          <body>
            <div class="rack">
              <div id="proj-shop" class="unit">
                <button class="parent-btn">shop</button>
                <button class="child-btn">feature-a/shop</button>
              </div>
              <div id="proj-plan" class="unit">
                <button class="parent-btn">plan</button>
              </div>
            </div>
          </body>
        </html>`);

      const report = await auditPage(
        page,
        { name: "narrow-320", width: 320, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          experimental: ["optical-grouping"],
        },
      );
      assert.equal(
        report.findings.some((f) => f.check === "optical-grouping"),
        false,
        "2-edge 16px indent step should count as a non-proximity cue and produce 0 optical-grouping warnings",
      );
    } finally {
      await browser.close();
    }
  });

  it("scopes sticky-viewport to document scrollbars and ignores inner-pane sticky bars and locked-viewport shells on alpha and nightly (and strips it on beta/stable)", async () => {
    const channel = process.env.AXM_CHANNEL ?? "alpha";
    const hasAlpha = channel === "nightly" || channel === "alpha";
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1024, height: 600 },
      });

      // 1. Locked-viewport app shell with fixed toolbar + tall inner-pane sticky header -> 0 findings.
      await page.setContent(`<!doctype html>
        <html style="overflow:hidden;height:100vh">
          <body style="margin:0;height:100vh;overflow:hidden;display:flex;flex-direction:column">
            <header id="app-bar" style="position:fixed;top:0;left:0;right:0;height:48px">Toolbar</header>
            <main style="margin-top:48px;flex:1;overflow-y:auto">
              <div id="pane-sticky" style="position:sticky;top:0;height:200px;width:100%">Pane header</div>
              <div style="height:2000px">Long pane body</div>
            </main>
          </body>
        </html>`);
      const shellReport = await auditPage(
        page,
        { name: "desktop-1024", width: 1024, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
        },
      );
      assert.equal(
        shellReport.findings.filter((f) => f.check === "sticky-viewport")
          .length,
        0,
        "locked-viewport app shell and inner-pane sticky header must emit 0 sticky-viewport findings",
      );

      // 2. Document-scrolling page with 48px sticky header and scroll-padding-top: 0 -> flags scroll-padding on alpha/nightly.
      await page.setContent(`<!doctype html>
        <html>
          <body style="margin:0">
            <header id="doc-bar" style="position:sticky;top:0;height:48px;width:100%">Site header</header>
            <main style="height:2000px">Scrollable document</main>
          </body>
        </html>`);
      const docReport = await auditPage(
        page,
        { name: "desktop-1024", width: 1024, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
        },
      );
      assert.equal(
        docReport.findings.some(
          (f) =>
            f.rule === "sticky-viewport.scroll-padding" &&
            f.selector === "header#doc-bar" &&
            !f.feature,
        ),
        hasAlpha,
        hasAlpha
          ? "scrollable document with sticky header and scroll-padding-top: 0 must flag sticky-viewport.scroll-padding by default on alpha/nightly"
          : "beta/stable builds must strip alpha-channel sticky-viewport",
      );

      // 3. Non-scrolling page with stale positive scroll-padding-top < sticky height -> still flags on alpha/nightly.
      await page.setContent(`<!doctype html>
        <html style="scroll-padding-top: 20px">
          <body style="margin:0">
            <header id="short-bar" style="position:sticky;top:0;height:48px;width:100%">Short page</header>
            <main style="height:100px">Does not scroll</main>
          </body>
        </html>`);
      const staleReport = await auditPage(
        page,
        { name: "desktop-1024", width: 1024, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
        },
      );
      assert.equal(
        staleReport.findings.some(
          (f) =>
            f.rule === "sticky-viewport.scroll-padding" &&
            f.selector === "header#short-bar" &&
            !f.feature,
        ),
        hasAlpha,
        hasAlpha
          ? "insufficient positive scroll-padding-top should still be flagged even on short pages"
          : "beta/stable builds must strip alpha-channel sticky-viewport",
      );
    } finally {
      await browser.close();
    }
  });

  it("handles block-flow wrapped disclosure trees, row border-bottom dividers, tall section bands, and tight glyph ink bounds in optical-grouping", async () => {
    if (process.env.AXM_CHANNEL !== "nightly") return;
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 800, height: 900 },
      });

      // 1. Collapsed wrapped disclosure tree (block flow + display:contents + 2-col grid branch) -> caught.
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              body { margin: 0; font: 14px/1.3 system-ui, sans-serif; }
              ul { list-style: none; margin: 0; padding: 0; }
              .tree-branch { display: grid; grid-template-columns: 24px 1fr; }
              .tree-branch > details { display: contents; }
              .tree-branch > details > ul { grid-column: 1 / -1; }
              a { display: flex; align-items: center; min-height: 36px; text-decoration: none; }
              li { margin-block: 2px; }
            </style>
          </head>
          <body>
            <nav>
              <ul>
                <li>
                  <details open>
                    <summary>Pillars</summary>
                    <ul>
                      <li class="tree-branch">
                        <a href="#layout">Layout</a>
                        <details open>
                          <summary aria-label="Toggle"></summary>
                          <ul id="collapsed-subnav">
                            <li><a href="#stack">Stack</a></li>
                            <li><a href="#grid">Grid</a></li>
                            <li><a href="#cluster">Cluster</a></li>
                          </ul>
                        </details>
                      </li>
                    </ul>
                  </details>
                </li>
                <li><a href="#api">API Reference</a></li>
              </ul>
            </nav>
          </body>
        </html>`);

      const collapsedReport = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 900, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          experimental: ["optical-grouping"],
        },
      );
      assert.ok(
        collapsedReport.findings.some(
          (f) =>
            f.rule === "optical-grouping.collapse" &&
            f.selector === "ul#collapsed-subnav",
        ),
        "collapsed wrapped disclosure tree should trigger optical-grouping.collapse",
      );

      // Adding a group-level indent step + border-inline-start rail resolves the collapse.
      await page.addStyleTag({
        content: `ul#collapsed-subnav { margin-left: 8px; padding-left: 8px; border-left: 1px solid #999; }`,
      });
      const cuedReport = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 900, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          experimental: ["optical-grouping"],
        },
      );
      assert.equal(
        cuedReport.findings.some((f) => f.check === "optical-grouping"),
        false,
        "group-level indent and guide rail should clear optical-grouping.collapse",
      );

      // 2. Row border-bottom dividers, tall <section> bands, and wrapped rows with minimal box air -> 0 false positives.
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              body { margin: 0; font: 14px/1.5 system-ui, sans-serif; }
              .divided-list { list-style: none; margin: 0; padding: 0; }
              .divided-list li { padding-block: 10px; }
              .divided-list li:not(:last-child) { border-bottom: 1px solid #ccc; }
              .main-col { display: block; }
              .band { height: 260px; margin-bottom: 24px; padding: 16px; }
              .rail-rows { display: flex; flex-direction: column; gap: 6px; width: 220px; }
              .rail-row { padding-block: 0; }
            </style>
          </head>
          <body>
            <div class="main-col">
              <section class="band">
                <h2>Recent</h2>
                <ul class="divided-list">
                  <li><a href="#1">First item</a></li>
                  <li><a href="#2">Second item</a></li>
                </ul>
                <button type="button" style="margin-top: 8px">Show more</button>
              </section>
              <section class="band">
                <div class="rail-rows">
                  <div class="rail-row"><a href="#a">Wrapped entry title that spans two lines cleanly</a></div>
                  <div class="rail-row"><a href="#b">Another wrapped entry title that spans two lines</a></div>
                </div>
                <div style="margin-top: 4px">commit-hash</div>
              </section>
            </div>
          </body>
        </html>`);

      const cleanReport = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 900, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          experimental: ["optical-grouping"],
        },
      );
      assert.equal(
        cleanReport.findings.filter((f) => f.check === "optical-grouping")
          .length,
        0,
        "row border-bottom dividers, tall section bands, and compact wrapped rows must not false-positive",
      );
    } finally {
      await browser.close();
    }
  });

  it("detects Forced-Colors state and control-boundary loss under forcedColors: true on alpha and nightly (and strips it on beta/stable)", async () => {
    const channel = process.env.AXM_CHANNEL ?? "alpha";
    const hasAlpha = channel === "nightly" || channel === "alpha";
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 800, height: 600 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              body { margin: 16px; font: 14px/1.4 system-ui, sans-serif; }
              .surface-spotlight { background: #111; color: #fff; border: 0; padding: 6px 12px; }
              .bad-switch { display: inline-block; width: 32px; height: 18px; background: #666; border: 0; border-radius: 999px; }
              .good-switch { display: inline-block; width: 32px; height: 18px; background: #666; border: 1px solid CanvasText; border-radius: 999px; }
              .bad-seg button { background: #eee; color: #111; border: 0; padding: 6px 12px; }
              .bad-seg button[aria-pressed="true"] { background: #111; color: #fff; }
              .good-seg button { background: #eee; color: #111; border: 1px solid transparent; padding: 6px 12px; }
              .good-seg button[aria-pressed="true"] { background: #111; color: #fff; border: 2px solid CanvasText; }
              .swatch-seg button { display: inline-flex; align-items: center; gap: 6px; background: #eee; color: #111; border: 0; padding: 4px 8px; }
              .swatch-seg .swatch { display: inline-block; width: 12px; height: 12px; border: 1px solid CanvasText; }
              .swatch-seg button[aria-pressed="true"] .swatch { border-width: 2px; }
            </style>
          </head>
          <body>
            <div class="surface-spotlight" id="bad-spot">Spotlight</div>
            <button role="switch" aria-checked="true" class="bad-switch" id="bad-sw" aria-label="Bad switch"></button>
            <button role="switch" aria-checked="true" class="good-switch" id="good-sw" aria-label="Good switch"></button>
            <div class="bad-seg">
              <button type="button" id="bad-active" aria-pressed="true">88%</button>
              <button type="button" aria-pressed="false">84%</button>
            </div>
            <div class="good-seg">
              <button type="button" id="good-active" aria-pressed="true">88%</button>
              <button type="button" aria-pressed="false">84%</button>
            </div>
            <div class="swatch-seg">
              <button type="button" id="swatch-active" aria-pressed="true"><span class="swatch"></span>Dark</button>
              <button type="button" aria-pressed="false"><span class="swatch"></span>Light</button>
            </div>
          </body>
        </html>`);

      // Without forcedColors emulation, the check emits zero findings on all channels.
      const normalReport = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
        },
      );
      assert.equal(
        normalReport.findings.some((f) => f.check === "forced-colors-state"),
        false,
        "forced-colors-state should emit 0 findings when (forced-colors: active) is false",
      );
      assert.equal(
        normalReport.checkStatuses.find(
          (s) => s.check === "forced-colors-state",
        )?.status,
        hasAlpha ? "skipped" : undefined,
        hasAlpha
          ? "forced-colors-state must report CheckStatus 'skipped' when (forced-colors: active) is inactive"
          : "beta/stable builds must strip forced-colors-state from checkStatuses",
      );

      // With forcedColors: true, alpha & nightly catch all 3 boundary/state failures by default
      // (without experimental opt-in), ignore descendant swatch cues, and restore forced-colors: none.
      const fcReport = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          forcedColors: true,
        },
      );
      if (!hasAlpha) {
        assert.equal(
          fcReport.findings.some((f) => f.check === "forced-colors-state"),
          false,
          "beta/stable builds must not run alpha-channel forced-colors-state",
        );
        return;
      }
      assert.equal(
        fcReport.checkStatuses.find((s) => s.check === "forced-colors-state")
          ?.status,
        "complete",
        "forced-colors-state must report CheckStatus 'complete' when forcedColors is emulated",
      );
      assert.ok(
        fcReport.findings.some(
          (f) =>
            f.rule === "forced-colors.inverted-surface-border" &&
            f.selector === "div#bad-spot" &&
            !f.feature,
        ),
        "should flag borderless .surface-spotlight under forced-colors without a nightly feature badge",
      );
      assert.ok(
        fcReport.findings.some(
          (f) =>
            f.rule === "forced-colors.switch-boundary" &&
            f.selector === "button#bad-sw" &&
            !f.feature,
        ),
        "should flag borderless [role=switch] under forced-colors",
      );
      assert.equal(
        fcReport.findings.some((f) => f.selector === "button#good-sw"),
        false,
        "should not flag bordered [role=switch]",
      );
      assert.ok(
        fcReport.findings.some(
          (f) =>
            f.rule === "forced-colors.active-state-indistinguishable" &&
            f.selector === "button#bad-active" &&
            !f.feature,
        ),
        "should flag active toggle indistinguishable from inactive peer under forced-colors",
      );
      assert.equal(
        fcReport.findings.some((f) => f.selector === "button#good-active"),
        false,
        "should not flag active toggle with distinct forced-colors border",
      );
      assert.equal(
        fcReport.findings.some((f) => f.selector === "button#swatch-active"),
        false,
        "should not flag active toggle whose descendant swatch carries a distinct forced-colors border",
      );
      const stillActive = await page.evaluate(
        () => window.matchMedia("(forced-colors: active)").matches,
      );
      assert.equal(
        stillActive,
        false,
        "auditPage must restore forced-colors: none in finally",
      );
    } finally {
      await browser.close();
    }
  });

  it("surfaces and highlights live interaction findings inside <axm-devtools>", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 640, height: 480 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head><style>
            body { margin: 0; font-size: 1rem; }
            .tiny { width: 12px; height: 12px; padding: 0; border: 0; }
          </style></head>
          <body>
            <div style="display:flex;gap:0;margin-top:32px">
              <button id="tiny-1" class="tiny" type="button">1</button>
              <button id="tiny-2" class="tiny" type="button">2</button>
            </div>
          </body>
        </html>`);
      const overlay = await mountOverlay(page);
      await overlay.getByRole("button", { name: /Axm/ }).click();
      const rows = overlay.getByRole("tabpanel").getByRole("button");
      assert.ok((await rows.count()) >= 2);
      const firstInteractionRow = rows
        .filter({ hasText: "button#tiny-1" })
        .first();
      await firstInteractionRow.click();
      assert.equal(await overlay.locator(".hl-box").count(), 1);
      const boxTop = await overlay
        .locator(".hl-box")
        .evaluate((el) => el.getBoundingClientRect().top);
      const btnTop = await page
        .locator("#tiny-1")
        .evaluate((el) => el.getBoundingClientRect().top);
      assert.ok(
        Math.abs(boxTop - btnTop) <= 1,
        `expected highlight box on #tiny-1 (${btnTop}px), got ${boxTop}px`,
      );
    } finally {
      await browser.close();
    }
  });

  it("emulates colorScheme in auditPage and runs nightly AXM_DEVTOOLS_COLOR_CONTRAST across light, dark, and forced-colors", async () => {
    const isNightly = process.env.AXM_CHANNEL === "nightly";
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 800, height: 600 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              :root { color-scheme: light dark; }
              body {
                margin: 16px;
                font: 16px/1.5 system-ui, sans-serif;
                background: light-dark(#f7f7f7, #161513);
                color: light-dark(#1a1a1a, #e8e6e1);
              }
              .muted-dark-bug { color: light-dark(#555555, #6c665d); font-size: 13px; }
              .dim-wrap { opacity: 0.55; }
              .dim-inner { opacity: 0.72; font-size: 12px; }
              .sep { color: #b8b3ad; }
              .bg-img { background-image: linear-gradient(90deg, #000, #fff); color: #777; }
              .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); }
              pre .tok { color: #b392f0; font-size: 13px; }
            </style>
          </head>
          <body>
            <p id="ok-body">Readable body copy</p>
            <p id="dark-fail" class="muted-dark-bug">Muted metadata that fails in dark mode</p>
            <div class="dim-wrap"><span id="dim-num" class="dim-inner">02</span></div>
            <span id="dot-sep" class="sep">·</span>
            <span id="aria-hid" class="muted-dark-bug" aria-hidden="true">Hidden</span>
            <span class="sr-only"><span id="sr-nested" style="color:#eee;background:#fff">Screen reader only</span></span>
            <div style="background:#000;height:0"><span id="out-of-box" style="position:fixed;top:10px;left:10px;color:#fff">White on light canvas</span></div>
            <p id="grad" class="bg-img">Over gradient</p>
            <input id="low-input" type="text" value="Low contrast input" style="background:#f7f7f7;color:#d0d0d0;border:1px solid #999" />
            <pre><code><span class="tok">class</span> <span class="tok">export</span></code></pre>
            <pre><code><span class="tok">const</span></code></pre>
          </body>
        </html>`);

      // 1. Light mode: ok-body and dark-fail pass, nested opacity-dimmed #dim-num fails, decorative/aria-hidden/gradient skipped.
      const lightRep = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          colorScheme: "light",
          experimental: ["color-contrast"],
        },
      );

      // 2. Dark mode: colorScheme: "dark" activates light-dark() dark branch and restores default afterward.
      const darkRep = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          colorScheme: "dark",
          experimental: ["color-contrast"],
        },
      );
      assert.equal(
        await page.evaluate(
          () => window.matchMedia("(prefers-color-scheme: dark)").matches,
        ),
        false,
        "auditPage must restore prefers-color-scheme after colorScheme emulation",
      );

      if (!isNightly) {
        assert.equal(
          darkRep.checkStatuses.find((s) => s.check === "color-contrast")
            ?.status,
          "unsupported",
          "non-nightly builds must report color-contrast as unsupported",
        );
        return;
      }

      assert.equal(
        lightRep.findings.some((f) => f.selector === "p#ok-body"),
        false,
      );
      assert.equal(
        lightRep.findings.some((f) => f.selector === "p#dark-fail"),
        false,
        "p#dark-fail should pass in light mode",
      );
      assert.ok(
        lightRep.findings.some(
          (f) =>
            f.rule === "color-contrast.opacity-dimmed" &&
            f.selector === "span#dim-num" &&
            f.feature === "AXM_DEVTOOLS_COLOR_CONTRAST",
        ),
        "nested opacity-dimmed text must be flagged with color-contrast.opacity-dimmed",
      );
      assert.equal(
        lightRep.findings.some(
          (f) =>
            f.selector === "span#dot-sep" ||
            f.selector === "span#aria-hid" ||
            f.selector === "span#sr-nested" ||
            f.selector === "p#grad",
        ),
        false,
        "decorative punctuation, aria-hidden, sr-only descendants, and background-image elements must be skipped",
      );
      assert.ok(
        lightRep.findings.some(
          (f) =>
            f.rule === "color-contrast.apca-text" &&
            f.selector === "span#out-of-box" &&
            f.severity === "error",
        ),
        "fixed-position text outside a 0-height dark ancestor must composite against the painted canvas, not the ancestor",
      );

      // In dark mode, p#dark-fail and input#low-input drop below APCA error floor,
      // and each separate <pre> deduplicates its own .tok spans independently.
      assert.ok(
        darkRep.findings.some(
          (f) =>
            f.rule === "color-contrast.apca-text" &&
            f.selector === "p#dark-fail" &&
            f.severity === "error",
        ),
        "dark-mode polarity collapse on p#dark-fail must trigger color-contrast.apca-text error",
      );
      assert.ok(
        lightRep.findings.some(
          (f) =>
            f.rule === "color-contrast.apca-text" &&
            f.selector === "input#low-input" &&
            f.severity === "error",
        ),
        "rendered <input value> text must be checked for APCA contrast",
      );
      const tokFindings = darkRep.findings.filter(
        (f) => f.selector === "span.tok",
      );
      assert.equal(
        tokFindings.length,
        2,
        "identical syntax tokens should deduplicate within each <pre> without colliding across separate <pre> blocks",
      );
      assert.equal(
        (tokFindings[0]!.evidence as { occurrences?: number }).occurrences,
        2,
      );

      // 3. auditUrl applies colorScheme BEFORE navigation so boot-time matchMedia scripts observe it.
      await page.route("http://boot-scheme.local/", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html><html><head><style>
            body { margin: 0; font-size: 16px; background: #fff; color: #111; }
            html[data-boot-dark="true"] body { background: #161513; color: #6c665d; }
          </style><script>
            if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
              document.documentElement.setAttribute("data-boot-dark", "true");
            }
          </script></head><body><p id="boot-text">Boot dark test</p></body></html>`,
        }),
      );
      const urlDark = await auditUrl(
        page,
        "http://boot-scheme.local/",
        [{ name: "desktop-800", width: 800, height: 600, fontScale: 1 }],
        {
          interaction: false,
          probe: false,
          checkLatch: false,
          colorScheme: "dark",
          experimental: ["color-contrast"],
        },
      );
      assert.ok(
        urlDark.reports[0]!.findings.some(
          (f) => f.check === "color-contrast" && f.selector === "p#boot-text",
        ),
        "auditUrl must emulate colorScheme before page.goto so boot-time matchMedia scripts observe dark mode",
      );

      // 4. Direct text inside <body>, -webkit-text-fill-color, empty input ::placeholder (with its own font-size),
      //    display: contents direct text, and symbol-only interactive button labels are all audited.
      await page.setContent(`<!doctype html><html><head><style>
        #bad-ph::placeholder { font-size: 12px; color: #b4b4b4; opacity: 1; }
      </style></head><body style="color:#eee;background:#fff">
        Unreadable body text
        <span id="fill-override" style="color:#000;-webkit-text-fill-color:#fff;background:#fff">Fill override</span>
        <input id="bad-ph" type="text" placeholder="Email" style="font-size:24px;background:#fff;color:#111;border:1px solid #999" />
        <div id="contents-text" style="display:contents;color:#fff">Unreadable contents text</div>
        <button id="plus-btn" type="button" style="color:#fff;background:#fff;border:1px solid #999">+</button>
        <div style="visibility:hidden"><span id="vis-override" style="visibility:visible;color:#fff;background:#fff">Visible inside hidden</span></div>
      </body></html>`);
      const bodyTextRep = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          experimental: ["color-contrast"],
        },
      );
      assert.ok(
        bodyTextRep.findings.some(
          (f) => f.rule === "color-contrast.apca-text" && f.selector === "body",
        ),
        "direct text children of <body> must be audited for APCA contrast",
      );
      assert.ok(
        bodyTextRep.findings.some(
          (f) =>
            f.rule === "color-contrast.apca-text" &&
            f.selector === "span#fill-override",
        ),
        "-webkit-text-fill-color override must be evaluated instead of raw color",
      );
      assert.ok(
        bodyTextRep.findings.some(
          (f) =>
            f.check === "color-contrast" &&
            f.selector === "input#bad-ph" &&
            f.severity === "error",
        ),
        "visible ::placeholder text must use ::placeholder typography thresholds (12px error, not 24px warning)",
      );
      assert.ok(
        bodyTextRep.findings.some(
          (f) =>
            f.check === "color-contrast" &&
            f.selector === "div#contents-text" &&
            f.severity === "error",
        ),
        "direct text inside display: contents elements must be audited",
      );
      assert.ok(
        bodyTextRep.findings.some(
          (f) =>
            f.check === "color-contrast" &&
            f.selector === "button#plus-btn" &&
            f.severity === "error",
        ),
        "symbol-only interactive button labels like '+' must not be skipped as decorative punctuation",
      );
      assert.ok(
        bodyTextRep.findings.some(
          (f) =>
            f.check === "color-contrast" &&
            f.selector === "span#vis-override" &&
            f.severity === "error",
        ),
        "visibility: visible child inside visibility: hidden ancestor must still be audited",
      );

      // Propagated body background stays undimmed on canvas while body opacity dims child text.
      await page.setContent(
        `<!doctype html><html><body style="background:#000;color:#fff;opacity:0.5"><p id="body-op">Dimmed on black canvas</p></body></html>`,
      );
      const bodyOpRep = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          experimental: ["color-contrast"],
        },
      );
      assert.ok(
        bodyOpRep.findings.some(
          (f) =>
            f.rule === "color-contrast.opacity-dimmed" &&
            f.selector === "p#body-op" &&
            f.severity === "error",
        ),
        "propagated body background must not be dimmed by body opacity",
      );

      // 5. Distinguish escape-hatch overrides inside an @design-axioms/color surface from un-axiomatized regions.
      await page.setContent(`<!doctype html><html><head><style>
        .surface-card {
          --axm-text-strong: #1a1a1a;
          --axm-text-subtle: #444444;
          background: #f7f7f7;
          color: var(--axm-text-strong);
        }
      </style></head><body style="background:#f7f7f7;color:#1a1a1a">
        <div class="surface-card">
          <p id="axm-escape" style="color:#cccccc">Hardcoded override on solved surface</p>
        </div>
        <p id="plain-fail" style="color:#cccccc">Un-axiomatized low contrast</p>
      </body></html>`);
      const diagRep = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          experimental: ["color-contrast"],
        },
      );
      const escapeFinding = diagRep.findings.find(
        (f) => f.selector === "p#axm-escape",
      );
      assert.equal(escapeFinding?.rule, "color-contrast.escape-hatch");
      assert.equal(
        (escapeFinding?.evidence as { diagnosis?: string })?.diagnosis,
        "color-escape-hatch",
      );
      assert.equal(
        (escapeFinding?.evidence as { solvedColorContext?: boolean })
          ?.solvedColorContext,
        true,
      );
      const plainFinding = diagRep.findings.find(
        (f) => f.selector === "p#plain-fail",
      );
      assert.equal(plainFinding?.rule, "color-contrast.apca-text");
      assert.equal(
        (plainFinding?.evidence as { diagnosis?: string })?.diagnosis,
        "unaxiomatized-color",
      );
      assert.equal(
        (plainFinding?.evidence as { solvedColorContext?: boolean })
          ?.solvedColorContext,
        false,
      );

      // 6. Under forced-colors: active, color-contrast records CheckStatus "skipped".
      const fcRep = await auditPage(
        page,
        { name: "desktop-800", width: 800, height: 600, fontScale: 1 },
        {
          interaction: false,
          checkLatch: false,
          forcedColors: true,
          experimental: ["color-contrast"],
        },
      );
      assert.equal(
        fcRep.checkStatuses.find((s) => s.check === "color-contrast")?.status,
        "skipped",
        "color-contrast must report CheckStatus 'skipped' under forced-colors: active",
      );
    } finally {
      await browser.close();
    }
  });
});
