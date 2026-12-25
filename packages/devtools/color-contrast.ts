/**
 * Advisory check (`AXM_DEVTOOLS_COLOR_CONTRAST`):
 * APCA text contrast, dark-mode polarity, and escape-hatch audit.
 *
 * Resolves any CSS color syntax (`oklch()`, `light-dark()`, `color-mix()`,
 * `color(srgb ...)`, `rgb()`, `hsl()`) via Canvas 2D, composites translucent
 * backgrounds and `opacity` stacking groups along the ancestor chain, and
 * evaluates APCA W3 (0.0.98G-4g) `|Lc|` against font-size/weight-aware floors.
 *
 * Enabled by default in `alpha` and `nightly` builds and dead-code-stripped
 * from `beta` and `stable` builds via `@design-axioms/features`.
 */
import {
  attachElementRef,
  describeElement,
  isElementVisible,
  type DevtoolsFinding,
} from "./types.ts";

export type ColorContrastDiagnosis =
  | "opacity-escape-hatch"
  | "color-escape-hatch"
  | "syntax-token"
  | "unaxiomatized-color";

export interface ColorContrastEvidence extends Record<string, unknown> {
  readonly lc: number;
  readonly signedLc: number;
  readonly minWarnLc: number;
  readonly minErrorLc: number;
  readonly fontSizePx: number;
  readonly fontWeight: number;
  readonly foreground: string;
  readonly background: string;
  readonly opacityDimmed: boolean;
  readonly effectiveOpacity: number;
  readonly inCode: boolean;
  readonly solvedColorContext: boolean;
  readonly diagnosis: ColorContrastDiagnosis;
  readonly occurrences?: number;
}

export type ColorContrastFinding = DevtoolsFinding<ColorContrastEvidence>;

export interface ColorContrastOptions {
  /** Override the error/warning thresholds for testing. */
  readonly maxFindings?: number;
}

type Rgba = readonly [number, number, number, number];

// APCA W3 0.0.98G-4g constants (aligned with `apca-w3` used by `@design-axioms/color`).
const BLK_THRS = 0.022;
const BLK_CLMP = 1.414;
const DELTA_Y_MIN = 0.0005;
const NORM_BG = 0.56;
const NORM_TXT = 0.57;
const REV_BG = 0.65;
const REV_TXT = 0.62;
const SCALE_BOW = 1.14;
const SCALE_WOB = 1.14;
const LO_BOW_OFFSET = 0.027;
const LO_WOB_OFFSET = 0.027;
const LO_CLIP = 0.1;

function srgbToY(r: number, g: number, b: number): number {
  return (
    0.2126729 * Math.pow(r / 255, 2.4) +
    0.7151522 * Math.pow(g / 255, 2.4) +
    0.072175 * Math.pow(b / 255, 2.4)
  );
}

/**
 * Computes signed APCA W3 (`0.0.98G-4g`) lightness contrast (`Lc`) between an
 * sRGB foreground and background triplet (`0..255` per channel).
 * Positive values indicate dark text on a light background (BoW); negative
 * values indicate light text on a dark background (WoB).
 */
export function computeApcaContrast(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number],
): number {
  let yTxt = srgbToY(fg[0], fg[1], fg[2]);
  let yBg = srgbToY(bg[0], bg[1], bg[2]);
  if (yTxt < BLK_THRS) yTxt += Math.pow(BLK_THRS - yTxt, BLK_CLMP);
  if (yBg < BLK_THRS) yBg += Math.pow(BLK_THRS - yBg, BLK_CLMP);
  if (Math.abs(yBg - yTxt) < DELTA_Y_MIN) return 0;

  if (yBg > yTxt) {
    const sapc =
      (Math.pow(yBg, NORM_BG) - Math.pow(yTxt, NORM_TXT)) * SCALE_BOW;
    return sapc < LO_CLIP ? 0 : (sapc - LO_BOW_OFFSET) * 100;
  }
  const sapc = (Math.pow(yBg, REV_BG) - Math.pow(yTxt, REV_TXT)) * SCALE_WOB;
  return sapc > -LO_CLIP ? 0 : (sapc + LO_WOB_OFFSET) * 100;
}

