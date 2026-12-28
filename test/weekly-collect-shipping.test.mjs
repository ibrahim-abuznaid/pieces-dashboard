// test/weekly-collect-shipping.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectShipping } from '../weekly/collect/shipping.mjs';

const WINDOW = { start: '2026-07-25', end: '2026-07-31' };
const WEEK = '2026-W31';   // Monday = 2026-07-27

const GITHUB = {
  stamp: '2026-07-31',
  mergedEvents: [
    { d: '2026-07-27', p: 'kishan', kind: 'pieces' },
    { d: '2026-07-28', p: 'kishan', kind: 'platform' },
    { d: '2026-07-29', p: 'odai', kind: 'mixed' },
    { d: '2026-07-31', p: 'sanket', kind: 'pieces' },
    { d: '2026-07-30', p: 'talal', kind: 'pieces' },
    { d: '2026-07-10', p: 'sanket', kind: 'pieces' },   // outside the window
    { d: '2026-07-28', p: 'ahmad', kind: 'pieces' },    // outside the roster
  ],
  reviews: { approx: false, events: [
    { d: '2026-07-25', p: 'kishan', n: 1 },   // Saturday: the week's first day
    { d: '2026-07-28', p: 'kishan', n: 1 },   // same PR again: one PR reviewed
    { d: '2026-07-31', p: 'kishan', n: 2 },
    { d: '2026-07-29', p: 'odai', n: 2 },     // same PR, another reviewer
    { d: '2026-07-24', p: 'sanket', n: 3 },   // the day before
    { d: '2026-08-01', p: 'sanket', n: 3 },   // the day after: in the Mon-Sun week, not in this one
    { d: '2026-07-30', p: 'ahmad', n: 4 },    // outside the roster
  ] },
  recentPrs: [
    { number: 15611, title: 'chore(aws-bedrock): bump', author: 'kishan', state: 'MERGED',
      mergedAt: '2026-07-27T13:57:00Z', kind: 'pieces', url: 'https://github.com/x/1' },
    { number: 15600, title: 'still open', author: 'odai', state: 'OPEN',
      mergedAt: null, kind: 'pieces', url: 'https://github.com/x/2' },
    { number: 15500, title: 'merged last month', author: 'sanket', state: 'MERGED',
      mergedAt: '2026-07-10T09:00:00Z', kind: 'pieces', url: 'https://github.com/x/3' },
  ],
};

const read = (over = {}) => (name) => ({ 'github.json': GITHUB, ...over }[name]);

test('merged PRs are counted per person inside the window', () => {
  const out = collectShipping({ window: WINDOW, weekId: WEEK, readJson: read() });
  assert.equal(out.status, 'ok');
  assert.equal(out.prsMerged, 5);
  assert.deepEqual(out.byPerson, { kishan: 2, sanket: 1, odai: 1, talal: 1 });
});

// The roster is the whole point of this tile existing: Odai and Talal were
// shipping for months with nothing on the page. A regression that drops them
// reads as a quiet week, not as an error.
test('the two people added in September are counted', () => {
  const { byPerson } = collectShipping({ window: WINDOW, weekId: WEEK, readJson: read() });
  assert.equal(byPerson.odai, 1);
  assert.equal(byPerson.talal, 1);
});

test('somebody outside the roster is not counted', () => {
  const { prsMerged } = collectShipping({ window: WINDOW, weekId: WEEK, readJson: read() });
  assert.equal(prsMerged, 5, "ahmad's PR is not this team's PR");
});

// `mixed` is a PR that changed a piece AND something else. It touched a piece,
// so it counts: excluding it would under-report the team's own subject.
test('a piece PR is one that touched packages/pieces, mixed included', () => {
  const { piecePrs, prsMerged } = collectShipping({ window: WINDOW, weekId: WEEK, readJson: read() });
  assert.equal(piecePrs, 4);
  assert.equal(prsMerged, 5, 'the platform PR is still a merged PR');
});

