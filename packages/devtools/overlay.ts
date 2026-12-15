/**
 * Zero-dependency Shadow DOM live browser overlay (`<axm-devtools>`).
 *
 * Runs the exact same `runEngineAudit(document)` checks as the Playwright/CLI
 * runner without polluting the host page's DOM, styles, or audit results.
 * Renders interactive bounding-box highlights for Findings and live `[data-axm]`
 * Layout Groups entirely inside its own Shadow DOM viewport layer.
 */
import { runEngineAudit, type EngineAuditResult } from "./engine.ts";

const TAG = "axm-devtools";

const BaseElement: typeof HTMLElement =
  typeof globalThis.HTMLElement === "function"
    ? globalThis.HTMLElement
    : (class {} as typeof HTMLElement);

type ActiveTab = "findings" | "groups";

interface HighlightBox {
  readonly rect: DOMRect;
  readonly label: string;
  readonly tone: "error" | "warning" | "info" | "group";
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function querySafe(doc: Document, selector: string): Element[] {
  if (!selector || selector === "window" || selector === "document") return [];
  try {
    return Array.from(doc.querySelectorAll(selector)).filter(
      (el) => el.tagName !== "AXM-DEVTOOLS",
    );
  } catch {
    return [];
  }
}

const STYLES = `
  :host {
    position: fixed;
    inset-block-end: 1rem;
    inset-inline-end: 1rem;
    z-index: 2147483640;
    font: 13px/1.45 system-ui, -apple-system, sans-serif;
    color-scheme: light dark;
  }
  .hl-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 2147483638;
  }
  .hl-box {
    position: fixed;
    box-sizing: border-box;
    border-radius: 4px;
    pointer-events: none;
  }
  .hl-error {
    border: 2px solid #ef4444;
    background: rgba(239, 68, 68, 0.12);
  }
  .hl-warning {
    border: 2px solid #f59e0b;
    background: rgba(245, 158, 11, 0.12);
  }
  .hl-info,
  .hl-group {
    border: 2px solid #38bdf8;
    background: rgba(56, 189, 248, 0.1);
  }
  .hl-tag {
    position: absolute;
    inset-block-start: -1.35rem;
    inset-inline-start: -2px;
    padding: 0.1rem 0.4rem;
    border-radius: 3px;
    font: 600 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
    white-space: nowrap;
    color: #fff;
    background: #0284c7;
  }
  .hl-error .hl-tag { background: #dc2626; }
  .hl-warning .hl-tag { background: #d97706; }
  .pill {
    position: relative;
    z-index: 2147483641;
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.45rem 0.75rem;
    border-radius: 999px;
    border: 1px solid light-dark(#cbd5e1, #334155);
    background: light-dark(#ffffff, #0f172a);
    color: light-dark(#0f172a, #f8fafc);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
    cursor: pointer;
    font: inherit;
    font-weight: 600;
  }
  .dot {
    width: 0.55rem;
    height: 0.55rem;
    border-radius: 999px;
    background: #16a34a;
  }
  .dot.warn { background: #d97706; }
  .dot.err { background: #dc2626; }
  .panel {
    position: fixed;
    z-index: 2147483641;
    inset-block-end: 3.75rem;
    inset-inline-end: 1rem;
    width: min(27rem, calc(100vw - 2rem));
    max-height: min(34rem, calc(100vh - 5rem));
    overflow: auto;
    border-radius: 0.75rem;
    border: 1px solid light-dark(#cbd5e1, #334155);
    background: light-dark(#ffffff, #0f172a);
    color: light-dark(#0f172a, #f8fafc);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
    padding: 0.875rem;
    display: none;
  }
  .panel.open { display: block; }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding-bottom: 0.5rem;
    margin-bottom: 0.5rem;
    border-bottom: 1px solid light-dark(#e2e8f0, #1e293b);
  }
  .head-actions { display: inline-flex; gap: 0.35rem; align-items: center; }
  .tabs {
    display: flex;
    gap: 0.35rem;
    margin-bottom: 0.625rem;
  }
  .tab {
    padding: 0.25rem 0.6rem;
    border-radius: 0.375rem;
    border: 1px solid light-dark(#cbd5e1, #334155);
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 12px;
    opacity: 0.75;
  }
  .tab.active {
    opacity: 1;
    font-weight: 600;
    background: light-dark(#f1f5f9, #1e293b);
  }
  .meta {
    font-size: 12px;
    opacity: 0.75;
    margin-bottom: 0.625rem;
  }
  .btn {
    padding: 0.25rem 0.55rem;
    border-radius: 0.375rem;
    border: 1px solid light-dark(#cbd5e1, #334155);
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 12px;
  }
  .btn.active {
    background: #0284c7;
    border-color: #0284c7;
    color: #fff;
  }
  ul { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.45rem; }
  li {
    padding: 0.5rem;
    border-radius: 0.5rem;
    border: 1px solid light-dark(#e2e8f0, #1e293b);
    font-size: 12px;
    cursor: pointer;
    transition: border-color 0.12s;
  }
  li:hover,
  li.selected {
    border-color: #38bdf8;
    background: light-dark(rgba(56, 189, 248, 0.08), rgba(56, 189, 248, 0.12));
  }
  .sel { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; }
  .badge {
    display: inline-block;
    padding: 0.05rem 0.35rem;
    border-radius: 0.25rem;
    font: 600 10px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
    background: light-dark(#e2e8f0, #1e293b);
    margin-inline-end: 0.3rem;
  }
  .sev { text-transform: uppercase; font-size: 10px; font-weight: 700; margin-inline-end: 0.35rem; }
  .sev-error { color: #dc2626; }
  .sev-warning { color: #d97706; }
  .sev-info { color: #2563eb; }
`;

export class AxiomaticDevtoolsElement extends BaseElement {
  #root: ShadowRoot | null = null;
  #open = false;
  #tab: ActiveTab = "findings";
  #showAllGroups = false;
  #pinnedSelector: {
    selector: string;
    label: string;
    tone: HighlightBox["tone"];
  } | null = null;
  #hoveredSelector: {
    selector: string;
    label: string;
    tone: HighlightBox["tone"];
  } | null = null;
  #lastResult: EngineAuditResult | null = null;
  #onViewportChange = () => {
    if (this.#open || this.#showAllGroups || this.#pinnedSelector) {
      this.#lastResult = runEngineAudit(this.ownerDocument);
      this.#renderHighlights();
    }
  };

  connectedCallback(): void {
    if (!this.#root) {
      this.#root = this.attachShadow({ mode: "open" });
    }
    this.ownerDocument.defaultView?.addEventListener(
      "resize",
      this.#onViewportChange,
    );
    this.ownerDocument.defaultView?.addEventListener(
      "scroll",
      this.#onViewportChange,
      true,
    );
    this.refresh();
  }

  disconnectedCallback(): void {
    this.ownerDocument.defaultView?.removeEventListener(
      "resize",
      this.#onViewportChange,
    );
    this.ownerDocument.defaultView?.removeEventListener(
      "scroll",
      this.#onViewportChange,
      true,
    );
  }

  /** Re-runs `runEngineAudit(document)` and updates the Shadow DOM drawer + highlights. */
  refresh(): EngineAuditResult {
    this.#lastResult = runEngineAudit(this.ownerDocument);
    this.#render();
    return this.#lastResult;
  }

  get lastResult(): EngineAuditResult | null {
    return this.#lastResult;
  }

  #collectHighlightBoxes(): HighlightBox[] {
    const boxes: HighlightBox[] = [];
    const doc = this.ownerDocument;
    if (this.#showAllGroups && this.#lastResult) {
      for (const el of Array.from(doc.querySelectorAll("[data-axm]"))) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const kind = el.getAttribute("data-axm") ?? "";
        const mode =
          el.getAttribute("data-axm-columns") !== null
            ? `cols=${el.getAttribute("data-axm-columns")}`
            : (el.getAttribute("data-axm-arrangement") ?? "");
        const att = el.getAttribute("data-axm-attachment") ?? "";
        const label = [kind, mode, att].filter(Boolean).join(" · ");
        boxes.push({ rect, label, tone: "group" });
      }
    }
    const active = this.#hoveredSelector ?? this.#pinnedSelector;
    if (active) {
      for (const el of querySafe(doc, active.selector).slice(0, 6)) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 && rect.height <= 0) continue;
        boxes.push({ rect, label: active.label, tone: active.tone });
      }
    }
    return boxes;
  }

  #renderHighlights(): void {
    const layer = this.#root?.querySelector(".hl-layer");
    if (!layer) return;
    const boxes = this.#collectHighlightBoxes();
    layer.innerHTML = boxes
      .map(
        (b) =>
          `<div class="hl-box hl-${b.tone}" style="left:${b.rect.left}px;top:${b.rect.top}px;width:${b.rect.width}px;height:${b.rect.height}px;"><span class="hl-tag">${escapeHtml(b.label)}</span></div>`,
      )
      .join("");
  }

  #render(): void {
    if (!this.#root || !this.#lastResult) return;
    const r = this.#lastResult;
    const errs = r.findings.filter((f) => f.severity === "error").length;
    const warns = r.findings.filter((f) => f.severity === "warning").length;
    const dotClass = errs > 0 ? "dot err" : warns > 0 ? "dot warn" : "dot";
    const label =
      errs > 0
        ? `Axm · ${errs} err`
        : warns > 0
          ? `Axm · ${warns} warn`
          : `Axm · OK (${r.layoutGroups.length})`;

    const findingsHtml =
      r.findings.length === 0
        ? `<div class="meta">No findings on this viewport.</div>`
        : `<ul>${r.findings
            .map((f, idx) => {
              const selected =
                this.#pinnedSelector?.selector === f.selector ? "selected" : "";
              return `<li class="${selected}" data-hl-kind="finding" data-hl-idx="${idx}">
                <div><span class="sev sev-${f.severity}">${f.severity}</span><span class="sel">${escapeHtml(f.selector)}</span></div>
                <div>${escapeHtml(f.message)}</div>
              </li>`;
            })
            .join("")}</ul>`;

    const groupsHtml =
      r.layoutGroups.length === 0
        ? `<div class="meta">No visible [data-axm] layout groups on this page.</div>`
        : `<ul>${r.layoutGroups
            .map((g, idx) => {
              const selected =
                this.#pinnedSelector?.selector === g.selector ? "selected" : "";
              const mode =
                g.columns !== null
                  ? `cols=${g.columns}`
                  : (g.arrangement ?? "");
              return `<li class="${selected}" data-hl-kind="group" data-hl-idx="${idx}">
                <div><span class="badge">${escapeHtml(g.kind)}</span>${mode ? `<span class="badge">${escapeHtml(mode)}</span>` : ""}${g.attachment ? `<span class="badge">${escapeHtml(g.attachment)}</span>` : ""}</div>
                <div class="sel">${escapeHtml(g.selector)}</div>
                <div class="meta" style="margin:0;">gap ${g.rowGapPx}px × ${g.columnGapPx}px · ${g.memberCount} members</div>
              </li>`;
            })
            .join("")}</ul>`;

    this.#root.innerHTML = `
      <style>${STYLES}</style>
      <div class="hl-layer" aria-hidden="true"></div>
      <div class="panel ${this.#open ? "open" : ""}" role="region" aria-label="Axiomatic DevTools">
        <div class="head">
          <strong>Axiomatic DevTools</strong>
          <div class="head-actions">
            <button type="button" class="btn ${this.#showAllGroups ? "active" : ""}" data-action="overlay-groups" title="Outline all [data-axm] groups">Outlines</button>
            <button type="button" class="btn" data-action="refresh">Re-run</button>
          </div>
        </div>
        <div class="meta">
          ${r.viewport.width}×${r.viewport.height} · body ${r.zoomReadiness.bodyFontSizePx}px · overflow ${r.documentOverflowPx}px · ${r.layoutGroups.length} layout groups
        </div>
        <div class="tabs" role="tablist">
          <button type="button" class="tab ${this.#tab === "findings" ? "active" : ""}" data-tab="findings" role="tab" aria-selected="${this.#tab === "findings"}">Findings (${r.findings.length})</button>
          <button type="button" class="tab ${this.#tab === "groups" ? "active" : ""}" data-tab="groups" role="tab" aria-selected="${this.#tab === "groups"}">Layout Groups (${r.layoutGroups.length})</button>
        </div>
        ${this.#tab === "findings" ? findingsHtml : groupsHtml}
      </div>
      <button type="button" class="pill" data-action="toggle" aria-expanded="${this.#open}">
        <span class="${dotClass}" aria-hidden="true"></span>
        <span>${label}</span>
      </button>
    `;

    this.#renderHighlights();

    this.#root
      .querySelector('[data-action="toggle"]')
      ?.addEventListener("click", () => {
        this.#open = !this.#open;
        if (!this.#open) {
          this.#hoveredSelector = null;
          this.#pinnedSelector = null;
        }
        this.refresh();
      });
    this.#root
      .querySelector('[data-action="refresh"]')
      ?.addEventListener("click", () => {
        this.refresh();
      });
    this.#root
      .querySelector('[data-action="overlay-groups"]')
      ?.addEventListener("click", () => {
        this.#showAllGroups = !this.#showAllGroups;
        this.#render();
      });
    for (const btn of Array.from(this.#root.querySelectorAll("[data-tab]"))) {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-tab") as ActiveTab;
        this.#tab = next;
        this.#render();
      });
    }

    const resolveTarget = (li: Element) => {
      const kind = li.getAttribute("data-hl-kind");
      const idx = Number(li.getAttribute("data-hl-idx"));
      if (kind === "finding") {
        const f = r.findings[idx];
        if (!f) return null;
        return {
          selector: f.selector,
          label: `${f.check} · ${f.selector}`,
          tone: f.severity as HighlightBox["tone"],
        };
      }
      const g = r.layoutGroups[idx];
      if (!g) return null;
      const mode =
        g.columns !== null ? `cols=${g.columns}` : (g.arrangement ?? "");
      return {
        selector: g.selector,
        label: [g.kind, mode, `${g.rowGapPx}×${g.columnGapPx}px`]
          .filter(Boolean)
          .join(" · "),
        tone: "group" as const,
      };
    };

    for (const li of Array.from(
      this.#root.querySelectorAll("li[data-hl-kind]"),
    )) {
      li.addEventListener("mouseenter", () => {
        this.#hoveredSelector = resolveTarget(li);
        this.#renderHighlights();
      });
      li.addEventListener("mouseleave", () => {
        this.#hoveredSelector = null;
        this.#renderHighlights();
      });
      li.addEventListener("click", () => {
        const target = resolveTarget(li);
        if (!target) return;
        const alreadyPinned =
          this.#pinnedSelector?.selector === target.selector;
        this.#pinnedSelector = alreadyPinned ? null : target;
        if (this.#pinnedSelector) {
          const match = querySafe(
            this.ownerDocument,
            this.#pinnedSelector.selector,
          )[0];
          match?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
        this.#render();
      });
    }
  }
}

/** Registers `<axm-devtools>` (safe to call in SSR/Node where `customElements` is absent). */
export function defineAxiomaticDevtools(): void {
  if (typeof globalThis.customElements === "undefined") return;
  if (!globalThis.customElements.get(TAG)) {
    globalThis.customElements.define(TAG, AxiomaticDevtoolsElement);
  }
}

/** Registers and mounts `<axm-devtools>` on `document.body` if not already mounted. */
export function mountAxiomaticDevtools(
  doc: Document = document,
): HTMLElement | null {
  defineAxiomaticDevtools();
  if (!doc.body) return null;
  let el = doc.body.querySelector(TAG) as HTMLElement | null;
  if (!el) {
    el = doc.createElement(TAG);
    doc.body.append(el);
  }
  return el;
}