function compositeOver(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  if (a >= 0.999) return [top[0], top[1], top[2], 1];
  if (a <= 0.001) return bottom;
  const outA = a + bottom[3] * (1 - a);
  if (outA <= 0.001) return [0, 0, 0, 0];
  return [
    (top[0] * a + bottom[0] * bottom[3] * (1 - a)) / outA,
    (top[1] * a + bottom[1] * bottom[3] * (1 - a)) / outA,
    (top[2] * a + bottom[2] * bottom[3] * (1 - a)) / outA,
    outA,
  ];
}

function scaleAlpha(c: Rgba, factor: number): Rgba {
  return [c[0], c[1], c[2], c[3] * factor];
}

function formatRgb(c: Rgba): string {
  return `rgb(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])})`;
}

function createColorParser(doc: Document): ((raw: string) => Rgba) | null {
  const canvas = doc.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const cache = new Map<string, Rgba>();
  return (raw: string): Rgba => {
    if (!raw || raw === "none" || raw === "transparent") return [0, 0, 0, 0];
    const cached = cache.get(raw);
    if (cached) return cached;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0, 0, 0, 0)";
    ctx.fillStyle = raw;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    const rgba: Rgba = [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    cache.set(raw, rgba);
    return rgba;
  };
}

const TEXT_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "email",
  "url",
  "tel",
  "number",
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
  "button",
  "submit",
  "reset",
]);

interface ExtractedText {
  readonly text: string;
  readonly isPlaceholder: boolean;
}

function directVisibleText(el: Element): ExtractedText {
  const tag = el.tagName.toLowerCase();
  if (tag === "input") {
    const input = el as HTMLInputElement;
    const type = (input.getAttribute("type") ?? "text").toLowerCase();
    if (type === "password") {
      if (input.value && input.value.length > 0) {
        return { text: "••••", isPlaceholder: false };
      }
      const ph = (input.placeholder ?? "").replace(/\s+/g, " ").trim();
      return ph
        ? { text: ph, isPlaceholder: true }
        : { text: "", isPlaceholder: false };
    }
    if (!TEXT_INPUT_TYPES.has(type)) return { text: "", isPlaceholder: false };
    const valueText = (input.value ?? "").replace(/\s+/g, " ").trim();
    if (valueText) return { text: valueText, isPlaceholder: false };
    if (type !== "button" && type !== "submit" && type !== "reset") {
      const ph = (input.placeholder ?? "").replace(/\s+/g, " ").trim();
      if (ph) return { text: ph, isPlaceholder: true };
    }
    return { text: "", isPlaceholder: false };
  }
  if (tag === "textarea") {
    const textarea = el as HTMLTextAreaElement;
    const valueText = (textarea.value ?? "").replace(/\s+/g, " ").trim();
    if (valueText) return { text: valueText, isPlaceholder: false };
    const ph = (textarea.placeholder ?? "").replace(/\s+/g, " ").trim();
    return ph
      ? { text: ph, isPlaceholder: true }
      : { text: "", isPlaceholder: false };
  }
  if (tag === "select") {
    const select = el as HTMLSelectElement;
    const opt = select.selectedOptions?.[0];
    return {
      text: (opt?.textContent ?? "").replace(/\s+/g, " ").trim(),
      isPlaceholder: false,
    };
  }
  let out = "";
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === 3 && node.textContent) {
      out += node.textContent;
    }
  }
  return { text: out.replace(/\s+/g, " ").trim(), isPlaceholder: false };
}

function directTextBounds(
  el: Element,
  doc: Document,
  isDisplayContents: boolean,
): DOMRect | null {
  const tag = el.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    if (isDisplayContents) return null;
    const rect = el.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1 ? rect : null;
  }
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  const range = doc.createRange();
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType !== 3 || !node.textContent || !node.textContent.trim()) {
      continue;
    }
    range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    if (r.width >= 1 && r.height >= 1) {
      if (r.left < left) left = r.left;
      if (r.top < top) top = r.top;
      if (r.right > right) right = r.right;
      if (r.bottom > bottom) bottom = r.bottom;
    }
  }
  if (Number.isFinite(left)) {
    return new DOMRect(left, top, right - left, bottom - top);
  }
  if (isDisplayContents) return null;
  const rect = el.getBoundingClientRect();
  return rect.width >= 1 && rect.height >= 1 ? rect : null;
}