test('reviews count the PRs each person reviewed inside the Sat-Fri week, once each', () => {
  const out = collectShipping({ window: WINDOW, weekId: WEEK, readJson: read() });
  assert.deepEqual(out.reviewsByPerson, { kishan: 2, sanket: 0, odai: 1, talal: 0 });
  assert.equal(out.reviews, 3);
  assert.equal(out.reviewsApprox, false);
});

test('a week with no review reads as zero, not as a crash', () => {
  const out = collectShipping({ window: WINDOW, weekId: WEEK,
    readJson: read({ 'github.json': { ...GITHUB, reviews: { events: [] } } }) });
  assert.equal(out.status, 'ok');
  assert.equal(out.reviews, 0);
});

// The old file counted a PR by its last update, not by the review's own date.
test('a file without dated reviews is not measured, never the old weekly count', () => {
  const out = collectShipping({ window: WINDOW, weekId: WEEK,
    readJson: read({ 'github.json': { ...GITHUB, reviews: { weekly: [{ w: '2026-07-27', kishan: 12 }] } } }) });
  assert.equal(out.status, 'ok');
  assert.equal(out.prsMerged, 5);
  assert.equal(out.reviews, null);
});

test('the strip carries only PRs merged inside the window', () => {
  const { shipped } = collectShipping({ window: WINDOW, weekId: WEEK, readJson: read() });
  assert.deepEqual(shipped.map((p) => p.number), [15611]);
});

// The headline comes from mergedEvents, which is complete; the strip comes from
// recentPrs, which is capped upstream. A short strip under a true number is the
// intended shape -- the alternative is trimming the number to match the list.
test('a capped strip does not cap the headline', () => {
  const out = collectShipping({ window: WINDOW, weekId: WEEK,
    readJson: read({ 'github.json': { ...GITHUB, recentPrs: [] } }) });
  assert.equal(out.prsMerged, 5);
  assert.deepEqual(out.shipped, []);
});

// ── freshness ───────────────────────────────────────────────────────────────
// The internal dashboard runs its own rolling window. Data that predates this
// week yields 0 everywhere, which is indistinguishable from a week in which
// nobody merged anything -- and publishing that as a fact about the team is the
// exact failure this gate exists to prevent.
test('data that does not reach the end of the window degrades to no-data', () => {
  const out = collectShipping({ window: WINDOW, weekId: WEEK,
    readJson: read({ 'github.json': { ...GITHUB, stamp: '2026-07-30' } }) });
  assert.equal(out.status, 'no-data');
  assert.match(out.reason, /2026-07-30/);
});

test('data stamped exactly on the window end is fresh enough', () =>
  assert.equal(collectShipping({ window: WINDOW, weekId: WEEK, readJson: read() }).status, 'ok'));

test('a missing stamp degrades rather than being assumed fresh', () => {
  const { stamp, ...noStamp } = GITHUB;
  const out = collectShipping({ window: WINDOW, weekId: WEEK, readJson: read({ 'github.json': noStamp }) });
  assert.equal(out.status, 'no-data');
});

test('a missing data file degrades instead of throwing', () => {
  const out = collectShipping({ window: WINDOW, weekId: WEEK,
    readJson: () => { throw new Error('ENOENT'); } });
  assert.equal(out.status, 'no-data');
  assert.match(out.reason, /ENOENT/);
});

// A genuinely quiet week is a zero, and a zero is publishable.
test('an empty week is a real zero, not no-data', () => {
  const out = collectShipping({ window: { start: '2026-06-06', end: '2026-06-12' }, weekId: '2026-W24',
    readJson: read() });
  assert.equal(out.status, 'ok');
  assert.equal(out.prsMerged, 0);
  assert.deepEqual(out.byPerson, { kishan: 0, sanket: 0, odai: 0, talal: 0 });
});
