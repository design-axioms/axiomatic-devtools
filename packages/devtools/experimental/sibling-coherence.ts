/**
 * Nightly experimental check: Sibling Switcher coherence audit.
 *
 * Detects repeated sibling items in a single list or Grid where peer
 * `data-axm="Switcher"` elements split across mixed `"row"` and `"column"`
 * arrangements (e.g. 1 of 6 delegate headers staying `row` while 5 flip to
 * `column`). Advisory confidence until cohort Switchers are evaluated.
 *
 * @experimental AXM_DEVTOOLS_SIBLING_COHERENCE
 */
import {
  attachElementRef,
  describeElement,
  type DevtoolsFinding,
} from "../types.ts";

export interface SiblingCoherenceEvidence extends Record<string, unknown> {
  readonly totalSiblings: number;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly switcherSelectors: readonly string[];
}

export type SiblingCoherenceFinding = DevtoolsFinding<SiblingCoherenceEvidence>;

/**
 * Scans list/grid containers (`ul`, `ol`, `[data-axm="Grid"]`, `[data-axm="Stack"]`)
 * with 3+ direct children and flags when matching peer `Switcher`s inside those
 * children diverge between `"row"` and `"column"`.
 *
 * @experimental AXM_DEVTOOLS_SIBLING_COHERENCE
 */
export function checkSiblingCoherence(
  doc: Document = document,
): SiblingCoherenceFinding[] {
  const findings: SiblingCoherenceFinding[] = [];
  const containers = Array.from(
    doc.body.querySelectorAll(
      'ul, ol, [data-axm="Grid" i], [data-axm="Stack" i]',
    ),
  );

  for (const container of containers) {
    const items = Array.from(container.children).filter(
      (c) =>
        !c.hasAttribute("data-axm-mechanical") && !c.hasAttribute("hidden"),
    );
    if (items.length < 3) continue;

    // Group peer Switchers by their local descriptor (tag + class) across direct children
    const byRole = new Map<
      string,
      Array<{ el: Element; arrangement: string }>
    >();
    for (const item of items) {
      const sw = item.querySelector(
        '[data-axm="Switcher" i][data-axm-arrangement]',
      );
      if (!sw) continue;
      const arrangement = sw.getAttribute("data-axm-arrangement") ?? "";
      if (arrangement !== "row" && arrangement !== "column") continue;
      const role = describeElement(sw);
      const list = byRole.get(role) ?? [];
      list.push({ el: sw, arrangement });
      byRole.set(role, list);
    }

    for (const [role, peers] of byRole) {
      if (peers.length < 3) continue;
      const rowCount = peers.filter((p) => p.arrangement === "row").length;
      const columnCount = peers.length - rowCount;
      if (rowCount > 0 && columnCount > 0) {
        findings.push(
          attachElementRef(
            {
              schemaVersion: 1,
              check: "sibling-coherence",
              rule: "sibling-coherence.mixed-switcher",
              feature: "AXM_DEVTOOLS_SIBLING_COHERENCE",
              severity: "warning",
              confidence: "heuristic",
              selector: describeElement(container),
              message: `Sibling ${role} Switchers diverged inside ${describeElement(container)}: ${rowCount} in row, ${columnCount} in column.`,
              evidence: {
                totalSiblings: peers.length,
                rowCount,
                columnCount,
                switcherSelectors: peers.map((p) => describeElement(p.el)),
              },
            },
            container,
          ),
        );
      }
    }
  }

  return findings;
}