function isVisuallyHiddenSelf(
  rect: DOMRect,
  style: CSSStyleDeclaration,
): boolean {
  if (rect.width < 1 || rect.height < 1) return true;
  if (
    (style.position === "absolute" ||
      style.overflow === "hidden" ||
      style.overflow === "clip") &&
    rect.width <= 2 &&
    rect.height <= 2
  ) {
    return true;
  }
  if (
    style.clip === "rect(0px, 0px, 0px, 0px)" ||
    style.clipPath === "inset(50%)"
  ) {
    return true;
  }
  return false;
}

function establishesFixedContainingBlock(style: CSSStyleDeclaration): boolean {
  return (
    (Boolean(style.transform) && style.transform !== "none") ||
    (Boolean(style.filter) && style.filter !== "none") ||
    (Boolean(style.perspective) && style.perspective !== "none")
  );
}

function isVisuallyHidden(
  el: Element,
  rect: DOMRect,
  style: CSSStyleDeclaration,
  view: Window,
): boolean {
  if (isVisuallyHiddenSelf(rect, style)) return true;
  let escapePos: "none" | "absolute" | "fixed" =
    style.position === "fixed"
      ? "fixed"
      : style.position === "absolute"
        ? "absolute"
        : "none";
  let cur = el.parentElement;
  while (cur && cur.tagName !== "BODY" && cur.tagName !== "HTML") {
    const st = view.getComputedStyle(cur);
    if (st.display === "none") return true;
    const isFixedCB = establishesFixedContainingBlock(st);
    const isAbsCB = isFixedCB || st.position !== "static";
    const ancestorClipsChild =
      escapePos === "none" ||
      (escapePos === "absolute" && isAbsCB) ||
      (escapePos === "fixed" && isFixedCB);

    if (ancestorClipsChild) {
      if (
        st.clip === "rect(0px, 0px, 0px, 0px)" ||
        st.clipPath === "inset(50%)"
      ) {
        return true;
      }
      const clipsX = st.overflowX === "hidden" || st.overflowX === "clip";
      const clipsY = st.overflowY === "hidden" || st.overflowY === "clip";
      if (clipsX || clipsY) {
        const r = cur.getBoundingClientRect();
        if (r.width <= 2 && r.height <= 2) return true;
        if (
          clipsX &&
          (rect.right <= r.left + 0.5 || rect.left >= r.right - 0.5)
        ) {
          return true;
        }
        if (
          clipsY &&
          (rect.bottom <= r.top + 0.5 || rect.top >= r.bottom - 0.5)
        ) {
          return true;
        }
      }
      escapePos =
        st.position === "fixed"
          ? "fixed"
          : st.position === "absolute"
            ? "absolute"
            : "none";
    }
    cur = cur.parentElement;
  }
  return false;
}

const INTERACTIVE_LABEL_SELECTOR =
  'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"]';

function isDecorativePunctuation(text: string, el: Element): boolean {
  if (text.length > 2 || /[\p{L}\p{N}]/u.test(text)) return false;
  if (el.closest(INTERACTIVE_LABEL_SELECTOR)) return false;
  return true;
}

function thresholdsForTypography(
  fontSizePx: number,
  fontWeight: number,
): { readonly minErrorLc: number; readonly minWarnLc: number } {
  const isLarge =
    fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700);
  if (isLarge) {
    return { minErrorLc: 35, minWarnLc: 45 };
  }
  if (fontSizePx <= 12.5 && fontWeight < 700) {
    return { minErrorLc: 50, minWarnLc: 65 };
  }
  return { minErrorLc: 45, minWarnLc: 60 };
}

