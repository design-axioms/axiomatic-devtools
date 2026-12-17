# `@design-axioms/devtools`

Cross-pillar audit engine, Playwright runner, live browser overlay, and CLI for Axiomatic (`@design-axioms/color`, `@design-axioms/layout`, `@design-axioms/interaction`).

## Stable checks

1. **Overflow attribution (`overflow-document`, `overflow-container`)** — identifies outermost visible elements extending past the viewport and non-scrollable containers whose content spills past `clientWidth`.
2. **Zoom readiness (`zoom-readiness`)** — inspects stylesheet `px` vs. `rem` usage and verifies real `200%` root font-size scaling delta across viewports.
3. **Spacing Algebra & Layout telemetry (`gap-inversion`)** — reports live `[data-axm]` group state (`Stack`, `Shelf`, `Cluster`, `Switcher`, `Grid`, `PairList`, `Shell`, `InlineSwitcher`) and flags open vertical nesting where `inner rowGap > outer rowGap` without an intervening `[data-axm-enclosure]`.
4. **Path-independence latch & `ResizeObserver` loop detection (`layout-latch`, `resize-observer-loop`)** — sweeps viewport width away and back to verify mode-independent convergence.
5. **Unified Interaction audit (`interaction`)** — runs `@design-axioms/interaction`'s visible-only target and accessibility auditor alongside layout checks.

## Nightly experimental checks (`@design-axioms/devtools@nightly`)

Nightly builds compile in experimental checks behind explicit opt-in activation (`--experimental` in the CLI, `{ experimental: true | [...] }` in `runEngineAudit` / `auditPage` / `auditUrl`, or the **Nightly** toggle in `<axm-devtools>`). On stable builds these modules are physically stripped out of the bundle, and requesting them records a `CheckStatus` of `"unsupported"` instead of silently reporting zero findings:

- **`AXM_DEVTOOLS_STICKY_VIEWPORT` (`sticky-viewport`)** — flags sticky/fixed headers consuming too much viewport height or missing `scroll-padding-top`.
- **`AXM_DEVTOOLS_SIBLING_COHERENCE` (`sibling-coherence`)** — advisory check for peer `Switcher` rows diverging between `row` and `column` inside the same list or grid.
- **`AXM_DEVTOOLS_OPTICAL_GROUPING` (`optical-grouping`)** — detects invisible hit-box / leading air collapsing ink-to-ink Gestalt contrast in dense vertical interactive lists lacking a non-proximity cue (indent step, rail, enclosure, or divider).

## CLI

```bash
axm-devtools audit http://localhost:5173
axm-devtools audit http://localhost:5173 --json
axm-devtools audit http://localhost:5173 --experimental # nightly builds
```

## Browser overlay

```ts
import { mountAxiomaticDevtools } from "@design-axioms/devtools/overlay";

mountAxiomaticDevtools(); // Call after document.body exists.
```

Open **Axm** to inspect findings and layout groups. Use the left and right arrow keys to switch tabs. Hover or focus a row to preview its exact DOM element's bounds; click or press Enter or Space to pin or unpin it. **Outlines** shows all groups independently of the drawer. **Re-run** refreshes the audit. On nightly builds, **Nightly** toggles opt-in experimental checks. Escape closes the drawer and clears the pin.

## Programmatic (Playwright)

```ts
import { auditPage, auditUrl, DEFAULT_VIEWPORTS } from "@design-axioms/devtools/playwright";
```
