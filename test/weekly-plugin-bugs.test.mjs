import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectQaSweeps } from '../weekly/collect/qa-sweeps.mjs';
import { buildView } from '../weekly/lib/view.mjs';
import { uiPrsByPiece, nothingToImprove } from '../lib/ui-prs.mjs';

const W = { start: '2026-12-19', end: '2026-12-25' };
const t = (id, project, createdAt, over = {}) => ({ id, project, team: 'Pieces', assignee: 'odai', statusType: 'backlog',
  status: 'Backlog', createdAt, completedAt: null, canceledAt: null, ...over });
const QA = () => ({ stamp: '2026-12-26',
  projects: [{ id: 'P-PIE-518', name: 'Piece review sweep W1.1' }, { id: 'P-PIE-366', name: 'qa sweep 3' }],
  tickets: [
    t('PIE-1', 'P-PIE-366', '2026-12-20'),
    t('PIE-10', 'P-PIE-518', '2026-12-24'),
    t('PIE-9', 'P-PIE-518', '2026-12-20', { statusType: 'completed', status: 'Done', completedAt: '2026-12-22' }),
    t('PIE-8', 'P-PIE-518', '2026-12-10'),
    t('PIE-11', 'P-PIE-518', '2026-12-21', { statusType: 'duplicate', status: 'Duplicate' }),
    t('PIE-12', 'P-PIE-518', '2026-12-26'),
  ] });
const collect = (qa = QA()) => collectQaSweeps({ window: W, readJson: () => qa, qaRefreshPending: false });

test('plugin bugs are the piece-review project alone, and stay in the QA totals', () => {
  const out = collect();
  assert.equal(out.total, 4);
  assert.deepEqual([out.plugin.total, out.plugin.fixed, out.plugin.openedThisWeek], [3, 1, 2]);
  assert.deepEqual(out.plugin.openedIds, ['PIE-9', 'PIE-10']);
});

test('no piece-review ticket, no plugin block', () => {
  const qa = QA();
  qa.tickets = qa.tickets.filter((x) => x.project === 'P-PIE-366');
  assert.equal('plugin' in collect(qa), false);
});

const archive = () => JSON.parse(readFileSync(new URL('../weekly/data/weeks.json', import.meta.url), 'utf8'));
const tile = (a, key, weekId) => buildView(a, { weekId }).tiles.find((x) => x.key === key);

test('the plugin tile shows ids only, and is absent before the plugin filed anything', () => {
  const x = tile(archive(), 'pluginBugs', '2026-W52');
  assert.equal(x.value, 715);
  assert.equal(x.delta, 432);
  assert.ok([...x.strip.items, ...x.strip.rest].every((i) => i.name === '' && /^PIE-\d+$/.test(i.id)));
  assert.equal(tile(archive(), 'pluginBugs', '2026-W45'), undefined);
});

test('the review queue is split between the team and the community', () => {
  const a = archive();
  const split = tile(a, 'uiImprovements', '2026-W52');
  assert.equal(split.reviewSplit.team + split.reviewSplit.community, split.inReview);
  a.weeks.at(-1).uiImprovements.roster.find((r) => r.stage === 'review').author = undefined;
  assert.equal(tile(a, 'uiImprovements', a.weeks.at(-1).week).reviewSplit, null, 'an unknown author means no split');
});

test('a merged UI PR counts on a small form only', () => {
  const prs = uiPrsByPiece([
    { number: 2, title: 'feat(rss): ui improvement', mergedAt: '2026-10-03T00:00:00Z', author: { login: 'Talaljaber' } },
    { number: 3, title: 'feat(rss): ui improvement', mergedAt: '2026-11-03T00:00:00Z', author: { login: 'x' } },
    { number: 4, title: 'fix(slack): retry', mergedAt: '2026-10-03T00:00:00Z' },
  ]);
  assert.deepEqual(Object.keys(prs), ['rss']);
  assert.equal(prs.rss.pr, 2);
  assert.equal(nothingToImprove({ maxFields: 3 }, prs.rss), true);
  assert.equal(nothingToImprove({ maxFields: 9 }, prs.rss), false);
  assert.equal(nothingToImprove({}, prs.rss), false);
  assert.equal(nothingToImprove({ maxFields: 1 }, undefined), false);
});
