import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Page } from "@playwright/test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { join } from "node:path";

async function mountOverlay(page: Page) {
  const bundle = buildSync({
    entryPoints: ["packages/devtools/dist/overlay.js"],
    bundle: true,
    write: false,
    globalName: "overlay",
  });
  await page.addScriptTag({
    content: `${bundle.outputFiles[0].text}\noverlay.mountAxiomaticDevtools();`,
  });
  return page.locator("axm-devtools");
}

describe("nightly experimental checks & <axm-devtools> overlay", () => {
  it("mounts <axm-devtools> Shadow DOM overlay without polluting host findings", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1024, height: 600 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head><style>body { margin: 0; font-size: 1rem; }</style></head>
          <body>
            <main data-axm="Stack"><div data-axm="Grid">Clean page</div></main>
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

      const tags = await overlay
        .locator(".hl-tag:visible")
        .evaluateAll((labels) =>
          labels.map((label) => label.getBoundingClientRect().toJSON()),
        );
      assert.equal(tags.length, 3);
      for (const tag of tags) {
        assert.ok(tag.top >= 0 && tag.left >= 0 && tag.right <= 1024);
      }
      assert.ok(
        tags[0].right <= tags[1].left,
        "nested labels should not overlap",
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

  it("detects sticky-viewport share/scroll-padding and sibling-coherence divergence", async () => {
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
              body { margin: 0; font-size: 1rem; }
              header { position: sticky; top: 0; height: 150px; width: 100%; }
            </style>
          </head>
          <body>
            <header class="topbar">Tall sticky bar (30% of 500px)</header>
            <ul id="delegates">
              <li><div class="head" data-axm="Switcher" data-axm-arrangement="row">A</div></li>
              <li><div class="head" data-axm="Switcher" data-axm-arrangement="column">B</div></li>
              <li><div class="head" data-axm="Switcher" data-axm-arrangement="column">C</div></li>
            </ul>
          </body>
        </html>`);

      // Run both checks directly in browser context when nightly build exists
      const expStickyPath = join(
        process.cwd(),
        "packages/devtools/dist/experimental/sticky-viewport.js",
      );
      const expSiblingPath = join(
        process.cwd(),
        "packages/devtools/dist/experimental/sibling-coherence.js",
      );
      if (process.env.AXM_CHANNEL !== "nightly") {
        // Stable build must not emit experimental artifacts
        assert.throws(() => readFileSync(expStickyPath, "utf8"));
        return;
      }

      const stickySrc = readFileSync(expStickyPath, "utf8").replace(
        /export\s*\{[^}]*\};?/g,
        "window.__sticky = checkStickyViewport;",
      );
      const siblingSrc = readFileSync(expSiblingPath, "utf8").replace(
        /export\s*\{[^}]*\};?/g,
        "window.__sibling = checkSiblingCoherence;",
      );
      await page.addScriptTag({ content: stickySrc });
      await page.addScriptTag({ content: siblingSrc });

      const results = await page.evaluate(() => ({
        sticky: (
          window as unknown as { __sticky: () => Array<{ rule: string }> }
        ).__sticky(),
        sibling: (
          window as unknown as {
            __sibling: () => Array<{
              rule: string;
              evidence: { rowCount: number; columnCount: number };
            }>;
          }
        ).__sibling(),
      }));

      assert.ok(
        results.sticky.some((f) => f.rule === "sticky-viewport.share"),
        "should flag 150/500 = 30% sticky viewport share",
      );
      assert.ok(
        results.sticky.some((f) => f.rule === "sticky-viewport.scroll-padding"),
        "should flag scroll-padding-top 40px < sticky height 150px",
      );
      assert.equal(results.sibling.length, 1);
      assert.equal(results.sibling[0].evidence.rowCount, 1);
      assert.equal(results.sibling[0].evidence.columnCount, 2);
    } finally {
      await browser.close();
    }
  });

  it("detects optical-grouping-collapse when interactive row hit-box air swamps Stack(fused) contrast", async () => {
    const expOpticalPath = join(
      process.cwd(),
      "packages/devtools/dist/experimental/optical-grouping.js",
    );
    if (process.env.AXM_CHANNEL !== "nightly") {
      assert.throws(() => readFileSync(expOpticalPath, "utf8"));
      return;
    }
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
              .unit { display: flex; flex-direction: column; row-gap: 2px; margin-top: 6px; }
              .row-btn { display: flex; align-items: center; min-height: 28px; border: 0; background: none; padding: 0; font: inherit; }
            </style>
          </head>
          <body>
            <div id="rack">
              <div id="proj-bench" class="unit" data-axm="Stack" data-axm-attachment="fused">
                <button class="row-btn">bench</button>
                <button class="row-btn">web</button>
              </div>
              <div id="proj-daily" class="unit" data-axm="Stack" data-axm-attachment="fused">
                <button class="row-btn">daily</button>
                <button class="row-btn">web</button>
              </div>
            </div>
          </body>
        </html>`);

      const opticalSrc = readFileSync(expOpticalPath, "utf8").replace(
        /export\s*\{[^}]*\};?/g,
        "window.__optical = checkOpticalGrouping;",
      );
      await page.addScriptTag({ content: opticalSrc });

      const findings = await page.evaluate(() =>
        (
          window as unknown as {
            __optical: () => Array<{
              rule: string;
              selector: string;
              evidence: { opticalRatio: number; hitAirInPx: number };
            }>;
          }
        ).__optical(),
      );
      assert.ok(
        findings.some(
          (f) =>
            f.rule === "optical-grouping.collapse" &&
            f.selector.includes("div#proj-bench"),
        ),
        `expected optical-grouping.collapse on div#proj-bench, got ${JSON.stringify(findings)}`,
      );
      assert.ok(findings[0].evidence.hitAirInPx >= 8);
      assert.ok(findings[0].evidence.opticalRatio < 1.5);
    } finally {
      await browser.close();
    }
  });
});
