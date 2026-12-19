/**
 * Zero-dependency Shadow DOM live browser overlay (`<axm-devtools>`).
 *
 * Runs the exact same `runEngineAudit(document)` checks as the Playwright/CLI
 * runner without polluting the host page's DOM, styles, or audit results.
 * Renders interactive bounding-box highlights for Findings and live `[data-axm]`
 * Layout Groups entirely inside its own Shadow DOM viewport layer.
 */
import {
  availableExperimentalChecks,
  runEngineAudit,
  type EngineAuditResult,
} from "./engine.ts";

const TAG = "axm-devtools";

const BaseElement: typeof HTMLElement =
  typeof globalThis.HTMLElement === "function"
    ? globalThis.HTMLElement
    : (class {} as typeof HTMLElement);

type ActiveTab = "findings" | "groups";

interface HighlightTarget {
  readonly index: number;
  readonly selector: string;
  readonly element?: Element;
  readonly label: string;
  readonly tone: "error" | "warning" | "info" | "group";
}

interface HighlightBox {
  readonly rect: DOMRect;
  readonly label: string;
  readonly tone: HighlightTarget["tone"] | "outline" | "nested";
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
    --paper: light-dark(#fff, #191b1e);
    --ink: light-dark(#191c21, #f3f5f7);
    --muted: light-dark(#545d67, #b1b8c1);
    --rule: light-dark(#dfe3e7, #35393e);
    --edge: light-dark(#bdc4cb, #52585f);
    --accent: light-dark(#1358b5, #8ebeff);
    --ok: light-dark(#137454, #67d5ae);
    --warning: light-dark(#915000, #ffbf69);
    --error: light-dark(#b42632, #ff929b);
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    position: fixed;
    bottom: 14px;
    right: 14px;
    z-index: 2147483640;
    direction: ltr;
    white-space: normal;
    text-align: left;
    text-transform: none;
    letter-spacing: normal;
    font: 12px/1.5 system-ui, sans-serif;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }
  * { box-sizing: border-box; }
  button {
    appearance: none;
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    font: inherit;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  button:hover, .row:focus-visible { background: light-dark(#f2f5f8, #262a30); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; }
  .mono, code, dd { font-family: var(--mono); font-variant-numeric: tabular-nums; }
  .trigger, .panel {
    background: var(--paper);
    border: 1px solid var(--edge);
    border-radius: 5px;
    box-shadow: 0 2px 5px #0001, 0 6px 20px #0001;
  }
  .trigger {
    position: relative;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 5px 10px;
    font-weight: 650;
  }
  .trigger:focus-visible { outline-offset: 2px; }
  .trigger .mono { font-size: 11px; font-weight: 500; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  .ok { color: var(--ok); }
  .warning { color: var(--warning); }
  .error { color: var(--error); }
  .info, .kind { color: var(--accent); }
  .panel {
    position: absolute;
    bottom: calc(100% + 8px);
    right: 0;
    width: min(408px, 100vw - 28px);
    max-height: min(540px, 100dvh - 68px);
    overflow: auto;
    overscroll-behavior: contain;
  }
  .panel:not([hidden]) { display: flex; flex-direction: column; }
  .head, .tabs, .metrics { display: flex; align-items: center; flex: none; border-bottom: 1px solid var(--rule); }
  .head { flex-wrap: wrap; padding: 7px 8px 7px 14px; }
  .head strong { margin-right: auto; font-size: 13px; letter-spacing: -0.02em; }
  .head button { display: flex; align-items: center; gap: 5px; padding: 5px 7px; color: var(--muted); }
  .head button[aria-pressed=true], .row[aria-pressed=true] {
    background: light-dark(#e9f2ff, #20324b);
  }
  .head button[aria-pressed=true] { color: var(--accent); }
  @media (max-width: 360px) {
    .head svg { display: none; }
    .head button { padding-inline: 5px; }
  }
  .metrics { margin: 0; padding: 9px 0; background: light-dark(#f8f9fa, #141619); }
  .metrics div { flex: auto; padding: 0 clamp(8px, 3vw, 14px); }
  .metrics div + div { border-left: 1px solid var(--rule); }
  dt, .severity { font-size: 10px; font-weight: 650; letter-spacing: 0.08em; text-transform: uppercase; }
  dt { color: var(--muted); }
  dd { margin: 2px 0 0; font-size: 13px; font-weight: 500; }
  .tabs { padding: 0 14px; gap: 18px; }
  .tabs button { padding: 9px 0 7px; border-bottom: 2px solid transparent; font-weight: 600; color: var(--muted); }
  .tabs button[aria-selected=true] { border-color: var(--accent); color: var(--ink); }
  .tabs .mono { margin-left: 4px; font-size: 11px; }
  #results { overflow: auto; overscroll-behavior: contain; min-height: 56px; }
  .empty { display: flex; align-items: center; gap: 8px; margin: 0; padding: 19px 14px; color: var(--muted); }
  ul { list-style: none; padding: 0; margin: 0; }
  li + li { border-top: 1px solid var(--rule); }
  .row {
    display: grid;
    gap: 3px;
    width: 100%;
    padding: 10px 14px;
    text-align: left;
    overflow-wrap: anywhere;
  }
  .row[aria-pressed=true] { box-shadow: inset 3px 0 var(--accent); }
  .line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; }
  .detail { color: var(--muted); }
  .reading { margin-left: auto; font-size: 11px; }
  code, .kind { font-weight: 600; }
  .hl-layer { position: fixed; inset: 0; overflow: clip; pointer-events: none; }
  .hl-error { --tone: var(--error); }
  .hl-warning { --tone: var(--warning); }
  .hl-info, .hl-group { --tone: var(--accent); }
  .hl-outline { --tone: light-dark(#136c70, #78c9ce); }
  .hl-nested { --tone: light-dark(#6052a4, #b7aafa); }
  .hl-box {
    position: absolute;
    outline: 1px solid var(--tone);
    outline-offset: -1px;
    background: color-mix(in srgb, var(--tone) 9%, transparent);
  }
  .hl-box:is(.hl-outline, .hl-nested) { background: color-mix(in srgb, var(--tone) 3%, transparent); }
  .hl-tag {
    position: absolute;
    z-index: 1;
    width: max-content;
    max-width: 100%;
    padding: 0 6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font: 600 11px/20px var(--mono);
    font-variant-numeric: tabular-nums;
    color: light-dark(white, #101215);
    background: var(--tone);
  }
  .row.nested {
    padding-inline-start: calc(12px + var(--depth, 0) * 14px);
    background-image: repeating-linear-gradient(
      to right,
      transparent 0 13px,
      var(--rule) 13px 14px
    );
    background-size: calc(var(--depth, 0) * 14px) 100%;
    background-position: 8px 0;
    background-repeat: no-repeat;
  }
`;

export class AxiomaticDevtoolsElement extends BaseElement {
  #tab: ActiveTab = "findings";
  #showAllGroups = false;
  #includeExperimental = false;
  #pinned: HighlightTarget | null = null;
  #preview: HighlightTarget | null = null;
  #lastResult: EngineAuditResult | null = null;
  #observer: MutationObserver | null = null;
  #refreshTimer: ReturnType<typeof setTimeout> | null = null;

  #get(selector: string): HTMLElement {
    return this.shadowRoot!.querySelector<HTMLElement>(selector)!;
  }

  #scheduleRefresh = () => {
    if (this.#refreshTimer !== null) return;
    this.#refreshTimer = setTimeout(() => {
      this.#refreshTimer = null;
      if (this.isConnected) this.refresh();
    }, 150);
  };

  #onResize = () => {
    if (!this.#get("#panel").hidden || this.#showAllGroups) this.refresh();
  };

  #onScroll = () => {
    if (this.#showAllGroups || this.#preview || this.#pinned)
      this.#renderHighlights();
  };

  #onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !this.#get("#panel").hidden
    ) {
      const hadFocus = this.shadowRoot?.activeElement;
      this.#toggle();
      if (hadFocus) this.#get(".trigger").focus();
    }
  };

  connectedCallback(): void {
    if (!this.shadowRoot) this.#setup();
    const view = this.ownerDocument.defaultView;
    view?.addEventListener("resize", this.#onResize);
    view?.addEventListener("scroll", this.#onScroll, true);
    view?.addEventListener("keydown", this.#onKeyDown);
    view?.addEventListener("popstate", this.#scheduleRefresh);
    if (typeof MutationObserver === "function" && this.ownerDocument.body) {
      this.#observer = new MutationObserver((records) => {
        for (const rec of records) {
          const target = rec.target as Element | null;
          if (target?.tagName === "AXM-DEVTOOLS") continue;
          if (
            rec.type === "childList" &&
            Array.from(rec.addedNodes).every(
              (n) =>
                n.nodeType === 1 &&
                ((n as Element).hasAttribute("data-axm-mechanical") ||
                  (n as Element).tagName === "AXM-DEVTOOLS"),
            ) &&
            Array.from(rec.removedNodes).every(
              (n) =>
                n.nodeType === 1 &&
                ((n as Element).hasAttribute("data-axm-mechanical") ||
                  (n as Element).tagName === "AXM-DEVTOOLS"),
            )
          ) {
            continue;
          }
          this.#scheduleRefresh();
          break;
        }
      });
      this.#observer.observe(this.ownerDocument.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          "data-axm-arrangement",
          "data-axm-columns",
          "data-axm-pairs-layout",
          "hidden",
        ],
      });
    }
    this.refresh();
  }

  disconnectedCallback(): void {
    const view = this.ownerDocument.defaultView;
    view?.removeEventListener("resize", this.#onResize);
    view?.removeEventListener("scroll", this.#onScroll, true);
    view?.removeEventListener("keydown", this.#onKeyDown);
    view?.removeEventListener("popstate", this.#scheduleRefresh);
    this.#observer?.disconnect();
    this.#observer = null;
    if (this.#refreshTimer !== null) {
      clearTimeout(this.#refreshTimer);
      this.#refreshTimer = null;
    }
  }

  #setup(): void {
    const root = this.attachShadow({ mode: "open" });
    const hasNightly = availableExperimentalChecks().length > 0;
    const nightlyBtn = hasNightly
      ? `<button type="button" data-action="toggle-experimental" aria-pressed="false" title="Toggle nightly experimental checks">Nightly</button>`
      : "";
    root.innerHTML = `
      <style>${STYLES}</style>
      <div class="hl-layer" aria-hidden="true"></div>
      <button type="button" class="trigger" data-action="toggle" aria-controls="panel" aria-expanded="false" title="Axiomatic DevTools">
        Axm <span class="dot" aria-hidden="true"></span><span class="mono"></span>
      </button>
      <section id="panel" class="panel" aria-label="Axiomatic DevTools" hidden>
        <div class="head">
          <strong>Axiomatic DevTools</strong>
          ${nightlyBtn}
          <button type="button" data-action="overlay-groups" aria-pressed="false" title="Outline all [data-axm] groups">
            <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M6 2H2v4m8-4h4v4M2 10v4h4m8-4v4h-4"/></svg>Outlines
          </button>
          <button type="button" data-action="refresh">
            <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 7a5.5 5.5 0 1 1 1 4M2.5 2v5H7"/></svg>Re-run
          </button>
        </div>
        <dl class="metrics">
          <div><dt>Viewport</dt><dd id="viewport"></dd></div>
          <div><dt>Body</dt><dd id="body-size"></dd></div>
          <div><dt>Overflow</dt><dd id="overflow"></dd></div>
        </dl>
        <div class="tabs" role="tablist" aria-label="Audit results">
          <button type="button" id="findings" role="tab" aria-controls="results">Findings <span class="mono"></span></button>
          <button type="button" id="groups" role="tab" aria-controls="results">Layout Groups <span class="mono"></span></button>
        </div>
        <div id="results" role="tabpanel"></div>
      </section>`;

    this.#get(".trigger").onclick = () => this.#toggle();
    this.#get('[data-action="refresh"]').onclick = () => this.refresh();
    const expToggle = root.querySelector<HTMLElement>(
      '[data-action="toggle-experimental"]',
    );
    if (expToggle) {
      expToggle.onclick = () => {
        this.#includeExperimental = !this.#includeExperimental;
        expToggle.setAttribute(
          "aria-pressed",
          String(this.#includeExperimental),
        );
        this.refresh();
      };
    }
    const outlines = this.#get('[data-action="overlay-groups"]');
    outlines.onclick = () => {
      this.#showAllGroups = !this.#showAllGroups;
      outlines.setAttribute("aria-pressed", String(this.#showAllGroups));
      this.#renderHighlights();
    };
    for (const tab of ["findings", "groups"] as const) {
      this.#get(`#${tab}`).onclick = () => this.#selectTab(tab);
    }
    this.#get(".tabs").onkeydown = (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
        return;
      event.preventDefault();
      const first =
        event.key === "Home" || (event.key !== "End" && this.#tab === "groups");
      this.#selectTab(first ? "findings" : "groups");
      this.#get(`#${this.#tab}`).focus();
    };
  }

  #toggle(): void {
    const panel = this.#get("#panel");
    panel.hidden = !panel.hidden;
    this.#get(".trigger").setAttribute("aria-expanded", String(!panel.hidden));
    if (panel.hidden) {
      this.#preview = this.#pinned = null;
      this.#renderHighlights();
    } else {
      this.refresh();
    }
  }

  #selectTab(tab: ActiveTab): void {
    if (this.#tab === tab) return;
    this.#tab = tab;
    this.#get("#results").scrollTop = 0;
    this.#render();
  }

  /** Re-runs `runEngineAudit(document)` and updates the Shadow DOM drawer + highlights. */
  refresh(): EngineAuditResult {
    this.#lastResult = runEngineAudit(this.ownerDocument, {
      experimental: this.#includeExperimental,
    });
    const pin = this.#pinned;
    if (pin) {
      const rows =
        pin.tone === "group"
          ? this.#lastResult.layoutGroups
          : this.#lastResult.findings;
      if (rows[pin.index]?.selector !== pin.selector) this.#pinned = null;
    }
    this.#render();
    return this.#lastResult;
  }

  get lastResult(): EngineAuditResult | null {
    return this.#lastResult;
  }

  #resolveTargetElements(target: HighlightTarget): Element[] {
    if (target.element && target.element.isConnected) {
      return [target.element];
    }
    return querySafe(this.ownerDocument, target.selector).slice(0, 6);
  }

  #collectHighlightBoxes(): HighlightBox[] {
    const boxes: HighlightBox[] = [];
    const doc = this.ownerDocument;
    const active = this.#preview ?? this.#pinned;
    const matches = active ? this.#resolveTargetElements(active) : [];
    if (active) {
      for (const el of matches) {
        boxes.push({
          rect: el.getBoundingClientRect(),
          label: active.label,
          tone: active.tone,
        });
      }
    }
    if (this.#showAllGroups) {
      const nested = new Set<Element>();
      for (const el of doc.querySelectorAll("[data-axm]")) {
        const parent = el.parentElement?.closest("[data-axm]");
        if (parent && !nested.has(parent)) nested.add(el);
        if (el.tagName === "AXM-DEVTOOLS" || matches.includes(el)) continue;
        const columns = el.getAttribute("data-axm-columns");
        const mode = columns
          ? `${columns} col`
          : (el.getAttribute("data-axm-pairs-layout") ??
            el.getAttribute("data-axm-arrangement"));
        boxes.push({
          rect: el.getBoundingClientRect(),
          label: [el.getAttribute("data-axm"), mode]
            .filter(Boolean)
            .join(" · "),
          tone: nested.has(el) ? "nested" : "outline",
        });
      }
    }
    return boxes;
  }

  #renderHighlights(): void {
    const layer = this.#get(".hl-layer");
    const { clientWidth: width, clientHeight: height } = layer;
    const boxes = this.#collectHighlightBoxes().filter(
      ({ rect }) =>
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.top < height &&
        rect.right > 0 &&
        rect.left < width,
    );
    layer.innerHTML = boxes
      .map(
        ({ rect, label, tone }) => `
      <div class="hl-box hl-${tone}" style="left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px"></div>
      <span class="hl-tag hl-${tone}">${escapeHtml(label)}</span>`,
      )
      .join("");

    // Measure together, then give the active label first choice of space along each edge.
    const tags = Array.from(layer.querySelectorAll<HTMLElement>(".hl-tag"));
    const sizes = tags.map((tag) => tag.getBoundingClientRect());
    const placed: DOMRect[] = [];
    tags.forEach((tag, i) => {
      const box = boxes[i];
      const size = sizes[i];
      if (!box || !size) return;
      const { rect } = box;
      size.y = Math.max(0, rect.top < 24 ? rect.top : rect.top - size.height);
      size.x = Math.max(0, Math.min(rect.left, width - size.width));
      for (const other of placed) {
        if (
          size.top < other.bottom &&
          size.bottom > other.top &&
          size.left < other.right &&
          size.right > other.left
        ) {
          size.x = other.right + 2;
        }
      }
      if (size.right > width || size.left >= rect.right) {
        tag.hidden = true;
        return;
      }
      tag.style.left = `${size.x}px`;
      tag.style.top = `${size.y}px`;
      placed.push(size);
      placed.sort((a, b) => a.left - b.left);
    });
  }

  #render(): void {
    const r = this.#lastResult;
    if (!this.shadowRoot || !r) return;
    const count = r.findings.length;
    const errors = r.findings.filter((f) => f.severity === "error").length;
    const warnings = r.findings.filter((f) => f.severity === "warning").length;
    const status = errors
      ? "error"
      : warnings
        ? "warning"
        : count
          ? "info"
          : "ok";
    const total = errors || warnings || count;
    const unit = errors || warnings ? status : "finding";
    this.#get(".dot").className = `dot ${status}`;
    this.#get(".trigger .mono").textContent =
      `${total} ${unit}${total === 1 ? "" : "s"}`;
    if (this.#get("#panel").hidden) {
      if (this.#showAllGroups) this.#renderHighlights();
      return;
    }

    this.#get("#viewport").textContent =
      `${r.viewport.width} × ${r.viewport.height}`;
    this.#get("#body-size").textContent = `${r.zoomReadiness.bodyFontSizePx}px`;
    this.#get("#overflow").textContent = `${r.documentOverflowPx}px`;
    this.#get("#overflow").classList.toggle("error", r.documentOverflowPx > 1);
    this.#get("#findings .mono").textContent = String(count);
    this.#get("#groups .mono").textContent = String(r.layoutGroups.length);
    for (const tab of this.shadowRoot.querySelectorAll<HTMLElement>(
      '[role="tab"]',
    )) {
      const selected = tab.id === this.#tab;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }

    const results = this.#get("#results");
    const focused = this.shadowRoot.activeElement;
    const focusedId = focused?.matches(".row") ? focused.id : null;
    this.#preview = null;
    results.setAttribute("aria-labelledby", this.#tab);
    const list = this.ownerDocument.createElement("ul");
    if (this.#tab === "findings") {
      r.findings.forEach((f, i) => {
        const target: HighlightTarget = {
          index: i,
          selector: f.selector,
          ...(f.element ? { element: f.element } : {}),
          label: `${f.check} · ${f.selector}`,
          tone: f.severity,
        };
        const badge = f.feature
          ? `<span class="mono detail">${escapeHtml(f.rule)} · nightly</span>`
          : `<span class="mono detail">${escapeHtml(f.check)}</span>`;
        list.append(
          this.#row(
            target,
            `
          <span class="line"><span class="severity ${f.severity}">${f.severity}</span>${badge}</span>
          <code>${escapeHtml(f.selector)}</code>
          <span class="detail">${escapeHtml(f.message)}</span>`,
          ),
        );
      });
    } else {
      r.layoutGroups.forEach((g, i) => {
        const mode =
          g.columns !== null
            ? `${g.columns} col`
            : (g.pairsLayout ?? g.arrangement);
        const state = [mode, g.attachment].filter(Boolean).join(" · ");
        const gap = `${g.rowGapPx}px × ${g.columnGapPx}px`;
        const label = [g.kind, mode, gap].filter(Boolean).join(" · ");
        list.append(
          this.#row(
            {
              index: i,
              selector: g.selector,
              ...(g.element ? { element: g.element } : {}),
              label,
              tone: "group",
            },
            `
          <span class="line">
            <span class="kind">${escapeHtml(g.kind)}</span><span class="mono detail">${escapeHtml(state)}</span>
            <span class="reading mono" title="Row × column gap"><span class="detail">gap</span> ${gap}</span>
          </span>
          <span class="line"><code>${escapeHtml(g.selector)}</code><span class="reading detail">${g.memberCount} member${g.memberCount === 1 ? "" : "s"}</span></span>`,
            g.depth,
          ),
        );
      });
    }
    if (list.childElementCount) {
      results.replaceChildren(list);
    } else {
      results.innerHTML =
        this.#tab === "findings"
          ? `<p class="empty"><svg class="ok" aria-hidden="true" viewBox="0 0 16 16"><path d="m2 8 4 4 8-8"/></svg>No findings on this viewport.</p>`
          : `<p class="empty">No visible <code>[data-axm]</code> layout groups.</p>`;
    }
    if (focusedId)
      (
        this.shadowRoot.getElementById(focusedId) ?? this.#get(`#${this.#tab}`)
      ).focus();
    this.#renderHighlights();
  }

  #row(target: HighlightTarget, content: string, depth = 0): HTMLElement {
    const item = this.ownerDocument.createElement("li");
    const button = this.ownerDocument.createElement("button");
    button.type = "button";
    button.className = depth > 0 ? "row nested" : "row";
    if (depth > 0) {
      button.style.setProperty("--depth", String(Math.min(depth, 6)));
    }
    button.id = `${this.#tab}-${target.index}`;
    button.innerHTML = content;
    const selected =
      this.#pinned?.index === target.index && this.#pinned.tone === target.tone;
    if (selected) this.#pinned = target;
    button.setAttribute("aria-pressed", String(selected));
    button.onmouseenter = button.onfocus = () => {
      this.#preview = target;
      this.#renderHighlights();
    };
    button.onmouseleave = button.onblur = () => {
      if (this.#preview !== target) return;
      this.#preview = null;
      this.#renderHighlights();
    };
    button.onclick = () => {
      const pin = this.#pinned !== target;
      this.shadowRoot
        ?.querySelector('.row[aria-pressed="true"]')
        ?.setAttribute("aria-pressed", "false");
      this.#pinned = pin ? target : null;
      button.setAttribute("aria-pressed", String(pin));
      if (pin) {
        const match = this.#resolveTargetElements(target)[0];
        const reduceMotion = this.ownerDocument.defaultView?.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        match?.scrollIntoView({
          block: "nearest",
          behavior: reduceMotion ? "instant" : "smooth",
        });
      }
      this.#renderHighlights();
    };
    item.append(button);
    return item;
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