function resolveDefaultCanvas(doc: Document): Rgba {
  const view = doc.defaultView;
  const rootStyle = view?.getComputedStyle(doc.documentElement);
  const scheme = (rootStyle?.colorScheme ?? "").toLowerCase();
  const prefersDark =
    typeof view?.matchMedia === "function" &&
    view.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark =
    scheme === "dark" ||
    (scheme.includes("dark") && !scheme.includes("light")) ||
    (prefersDark && scheme.includes("dark"));
  return isDark ? [18, 18, 18, 1] : [255, 255, 255, 1];
}

interface ResolvedPaint {
  readonly fg: Rgba;
  readonly bg: Rgba;
  readonly unresolvable: boolean;
  readonly effectiveOpacity: number;
  readonly fontSizePx: number;
  readonly fontWeight: number;
}

function hasUnsupportedPaintEffect(style: CSSStyleDeclaration): boolean {
  if (style.filter && style.filter !== "none") return true;
  if (style.mixBlendMode && style.mixBlendMode !== "normal") return true;
  const backdrop = style.getPropertyValue("backdrop-filter").trim();
  if (backdrop && backdrop !== "none") return true;
  return false;
}

function rectCoversPoint(rect: DOMRect, x: number, y: number): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    x >= rect.left &&
    x <= rect.right &&
    y >= rect.top &&
    y <= rect.bottom
  );
}

function readForegroundStyle(
  style: CSSStyleDeclaration,
  parseColor: (raw: string) => Rgba,
): Rgba {
  const fill = style.getPropertyValue("-webkit-text-fill-color").trim();
  return parseColor(fill || style.color);
}

