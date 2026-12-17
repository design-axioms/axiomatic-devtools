import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { auditPage } from "../packages/devtools/playwright.ts";

describe("@design-axioms/devtools v0 engine", () => {
  it("detects document overflow, container overflow, fixed px fonts, and open gap inversions", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              html, body { margin: 0; font-size: 14px; }
              .wide-offender { width: 520px; height: 20px; }
              .tight-box { width: 100px; overflow: hidden; white-space: nowrap; }
              .ellipsized { width: 100px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
              .visible-ellipsis { width: 100px; overflow: visible; white-space: nowrap; text-overflow: ellipsis; }
              .outer { display: flex; flex-direction: column; row-gap: 8px; }
              .inner { display: flex; flex-direction: column; row-gap: 24px; }
            </style>
          </head>
          <body>
            <div id="offender" class="wide-offender">overflows 390px</div>
            <div id="clipped" class="tight-box">This unbreakable text spills past 100px</div>
            <div id="truncated" class="ellipsized">Intentional ellipsis truncation should not warn</div>
            <div id="unclipped-ellipsis" class="visible-ellipsis"><span>Spills out even though text-overflow is ellipsis</span></div>
            <div id="outer-stack" class="outer" data-axm="Stack">
              <div id="inner-stack" class="inner" data-axm="Stack">
                <span>Item A</span>
                <span>Item B</span>
              </div>
              <span>Outer sibling</span>
            </div>
          </body>
        </html>`);

      const report = await auditPage(
        page,
        { name: "mobile-390", width: 390, height: 600, fontScale: 1 },
        { interaction: false, checkLatch: false },
      );

      assert.ok(report.engine.documentOverflowPx >= 120);
      assert.ok(
        report.findings.some(
          (f) =>
            f.check === "overflow-document" && f.selector === "div#offender",
        ),
        "should attribute document overflow to div#offender",
      );
      assert.ok(
        report.findings.some(
          (f) =>
            f.check === "overflow-container" && f.selector === "div#clipped",
        ),
        "should detect container-level overflow on div#clipped",
      );
      assert.equal(
        report.findings.some(
          (f) =>
            f.check === "overflow-container" && f.selector === "div#truncated",
        ),
        false,
        "should not warn on intentional text-overflow: ellipsis with clipping overflow",
      );
      assert.ok(
        report.findings.some(
          (f) =>
            f.check === "overflow-container" &&
            f.selector === "div#unclipped-ellipsis",
        ),
        "should still warn when text-overflow: ellipsis is paired with overflow-x: visible",
      );
      assert.ok(
        report.findings.some((f) => f.check === "zoom-readiness"),
        "should flag fixed px font-size with 0 rem rules",
      );
      assert.ok(
        report.findings.some(
          (f) =>
            f.check === "gap-inversion" &&
            f.selector.includes("div#inner-stack"),
        ),
        "should flag inner rowGap (24px) > outer rowGap (8px) without enclosure",
      );
    } finally {
      await browser.close();
    }
  });

  it("maps @design-axioms/interaction AuditReport results into unified findings and runs under strict CSP", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.route("http://csp.local/", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          headers: {
            "Content-Security-Policy":
              "default-src 'self'; style-src 'self' 'unsafe-inline'",
          },
          body: `<!doctype html>
            <html>
              <head><style>body { font-size: 1rem; }</style></head>
              <body>
                <button><a href="#nested">Nested interactive violation</a></button>
              </body>
            </html>`,
        }),
      );
      await page.goto("http://csp.local/");
      const report = await auditPage(
        page,
        { name: "desktop-1024", width: 1024, height: 600, fontScale: 1 },
        { interaction: true, checkLatch: false },
      );
      assert.ok(
        report.interactionFindingCount >= 1,
        "should count fail/warn entries from AuditReport.results",
      );
      assert.ok(
        report.findings.some(
          (f) =>
            f.check === "interaction" &&
            f.rule === "interaction.no-nested-interactive" &&
            f.severity === "error",
        ),
        `expected interaction.no-nested-interactive error, got ${JSON.stringify(report.findings)}`,
      );
    } finally {
      await browser.close();
    }
  });
});
