# `@design-axioms/devtools`

Cross-pillar audit engine, Playwright runner, live browser overlay, and CLI for Axiomatic (`@design-axioms/color`, `@design-axioms/layout`, `@design-axioms/interaction`).

## Diagnostic principle

Detection is universal across any web page, while diagnosis and remediation are structural:

- **Silent on clean Axiomatic usage:** Applications composed with solved `@design-axioms/color` surfaces/text grades, `@design-axioms/layout` primitives, and native HTML controls should pass with zero findings.
- **Catch escape hatches, not just symptoms:** When a page already uses Axiomatic tokens or layout primitives, findings call out where author CSS stepped outside the system (such as `opacity` text dimming, hardcoded color/background overrides on a solved surface, or open gap inversions without `data-axm-enclosure`).
- **Point to structural primitives:** Every finding recommends the Axiomatic or web-native mechanism that eliminates the whole failure class (`Switcher`, `<axiomatic-scroll>` / `Shelf`, `data-axm-enclosure`, `.surface-*` + `.text-*`, `rem` scales, native controls) rather than one-off hex or pixel patches.

## Default checks (`alpha` release channel)

1. **Overflow attribution (`overflow-document`, `overflow-container`)** — identifies outermost visible elements extending past the viewport and non-scrollable containers whose content spills past `clientWidth`.
2. **Zoom readiness (`zoom-readiness`)** — inspects stylesheet `px` vs. `rem` usage and verifies real `200%` root font-size scaling delta across viewports.
3. **Spacing Algebra & Layout telemetry (`gap-inversion`)** — reports live `[data-axm]` group state (`Stack`, `Shelf`, `Cluster`, `Switcher`, `Grid`, `PairList`, `Shell`, `InlineSwitcher`) and flags open vertical nesting where `inner rowGap > outer rowGap` without an intervening `[data-axm-enclosure]`.
4. **Sibling coherence (`sibling-coherence`, `AXM_DEVTOOLS_SIBLING_COHERENCE`, `channel: "alpha"`)** — advisory check detecting repeated rows/cards where peer `Switcher`s or flex rows wrap inconsistently.
5. **Forced-Colors state (`forced-colors-state`, `AXM_DEVTOOLS_FORCED_COLORS_STATE`, `channel: "alpha"`)** — audits inverted spotlight surfaces, custom switches, and active/selected toggle peers under `@media (forced-colors: active)` (records `CheckStatus: "skipped"` when `forced-colors: active` is not emulated).
6. **Sticky viewport (`sticky-viewport`, `AXM_DEVTOOLS_STICKY_VIEWPORT`, `channel: "alpha"`)** — flags document-level sticky/fixed top headers consuming too much viewport height or exceeding `html scroll-padding-top` on scrollable documents.
7. **Optical grouping (`optical-grouping`, `AXM_DEVTOOLS_OPTICAL_GROUPING`, `channel: "alpha"`)** — detects invisible hit-box / leading air collapsing ink-to-ink Gestalt contrast in dense vertical interactive lists lacking a non-proximity cue (indent step, rail, enclosure, or divider).
8. **APCA color contrast (`color-contrast`, `AXM_DEVTOOLS_COLOR_CONTRAST`, `channel: "alpha"`)** — evaluates rendered HTML text elements against font-size/weight-aware APCA W3 (`0.0.98G-4g`) contrast floors across light and dark color schemes, distinguishing escape-hatch overrides (`opacity` dimming and hardcoded colors on solved Axiomatic surfaces) from un-axiomatized colors (records `CheckStatus: "skipped"` under `forced-colors: active`).
9. **Path-independence latch & `ResizeObserver` loop detection (`layout-latch`, `resize-observer-loop`)** — sweeps viewport width away and back to verify mode-independent convergence.
10. **Unified Interaction audit & Layer 1b behavioral probes (`interaction`, `interaction-probes`)** — runs `@design-axioms/interaction`'s visible-only static rules alongside optional Layer 1b behavioral probes (real `Tab` scroll-reachability, `Escape` / CloseRequest overlay dismissal, explore-without-commit, focus return, and `state-survives-resize`). `auditPage()` defaults `probe: false` (non-mutating on caller-owned pages, recording `CheckStatus: "skipped"` for `interaction-probes`); `auditUrl()` and `axm-devtools audit <url>` default `probe: true` (opt out via `--no-probe`), running scroll-reachability and newly-visible responsive overlay triggers per viewport and `state-survives-resize` once per sweep.

## Nightly experimental checks (`@design-axioms/devtools@nightly`)

Feature flags in [`packages/devtools/features.json`](./packages/devtools/features.json) use an ordered release-channel ladder (`off` < `nightly` < `alpha` < `beta` < `stable`, with future `lts` soak above `stable`). When `nightly`-channel checks are registered, nightly builds compile them behind explicit opt-in activation (`--experimental` in the CLI, `{ experimental: true | [...] }` in `runEngineAudit` / `auditPage` / `auditUrl`, or the **Nightly** toggle in `<axm-devtools>`). On higher channels (`alpha`, `beta`, `stable`), lower-channel checks are physically stripped out of the bundle, and requesting unavailable experimental checks records a `CheckStatus` of `"unsupported"` instead of silently reporting zero findings. All five manifest checks currently live in `alpha` (`sticky-viewport`, `sibling-coherence`, `forced-colors-state`, `optical-grouping`, `color-contrast`) and are stripped from `beta` and `stable` builds.

## CLI

```bash
axm-devtools audit http://localhost:5173
axm-devtools audit http://localhost:5173 --no-probe --json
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
