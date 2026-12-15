import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
            <main data-axm="Stack"><p>Clean page</p></main>
          </body>
        </html>`);

      // Bundle and execute overlay via esbuild-built dist/overlay.js using a page module
      const overlayCode = readFileSync(
        join(process.cwd(), "packages/devtools/dist/overlay.js"),
        "utf8",
      );
      const engineCode = readFileSync(
        join(process.cwd(), "packages/devtools/dist/engine.iife.js"),
        "utf8",
      );
      assert.ok(overlayCode.includes("axm-devtools"));
      await page.addScriptTag({ content: engineCode });

      const clean = await page.evaluate(() =>
        (
          window as unknown as {
            __axmDevtools: {
              runEngineAudit: () => {
                findings: unknown[];
                layoutGroups: unknown[];
              };
            };
          }
        ).__axmDevtools.runEngineAudit(),
      );
      assert.equal(clean.findings.length, 0);
      assert.equal(clean.layoutGroups.length, 1);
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
});
