// lib/ui-prs.mjs
// `feat(rss): ui improvement` → { rss: { pr, author, mergedAt } }. The piece is the
// title's scope; the earliest merge into main wins, as for every other landing.
const TITLE = /^\w+\(([a-z0-9-]+)\)!?:\s*ui improvements?\b/i;

// A form this small has nothing to group: 33 of the 36 unseen PRs were on pieces whose
// biggest step has 3 fields or fewer.
export const SMALL_FORM = 3;

export function uiPrsByPiece(prs) {
  const out = {};
  for (const p of [...prs].sort((a, b) => a.mergedAt.localeCompare(b.mergedAt) || a.number - b.number)) {
    const slug = TITLE.exec(p.title ?? '')?.[1];
    if (!slug || out[slug] || (p.baseRefName ?? 'main') !== 'main') continue;
    out[slug] = { pr: p.number, author: p.author?.login ?? null, mergedAt: p.mergedAt };
  }
  return out;
}

export const nothingToImprove = (cov, uiPr) =>
  Boolean(uiPr) && typeof cov?.maxFields === 'number' && cov.maxFields <= SMALL_FORM;