function resolvePaint(
  el: Element,
  textRect: DOMRect,
  view: Window,
  parseColor: (raw: string) => Rgba,
  fallbackCanvas: Rgba,
  isPlaceholder: boolean,
): ResolvedPaint {
  let unresolvable = false;
  let effectiveOpacity = 1;

  const sampleX = textRect.left + textRect.width / 2;
  const sampleY = textRect.top + textRect.height / 2;

  const elStyle = view.getComputedStyle(el);
  if (hasUnsupportedPaintEffect(elStyle)) {
    unresolvable = true;
  }
  let rawFg = readForegroundStyle(elStyle, parseColor);
  let fontSizePx = Number.parseFloat(elStyle.fontSize) || 16;
  let fontWeight = Number.parseInt(elStyle.fontWeight, 10) || 400;
  if (isPlaceholder) {
    const phStyle = view.getComputedStyle(el, "::placeholder");
    const phColorRaw =
      phStyle.getPropertyValue("-webkit-text-fill-color").trim() ||
      phStyle.color.trim();
    const phColor = phColorRaw ? parseColor(phColorRaw) : rawFg;
    const phOpRaw = Number.parseFloat(phStyle.opacity);
    const phOpacity = Number.isFinite(phOpRaw)
      ? Math.max(0, Math.min(1, phOpRaw))
      : 1;
    effectiveOpacity *= phOpacity;
    rawFg = scaleAlpha(phColor, phOpacity);
    const phFontSize = Number.parseFloat(phStyle.fontSize);
    if (Number.isFinite(phFontSize) && phFontSize > 0) fontSizePx = phFontSize;
    const phFontWeight = Number.parseInt(phStyle.fontWeight, 10);
    if (Number.isFinite(phFontWeight) && phFontWeight > 0) {
      fontWeight = phFontWeight;
    }
  }
  if (rawFg[3] < 0.05) {
    effectiveOpacity = 0;
  }
  const htmlEl = el.ownerDocument.documentElement;
  const bodyEl = el.ownerDocument.body;
  const htmlStyle = htmlEl ? view.getComputedStyle(htmlEl) : null;
  const bodyStyle = bodyEl ? view.getComputedStyle(bodyEl) : null;
  const htmlBg = htmlStyle
    ? parseColor(htmlStyle.backgroundColor)
    : ([0, 0, 0, 0] as Rgba);
  const htmlHasBgImg = Boolean(
    htmlStyle &&
    htmlStyle.backgroundImage &&
    htmlStyle.backgroundImage !== "none",
  );
  // Per CSS Backgrounds & Borders §2.11.2, when <html> paints no background,
  // <body>'s background propagates to the canvas (outside <body>'s opacity group).
  const bodyPropagatedToCanvas =
    Boolean(bodyEl) && htmlBg[3] <= 0.001 && !htmlHasBgImg;
  const propagatedBodyBg =
    bodyPropagatedToCanvas && bodyStyle
      ? parseColor(bodyStyle.backgroundColor)
      : ([0, 0, 0, 0] as Rgba);
  const canvasBg = bodyPropagatedToCanvas
    ? compositeOver(propagatedBodyBg, fallbackCanvas)
    : compositeOver(htmlBg, fallbackCanvas);
  const canvasHasBgImg =
    htmlHasBgImg ||
    Boolean(
      bodyPropagatedToCanvas &&
      bodyStyle &&
      bodyStyle.backgroundImage &&
      bodyStyle.backgroundImage !== "none",
    );

  const elIsCanvasSource =
    el === htmlEl || (el === bodyEl && bodyPropagatedToCanvas);
  const elCoversText =
    !elIsCanvasSource &&
    elStyle.display !== "contents" &&
    (el === bodyEl ||
      rectCoversPoint(el.getBoundingClientRect(), sampleX, sampleY));
  const elLocalBg: Rgba = elCoversText
    ? parseColor(elStyle.backgroundColor)
    : [0, 0, 0, 0];
  if (
    elCoversText &&
    elStyle.backgroundImage &&
    elStyle.backgroundImage !== "none"
  ) {
    unresolvable = true;
  }
  const elOpRaw = Number.parseFloat(elStyle.opacity);
  const elOpacity =
    elStyle.display === "contents"
      ? 1
      : Number.isFinite(elOpRaw)
        ? Math.max(0, Math.min(1, elOpRaw))
        : 1;
  effectiveOpacity *= elOpacity;

  // Porter-Duff source-over is associative, so walking bottom-up from `el` to
  // `html` and scaling both buffers' alpha at each `opacity < 1` stacking group
  // yields exact composited foreground and background colors without double-blending.
  let bgBuf: Rgba = scaleAlpha(elLocalBg, elOpacity);
  let fgBuf: Rgba = scaleAlpha(compositeOver(rawFg, elLocalBg), elOpacity);

  let cur = el.parentElement;
  while (cur) {
    const st = view.getComputedStyle(cur);
    if (hasUnsupportedPaintEffect(st)) {
      unresolvable = true;
    }
    const opRaw = Number.parseFloat(st.opacity);
    const nodeOpacity =
      st.display === "contents"
        ? 1
        : Number.isFinite(opRaw)
          ? Math.max(0, Math.min(1, opRaw))
          : 1;
    effectiveOpacity *= nodeOpacity;

    const isCanvasSource =
      cur === htmlEl || (cur === bodyEl && bodyPropagatedToCanvas);
    const paintsBox =
      st.display !== "contents" &&
      st.visibility !== "hidden" &&
      st.visibility !== "collapse";
    const coversText =
      !isCanvasSource &&
      paintsBox &&
      (cur === bodyEl ||
        rectCoversPoint(cur.getBoundingClientRect(), sampleX, sampleY));

    if (
      coversText &&
      bgBuf[3] < 0.999 &&
      st.backgroundImage &&
      st.backgroundImage !== "none"
    ) {
      unresolvable = true;
    }

    const parentBg: Rgba = coversText
      ? parseColor(st.backgroundColor)
      : [0, 0, 0, 0];
    bgBuf = scaleAlpha(compositeOver(bgBuf, parentBg), nodeOpacity);
    fgBuf = scaleAlpha(compositeOver(fgBuf, parentBg), nodeOpacity);
    cur = cur.parentElement;
  }

  if (bgBuf[3] < 0.999 && canvasHasBgImg) {
    unresolvable = true;
  }

  return {
    fg: compositeOver(fgBuf, canvasBg),
    bg: compositeOver(bgBuf, canvasBg),
    unresolvable,
    effectiveOpacity,
    fontSizePx,
    fontWeight,
  };
}

