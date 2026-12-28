import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectShipping } from '../weekly/collect/shipping.mjs';
import { buildView } from '../weekly/lib/view.mjs';

test('a failed review fetch costs the reviews tile and nothing else', () => {
  const github = { stamp: '2026-12-26', reviews: { failed: 'HTTP 502', events: [] },
    mergedEvents: [{ d: '2026-12-22', p: 'odai', n: 1, kind: 'pieces' }] };
  const s = collectShipping({ window: { start: '2026-12-19', end: '2026-12-25' }, readJson: () => github });
  assert.equal(s.status, 'ok');
  assert.equal(s.prsMerged, 1);
  assert.equal(s.reviews, null);

  const archive = JSON.parse(readFileSync(new URL('../weekly/data/weeks.json', import.meta.url), 'utf8'));
  const week = archive.weeks.at(-1);
  week.shipping = s;
  week.tickets.reviews = null;
  const tiles = buildView(archive, { weekId: week.week }).tiles;
  assert.equal(tiles.find((t) => t.key === 'prsMerged').value, 1);
  assert.notEqual(tiles.find((t) => t.key === 'reviews').status, 'ok');
});
