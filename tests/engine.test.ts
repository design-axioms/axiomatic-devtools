import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { mapInteractionSnapshot } from "../packages/devtools/engine.ts";
import {
  auditPage,
  auditUrl,
  DEFAULT_VIEWPORTS,
} from "../packages/devtools/playwright.ts";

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
              <head><style>
                body { font-size: 1rem; }
                .tiny { width: 12px; height: 12px; padding: 0; border: 0; }
              </style></head>
              <body>
                <button><a id="nested-link" href="#nested">Nested interactive violation</a></button>
                <div style="display:flex;gap:0;margin-top:40px">
                  <button id="tiny-a" class="tiny" type="button">A</button>
                  <button id="tiny-b" class="tiny" type="button">B</button>
                </div>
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
        report.interactionFindingCount >= 3,
        "should report per-element interaction findings across rules",
      );
      assert.ok(
        report.findings.some(
          (f) =>
            f.check === "interaction" &&
            f.rule === "interaction.no-nested-interactive" &&
            f.selector === "a#nested-link" &&
            f.severity === "error",
        ),
        `expected interaction.no-nested-interactive error on a#nested-link, got ${JSON.stringify(report.findings)}`,
      );
      assert.ok(
        report.findings.some(
          (f) =>
            f.check === "interaction" &&
            f.rule === "interaction.target-size-minimum" &&
            f.selector === "button#tiny-a",
        ),
        "should preserve exact element selector for WCAG 2.5.8 target failures",
      );
      assert.ok(
        report.findings.some(
          (f) =>
            f.check === "interaction" &&
            f.rule === "interaction.target-size-minimum" &&
            f.selector === "button#tiny-b",
        ),
        "should report each failing target individually instead of collapsing to body",
      );
      // Unified single-bundle injection: no separate __axmLoadedAuditor global needed.
      assert.equal(
        await page.evaluate(() =>
          Boolean(
            (window as unknown as { __axmLoadedAuditor?: unknown })
              .__axmLoadedAuditor,
          ),
        ),
        false,
        "interaction checks should run inside the unified engine.iife.js bundle without double injection",
      );
    } finally {
      await browser.close();
    }
  });

  it("scans adoptedStyleSheets in checkZoomReadiness and completes auditUrl on pages with active polling", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.route("http://poll.local/**", (route) => {
        if (route.request().url().endsWith("/poll")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html>
            <html>
              <head>
                <script>
                  const sheet = new CSSStyleSheet();
                  sheet.replaceSync('body { font-size: 14px; } p { font-size: 13px; }');
                  document.adoptedStyleSheets = [sheet];
                  setInterval(() => { fetch('/poll').catch(() => {}); }, 250);
                </script>
              </head>
              <body><p>Adopted stylesheet + polling app</p></body>
            </html>`,
        });
      });

      const result = await auditUrl(
        page,
        "http://poll.local/",
        [{ name: "desktop-1024", width: 1024, height: 600, fontScale: 1 }],
        { interaction: false, checkLatch: false, navigationTimeoutMs: 5000 },
      );
      const report = result.reports[0];
      assert.ok(report);
      assert.equal(report.engine.zoomReadiness.pxFontRuleCount, 2);
      assert.equal(report.engine.zoomReadiness.remRuleCount, 0);
      assert.ok(
        report.findings.some((f) => f.rule === "zoom-readiness.px-only"),
        "checkZoomReadiness should detect fixed px font-size rules declared in adoptedStyleSheets",
      );
    } finally {
      await browser.close();
    }
  });

  it("maps first-class per-element interaction AuditFinding[] 1:1 with non-enumerable element refs", () => {
    const fakeEl = { tagName: "A" } as unknown as Element;
    const mapped = mapInteractionSnapshot({
      surface: {
        stops: [],
        overlays: [],
        regions: [],
        scrollRegions: [],
        pointerCursorSuspects: [],
      },
      results: [],
      spacing: {
        totalStops: 0,
        hardFailures: [],
        coarseWarnings: [],
        issues: [],
      },
      hashAudit: {
        linksChecked: 0,
        malformedFragments: [],
        missingTargets: [],
        nonFocusableTargets: [],
        missingArrivalStyle: [],
        focusVisibleOnlyAdvisories: [],
        missingScrollMargin: [],
      },
      switchStats: {
        hasGroups: false,
        groupCount: 0,
        stopCount: 0,
        flatStepsWorst: 0,
        flatStepsAvg: "0",
        groupStepsWorst: 0,
        groupStepsAvg: "0",
      },
      findings: [
        {
          rule: "no-nested-interactive",
          subrule: "nested-interactive",
          severity: "error",
          category: "normative-spec",
          scope: "static",
          selector: "a#nested-link",
          label: "Nested inside Outer",
          message: "Nested interactive control: Nested inside Outer.",
          evidence: { ancestorSelector: "button#outer-btn" },
          el: fakeEl,
        },
      ],
    });

    assert.equal(mapped.length, 1);
    const finding = mapped[0]!;
    assert.equal(finding.check, "interaction");
    assert.equal(finding.rule, "interaction.no-nested-interactive");
    assert.equal(finding.severity, "error");
    assert.equal(finding.confidence, "confirmed");
    assert.equal(finding.selector, "a#nested-link");
    assert.equal(finding.element, fakeEl);
    assert.equal(
      Object.prototype.propertyIsEnumerable.call(finding, "element"),
      false,
      "element handle must stay non-enumerable for JSON / Playwright IPC safety",
    );
    assert.deepEqual(finding.evidence, {
      rule: "no-nested-interactive",
      subrule: "nested-interactive",
      category: "normative-spec",
      scope: "static",
      label: "Nested inside Outer",
      ancestorSelector: "button#outer-btn",
    });
  });

  it("keeps rendered [inert] subtrees in layout telemetry and waits for responsive CSS transitions before auditing", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1024, height: 600 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              body { margin: 0; font-size: 1rem; }
              .btn { width: 12px; height: 12px; padding: 0; border: 0; transition: width 150ms linear, height 150ms linear; }
              @media (max-width: 600px) {
                .btn { width: 44px; height: 44px; }
              }
            </style>
          </head>
          <body>
            <main inert data-axm="Stack" id="bg-stack">
              <div>Background A</div>
              <div>Background B</div>
            </main>
            <div style="display:flex;gap:16px;margin-top:20px">
              <button id="t1" class="btn" type="button">One</button>
              <button id="t2" class="btn" type="button">Two</button>
            </div>
          </body>
        </html>`);

      const report = await auditPage(
        page,
        { name: "mobile-390", width: 390, height: 600, fontScale: 1 },
        { interaction: true, checkLatch: false },
      );

      assert.ok(
        report.engine.layoutGroups.some((g) => g.selector === "main#bg-stack"),
        "rendered [inert] layout groups must remain visible to layout telemetry",
      );
      assert.equal(
        report.findings.some(
          (f) => f.rule === "interaction.target-size-minimum",
        ),
        false,
        "auditPage should wait for responsive CSS transitions to settle at 44x44px before auditing target sizes",
      );
    } finally {
      await browser.close();
    }
  });

  it("emulates @media (pointer: coarse) for mobile-390 and restores fine pointer after auditPage", async () => {
    const mobile = DEFAULT_VIEWPORTS.find((v) => v.name === "mobile-390");
    assert.equal(mobile?.pointer, "coarse");

    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1024, height: 600 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              body { margin: 0; font-size: 1rem; }
              .probe { width: 200px; height: 24px; border: 0; padding: 0; display: block; }
              .coarse-only { display: none; }
              @media (pointer: coarse) {
                .probe { width: 44px; height: 44px; }
                .coarse-only { display: block; }
              }
            </style>
          </head>
          <body>
            <div data-axm="Stack" style="display:flex;flex-direction:column;row-gap:8px">
              <button id="p1" class="probe" type="button">Row 1</button>
              <button id="p2" class="probe" type="button">Row 2</button>
              <div id="coarse-marker" class="coarse-only" data-axm="Shelf">Coarse active</div>
            </div>
          </body>
        </html>`);

      assert.equal(
        await page.evaluate(
          () => window.matchMedia("(pointer: coarse)").matches,
        ),
        false,
      );

      const coarseReport = await auditPage(
        page,
        {
          name: "mobile-390",
          width: 390,
          height: 844,
          fontScale: 1,
          pointer: "coarse",
        },
        { interaction: true, checkLatch: true },
      );

      assert.ok(
        coarseReport.engine.layoutGroups.some(
          (g) => g.selector === "div#coarse-marker",
        ),
        "expected @media (pointer: coarse) rules to activate during coarse-pointer auditPage",
      );
      assert.equal(
        coarseReport.findings.some(
          (f) => f.rule === "interaction.target-size-minimum",
        ),
        false,
        "44x44px coarse-expanded buttons should pass interaction target checks",
      );

      // Coarse pointer emulation must be cleanly restored after auditPage returns,
      // while preserving the requested viewport dimensions for subsequent assertions.
      assert.equal(
        await page.evaluate(
          () => window.matchMedia("(pointer: coarse)").matches,
        ),
        false,
        "expected pointer regime to return to fine after auditPage finishes",
      );
      assert.equal(
        await page.evaluate(() => window.innerWidth),
        390,
        "expected auditPage to preserve the requested 390px viewport width after clearing coarse CDP metrics",
      );
    } finally {
      await browser.close();
    }
  });

  it("surfaces scrollable-region-focusable from interaction@alpha.8 and maps static normative warnings to observed confidence", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 600 },
      });
      await page.setContent(`<!doctype html>
        <html>
          <head>
            <style>
              body { margin: 0; font-size: 1rem; }
              #bare-scroll { width: 200px; overflow-x: auto; white-space: nowrap; }
              #wide-inner { width: 600px; }
              .tiny { width: 12px; height: 12px; padding: 0; border: 0; }
            </style>
          </head>
          <body>
            <div id="bare-scroll"><div id="wide-inner">Wide unfocusable scroll content</div></div>
            <div style="display:flex;gap:0;margin-top:24px">
              <button id="t1" class="tiny" type="button">1</button>
              <button id="t2" class="tiny" type="button">2</button>
            </div>
          </body>
        </html>`);

      const report = await auditPage(
        page,
        { name: "mobile-390", width: 390, height: 600, fontScale: 1 },
        { interaction: true, checkLatch: false },
      );

      const scrollFinding = report.findings.find(
        (f) => f.rule === "interaction.scrollable-region-focusable",
      );
      assert.ok(
        scrollFinding,
        "expected scrollable-region-focusable finding for bare overflowing scrollport",
      );
      assert.equal(scrollFinding.severity, "warning");
      assert.equal(
        scrollFinding.confidence,
        "observed",
        "static normative warning must map to observed confidence rather than confirmed",
      );

      const targetError = report.findings.find(
        (f) =>
          f.rule === "interaction.target-size-minimum" &&
          f.severity === "error",
      );
      assert.ok(targetError, "expected hard target-size-minimum error");
      assert.equal(
        targetError.confidence,
        "confirmed",
        "normative error must map to confirmed confidence",
      );
    } finally {
      await browser.close();
    }
  });

  it("keeps auditPage() probe: false by default (CheckStatus skipped) and runs Layer 1b probes via auditPage({ probe: true }) and auditUrl()", async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
      });
      await page.route("http://layer1b.local/", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html",
          body: `<!doctype html>
            <html>
              <head>
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <style>
                  body { margin: 0; font-size: 1rem; }
                  button { min-width: 44px; min-height: 44px; }
                  #mobile-drawer-btn { display: none; }
                  @media (max-width: 500px) { #mobile-drawer-btn { display: inline-block; } }
                </style>
              </head>
              <body>
                <button type="button" id="desktop-pop-btn" popovertarget="desktop-pop">Desktop</button>
                <div id="desktop-pop" popover="auto" role="dialog" aria-label="Desktop">
                  <button type="button">Close me</button>
                </div>
                <button type="button" id="mobile-drawer-btn" aria-controls="broken-drawer" aria-expanded="false"
                  onclick="document.getElementById('broken-drawer').style.display='block'; this.setAttribute('aria-expanded','true')">
                  Drawer
                </button>
                <div id="broken-drawer" role="dialog" aria-label="Broken drawer" style="display:none">
                  <button type="button">Inside</button>
                </div>
              </body>
            </html>`,
        }),
      );

      await page.goto("http://layer1b.local/");

      // 1. auditPage() defaults to probe: false and records CheckStatus "skipped"
      const staticOnly = await auditPage(
        page,
        { name: "desktop-1280", width: 1280, height: 800, fontScale: 1 },
        { interaction: true, checkLatch: false },
      );
      assert.equal(staticOnly.interactionProbes, undefined);
      assert.equal(
        staticOnly.checkStatuses.find((s) => s.check === "interaction-probes")
          ?.status,
        "skipped",
      );

      // 2. auditPage({ probe: true }) runs Layer 1b probes reusing the bundled interaction auditor
      const probed = await auditPage(
        page,
        { name: "desktop-1280", width: 1280, height: 800, fontScale: 1 },
        { interaction: true, probe: true, checkLatch: false },
      );
      assert.equal(
        await page.evaluate(
          () =>
            window.__axmLoadedAuditor ===
            window.__axmDevtools?.interactionAuditor,
        ),
        true,
        "probe: true should reuse the interactionAuditor bundled inside engine.iife.js instead of double-injecting",
      );
      assert.equal(probed.interactionProbes?.resizeChecked, true);
      assert.equal(probed.interactionProbes?.overlayProbed, true);
      assert.equal(
        probed.interactionProbes?.overlayTriggerKey,
        "#desktop-pop-btn",
      );
      assert.equal(
        probed.checkStatuses.find((s) => s.check === "interaction-probes")
          ?.status,
        "complete",
      );
      assert.equal(
        probed.findings.some(
          (f) => f.rule === "interaction.native-close-request",
        ),
        false,
        "valid native popover should pass CloseRequest probe",
      );

      // 3. auditUrl() defaults to probe: true, runs resize once, and probes newly visible mobile drawer
      const multi = await auditUrl(
        page,
        "http://layer1b.local/",
        [
          { name: "desktop-1280", width: 1280, height: 800, fontScale: 1 },
          {
            name: "mobile-390",
            width: 390,
            height: 844,
            fontScale: 1,
            pointer: "coarse",
          },
        ],
        { checkLatch: false },
      );
      const desktopRep = multi.reports[0]!;
      const mobileRep = multi.reports[1]!;
      assert.equal(desktopRep.interactionProbes?.resizeChecked, true);
      assert.equal(
        mobileRep.interactionProbes?.resizeChecked,
        false,
        "auditUrl() should run state-survives-resize once per sweep",
      );
      assert.equal(
        mobileRep.interactionProbes?.overlayTriggerKey,
        "#mobile-drawer-btn",
        "auditUrl() should deduplicate desktop trigger and probe newly visible mobile drawer",
      );
      assert.ok(
        mobileRep.findings.some(
          (f) =>
            f.rule === "interaction.native-close-request" &&
            f.severity === "error",
        ),
        "broken custom mobile drawer ignoring Escape must fail Layer 1b probe in auditUrl()",
      );

      // 4. Explicit probe: false takes precedence even when probeClicks: true
      const optedOut = await auditPage(
        page,
        { name: "desktop-1280", width: 1280, height: 800, fontScale: 1 },
        {
          interaction: true,
          probe: false,
          probeClicks: true,
          checkLatch: false,
        },
      );
      assert.equal(optedOut.interactionProbes, undefined);
      assert.equal(
        optedOut.checkStatuses.find((s) => s.check === "interaction-probes")
          ?.status,
        "skipped",
      );

      // 5. Resize probing must not mask a permanent narrow-width layout latch
      await page.setContent(`<!doctype html>
        <html>
          <head><style>body { margin: 0; font-size: 1rem; }</style></head>
          <body>
            <div id="latched" data-axm="Switcher" data-axm-arrangement="row">
              <span>A</span><span>B</span>
            </div>
            <script>
              const el = document.getElementById("latched");
              window.addEventListener("resize", () => {
                if (window.innerWidth <= 500) {
                  el.setAttribute("data-axm-arrangement", "column");
                }
              });
            </script>
          </body>
        </html>`);
      const latchedReport = await auditPage(
        page,
        { name: "desktop-1280", width: 1280, height: 800, fontScale: 1 },
        { interaction: true, probe: true, checkLatch: true },
      );
      assert.ok(
        latchedReport.findings.some(
          (f) =>
            f.check === "layout-latch" &&
            f.rule === "layout.path-independence-latch",
        ),
        "layout-latch must capture baseline before resize probe runs so permanent latches are still detected",
      );
    } finally {
      await browser.close();
    }
  });
});