const SKIPPED_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "title",
  "template",
  "option",
]);

const SOLVED_COLOR_TOKENS = [
  "--axm-surface",
  "--axm-text-high",
  "--axm-text-strong",
  "--axm-text-subtle",
  "--axm-text-subtlest",
] as const;

function hasSolvedColorContext(style: CSSStyleDeclaration): boolean {
  for (const prop of SOLVED_COLOR_TOKENS) {
    if (style.getPropertyValue(prop).trim()) return true;
  }
  return false;
}

/**
 * Audits visible HTML text elements for APCA W3 (`0.0.98G-4g`) contrast
 * adequacy, flagging dark-mode polarity collapses and `opacity`-based text
 * dimming with exact per-element refs.
 */
export function checkColorContrast(
  doc: Document = document,
  options: ColorContrastOptions = {},
): ColorContrastFinding[] {
  const view = doc.defaultView;
  if (!view || !doc.body) return [];
  if (
    typeof view.matchMedia === "function" &&
    view.matchMedia("(forced-colors: active)").matches
  ) {
    return [];
  }

  const parseColor = createColorParser(doc);
  if (!parseColor) return [];

  const fallbackCanvas = resolveDefaultCanvas(doc);
  const findings: ColorContrastFinding[] = [];
  const codeBlockSeen = new Map<
    Element,
    Map<string, { finding: ColorContrastFinding; count: number }>
  >();
  const maxFindings = options.maxFindings ?? 100;

  for (const el of [doc.body, ...Array.from(doc.body.querySelectorAll("*"))]) {
    // Skip SVG subtrees where `fill` rather than `color` governs text paint.
    if (el.namespaceURI === "http://www.w3.org/2000/svg") continue;
    const tag = el.tagName.toLowerCase();
    if (SKIPPED_TAGS.has(tag)) continue;

    const { text, isPlaceholder } = directVisibleText(el);
    if (!text || isDecorativePunctuation(text, el)) continue;

    if (
      el.closest(
        'axm-devtools, [data-axm-mechanical], [aria-hidden="true"], [disabled], [aria-disabled="true"], [inert]',
      )
    ) {
      continue;
    }

    const style = view.getComputedStyle(el);
    const isDisplayContents = style.display === "contents";
    if (isDisplayContents) {
      if (style.visibility === "hidden" || style.visibility === "collapse") {
        continue;
      }
      const closedDetails = el.closest("details:not([open])");
      if (closedDetails && !el.closest("summary")) continue;
    } else if (!isElementVisible(el, style)) {
      continue;
    }

    const textRect = directTextBounds(el, doc, isDisplayContents);
    if (!textRect || isVisuallyHidden(el, textRect, style, view)) {
      continue;
    }

    const paint = resolvePaint(
      el,
      textRect,
      view,
      parseColor,
      fallbackCanvas,
      isPlaceholder,
    );
    if (paint.unresolvable || paint.effectiveOpacity < 0.05) continue;

    const signedLc = computeApcaContrast(
      [paint.fg[0], paint.fg[1], paint.fg[2]],
      [paint.bg[0], paint.bg[1], paint.bg[2]],
    );
    const lc = Math.abs(signedLc);
    const { fontSizePx, fontWeight } = paint;
    const { minErrorLc, minWarnLc } = thresholdsForTypography(
      fontSizePx,
      fontWeight,
    );
    if (lc >= minWarnLc) continue;

    const severity: "error" | "warning" = lc < minErrorLc ? "error" : "warning";
    const opacityDimmed = paint.effectiveOpacity < 0.99;
    const preEl = el.closest("pre");
    const inCode = Boolean(preEl || el.closest("code"));
    const fgStr = formatRgb(paint.fg);
    const bgStr = formatRgb(paint.bg);
    const selector = describeElement(el);

    const hasSolvedTokens = hasSolvedColorContext(style);
    let diagnosis: ColorContrastDiagnosis;
    let rule: string;
    let guidance: string;
    if (opacityDimmed) {
      diagnosis = "opacity-escape-hatch";
      rule = "color-contrast.opacity-dimmed";
      guidance = hasSolvedTokens
        ? ` Effective opacity is ${paint.effectiveOpacity.toFixed(2)}; replace opacity dimming with a solved Axiomatic text grade (.text-subtle / .text-subtlest) so contrast holds across light and dark polarity.`
        : ` Effective opacity is ${paint.effectiveOpacity.toFixed(2)}; avoid dimming text with opacity—use @design-axioms/color solved text grades (.text-subtle / .text-subtlest) so contrast holds across light and dark polarity.`;
    } else if (inCode) {
      diagnosis = "syntax-token";
      rule = "color-contrast.apca-text";
      guidance =
        " Syntax token color falls below the APCA floor on this surface; adjust the code theme token for this color scheme.";
    } else if (hasSolvedTokens) {
      diagnosis = "color-escape-hatch";
      rule = "color-contrast.escape-hatch";
      guidance =
        " Steps outside solved Axiomatic Color tokens on this surface; pair a semantic .surface-* container with a solved text grade (.text-high / .text-strong / .text-subtle / .text-subtlest) instead of hardcoded color or background overrides.";
    } else {
      diagnosis = "unaxiomatized-color";
      rule = "color-contrast.apca-text";
      guidance =
        " Declare a semantic surface and solved text grade (@design-axioms/color .surface-* + .text-strong / .text-subtle) so APCA contrast holds automatically across light and dark modes.";
    }

    // Deduplicate identical syntax-token findings scoped to each individual <pre> element,
    // typography threshold tier, and diagnosis so distinct rules/severities are never collapsed.
    const tokenKey = `${selector}|${fgStr}|${bgStr}|${minErrorLc}|${minWarnLc}|${severity}|${diagnosis}`;
    if (preEl) {
      const existing = codeBlockSeen.get(preEl)?.get(tokenKey);
      if (existing) {
        existing.count++;
        if (existing.finding.evidence) {
          (existing.finding.evidence as { occurrences?: number }).occurrences =
            existing.count;
        }
        continue;
      }
    }

    const sample = text.length > 36 ? `${text.slice(0, 35)}…` : text;
    const finding: ColorContrastFinding = attachElementRef(
      {
        schemaVersion: 1,
        check: "color-contrast",
        rule,
        severity,
        confidence: severity === "error" ? "confirmed" : "observed",
        selector,
        message: `Text "${sample}" has APCA |Lc| ${lc.toFixed(1)} (${fgStr} on ${bgStr} at ${fontSizePx.toFixed(1)}px/${fontWeight}), below the ${severity === "error" ? minErrorLc : minWarnLc} floor.${guidance}`,
        evidence: {
          lc: Number(lc.toFixed(1)),
          signedLc: Number(signedLc.toFixed(1)),
          minWarnLc,
          minErrorLc,
          fontSizePx: Number(fontSizePx.toFixed(1)),
          fontWeight,
          foreground: fgStr,
          background: bgStr,
          opacityDimmed,
          effectiveOpacity: Number(paint.effectiveOpacity.toFixed(3)),
          inCode,
          solvedColorContext: hasSolvedTokens,
          diagnosis,
        },
      },
      el,
    );

    if (preEl) {
      let blockMap = codeBlockSeen.get(preEl);
      if (!blockMap) {
        blockMap = new Map();
        codeBlockSeen.set(preEl, blockMap);
      }
      blockMap.set(tokenKey, { finding, count: 1 });
    }
    findings.push(finding);
  }

  if (findings.length > maxFindings) {
    // Prioritize errors ahead of warnings (and worst APCA |Lc| first) so
    // capping output never hides later contrast errors behind earlier warnings.
    findings.sort((a, b) => {
      if (a.severity !== b.severity) {
        return a.severity === "error" ? -1 : 1;
      }
      return (a.evidence?.lc ?? 0) - (b.evidence?.lc ?? 0);
    });
    return findings.slice(0, maxFindings);
  }

  return findings;
}
