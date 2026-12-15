/**
 * Zero-dependency Shadow DOM live browser overlay (`<axm-devtools>`).
 *
 * Runs the exact same `runEngineAudit(document)` checks as the Playwright/CLI
 * runner without polluting the host page's DOM, styles, or audit results.
 */
import { runEngineAudit, type EngineAuditResult } from "./engine.ts";

const TAG = "axm-devtools";

const BaseElement: typeof HTMLElement =
  typeof globalThis.HTMLElement === "function"
    ? globalThis.HTMLElement
    : (class {} as typeof HTMLElement);

const STYLES = `
  :host {
    position: fixed;
    inset-block-end: 1rem;
    inset-inline-end: 1rem;
    z-index: 2147483640;
    font: 13px/1.45 system-ui, -apple-system, sans-serif;
    color-scheme: light dark;
  }
  .pill {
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
    inset-block-end: 3.75rem;
    inset-inline-end: 1rem;
    width: min(26rem, calc(100vw - 2rem));
    max-height: min(32rem, calc(100vh - 5rem));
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
    margin-bottom: 0.625rem;
    border-bottom: 1px solid light-dark(#e2e8f0, #1e293b);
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
  ul { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.5rem; }
  li {
    padding: 0.5rem;
    border-radius: 0.5rem;
    border: 1px solid light-dark(#e2e8f0, #1e293b);
    font-size: 12px;
  }
  .sel { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; }
  .sev { text-transform: uppercase; font-size: 10px; font-weight: 700; margin-inline-end: 0.35rem; }
  .sev-error { color: #dc2626; }
  .sev-warning { color: #d97706; }
  .sev-info { color: #2563eb; }
`;

export class AxiomaticDevtoolsElement extends BaseElement {
  #root: ShadowRoot | null = null;
  #open = false;
  #lastResult: EngineAuditResult | null = null;

  connectedCallback(): void {
    if (!this.#root) {
      this.#root = this.attachShadow({ mode: "open" });
    }
    this.refresh();
  }

  /** Re-runs `runEngineAudit(document)` and updates the Shadow DOM drawer. */
  refresh(): EngineAuditResult {
    this.#lastResult = runEngineAudit(this.ownerDocument);
    this.#render();
    return this.#lastResult;
  }

  get lastResult(): EngineAuditResult | null {
    return this.#lastResult;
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

    this.#root.innerHTML = `
      <style>${STYLES}</style>
      <div class="panel ${this.#open ? "open" : ""}" role="region" aria-label="Axiomatic DevTools">
        <div class="head">
          <strong>Axiomatic DevTools</strong>
          <button type="button" class="btn" data-action="refresh">Re-run</button>
        </div>
        <div class="meta">
          ${r.viewport.width}×${r.viewport.height} · body ${r.zoomReadiness.bodyFontSizePx}px · overflow ${r.documentOverflowPx}px · ${r.layoutGroups.length} layout groups
        </div>
        ${
          r.findings.length === 0
            ? `<div class="meta">No findings on this viewport.</div>`
            : `<ul>${r.findings
                .map(
                  (f) => `
                  <li>
                    <div><span class="sev sev-${f.severity}">${f.severity}</span><span class="sel">${f.selector.replace(/</g, "&lt;")}</span></div>
                    <div>${f.message.replace(/</g, "&lt;")}</div>
                  </li>`,
                )
                .join("")}</ul>`
        }
      </div>
      <button type="button" class="pill" data-action="toggle" aria-expanded="${this.#open}">
        <span class="${dotClass}" aria-hidden="true"></span>
        <span>${label}</span>
      </button>
    `;

    this.#root
      .querySelector('[data-action="toggle"]')
      ?.addEventListener("click", () => {
        this.#open = !this.#open;
        this.refresh();
      });
    this.#root
      .querySelector('[data-action="refresh"]')
      ?.addEventListener("click", () => {
        this.refresh();
      });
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
