// test/weekly-collect-tickets.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTickets } from '../weekly/collect/tickets.mjs';

const WINDOW = { start: '2026-07-25', end: '2026-07-31' };
const WEEK = '2026-W31';   // Monday = 2026-07-27

const LINEAR = {
  stamp: '2026-07-31',
  summary: [
    { person: 'kishan', team: 'Pieces', completed: 34, inProgress: 1, inReview: 4, todo: 6 },
    { person: 'kishan', team: 'GIT', completed: 37, inProgress: 0, inReview: 1, todo: 1 },
    { person: 'sanket', team: 'Pieces', completed: 9, inProgress: 0, inReview: 2, todo: 3 },
    { person: 'sanket', team: 'GIT', completed: 13, inProgress: 0, inReview: 3, todo: 0 },
    { person: 'ahmad', team: 'Pieces', completed: 2, inProgress: 0, inReview: 9, todo: 0 },
  ],
  events: [
    { d: '2026-07-27', p: 'kishan', t: 'Pieces' },
    { d: '2026-07-30', p: 'kishan', t: 'GIT' },
    { d: '2026-07-31', p: 'sanket', t: 'Pieces' },
    { d: '2026-07-25', p: 'sanket', t: 'Pieces' },   // Saturday — inside a Sat→Fri window
    { d: '2026-08-01', p: 'sanket', t: 'Pieces' },   // outside
    { d: '2026-07-10', p: 'kishan', t: 'GIT' },      // outside
  ],
  recent: [
    { id: 'PIE-101', title: 'Add Notion outputSchema', team: 'Pieces', assignee: 'kishan',
      status: 'Done', completedAt: '2026-07-27T09:00:00Z' },
    { id: 'GIT-1612', title: 'Bundler inlines sharp', team: 'GIT', assignee: 'kishan',
      status: 'Done', completedAt: '2026-07-10T09:00:00Z' },   // outside window
    { id: 'PIE-999', title: 'In flight', team: 'Pieces', assignee: 'sanket',
      status: 'In Progress', completedAt: null },
  ],
};

const GITHUB = {
  stamp: '2026-07-31',
  mergedEvents: [
    { d: '2026-07-27', p: 'kishan', kind: 'pieces' },
    { d: '2026-07-28', p: 'kishan', kind: 'platform' },
    { d: '2026-07-31', p: 'sanket', kind: 'pieces' },
    { d: '2026-07-10', p: 'sanket', kind: 'pieces' },
  ],
  reviews: { kishan: 199, sanket: 120, approx: false,
    events: [{ d: '2026-07-25', p: 'kishan', n: 1 }, { d: '2026-07-31', p: 'sanket', n: 1 }, { d: '2026-08-01', p: 'sanket', n: 2 }] },
};

const read = (over = {}) => (name) => ({ 'linear.json': LINEAR, 'github.json': GITHUB, ...over }[name]);

test('counts completions inside the window, per person', () => {
  const out = collectTickets({ window: WINDOW, weekId: WEEK, readJson: read(), linearRefreshPending: false });
  assert.equal(out.status, 'ok');
  assert.equal(out.total, 4);
  assert.deepEqual(out.byPerson, { kishan: 2, sanket: 2, odai: 0, talal: 0 });
});

test('merged PRs counted per person inside the window', () => {
  const out = collectTickets({ window: WINDOW, weekId: WEEK, readJson: read(), linearRefreshPending: false });
  assert.deepEqual(out.prsMerged, { kishan: 2, sanket: 1, odai: 0, talal: 0 });
});

test('reviews are dated by the review, inside the Sat-Fri week', () => {
  const out = collectTickets({ window: WINDOW, weekId: WEEK, readJson: read(), linearRefreshPending: false });
  assert.deepEqual(out.reviews, { kishan: 1, sanket: 1, odai: 0, talal: 0 });
});

test('a week with no review yields zeros, not a crash', () => {
  const gh = { ...GITHUB, reviews: { ...GITHUB.reviews, events: [] } };
  const out = collectTickets({ window: WINDOW, weekId: WEEK, readJson: read({ 'github.json': gh }), linearRefreshPending: false });
  assert.deepEqual(out.reviews, { kishan: 0, sanket: 0, odai: 0, talal: 0 });
});

test('shipped lists only completed issues inside the window', () => {
  const out = collectTickets({ window: WINDOW, weekId: WEEK, readJson: read(), linearRefreshPending: false });
  assert.deepEqual(out.shipped, [
    { id: 'PIE-101', title: 'Add Notion outputSchema', assignee: 'kishan', team: 'Pieces' },
  ]);
});

test('a pending Linear refresh degrades to no-data instead of undercounting', () => {
  const out = collectTickets({ window: WINDOW, weekId: WEEK, readJson: read(), linearRefreshPending: true });
  assert.equal(out.status, 'no-data');
  assert.match(out.reason, /Linear refresh pending/);
});

test('a missing data file degrades to no-data', () => {
  const out = collectTickets({
    window: WINDOW, weekId: WEEK, linearRefreshPending: false,
    readJson: () => { throw new Error('ENOENT linear.json'); },
  });
  assert.equal(out.status, 'no-data');
  assert.match(out.reason, /ENOENT/);
});

// The internal dashboard runs its own rolling window. Data that predates this
// week counts 0 everywhere, which is indistinguishable from a quiet week — so
// freshness is gated separately from the NEEDS-LINEAR-REFRESH marker.
test('data that does not reach the end of the window degrades to no-data', () => {
  const stale = { ...LINEAR, stamp: '2026-07-14' };
  const out = collectTickets({
    window: WINDOW, weekId: WEEK, linearRefreshPending: false,
    readJson: read({ 'linear.json': stale }),
  });
  assert.equal(out.status, 'no-data');
  assert.match(out.reason, /2026-07-14/);
  assert.match(out.reason, /2026-07-31/);
});

test('freshness uses the older of the two stamps', () => {
  const out = collectTickets({
    window: WINDOW, weekId: WEEK, linearRefreshPending: false,
    readJson: read({ 'github.json': { ...GITHUB, stamp: '2026-07-20' } }),
  });
  assert.equal(out.status, 'no-data');
  assert.match(out.reason, /2026-07-20/);
});

test('data stamped exactly on the window end is fresh enough', () => {
  const out = collectTickets({ window: WINDOW, weekId: WEEK, readJson: read(), linearRefreshPending: false });
  assert.equal(out.status, 'ok');
});

test('missing stamps degrade rather than being assumed fresh', () => {
  const { stamp, ...noStamp } = LINEAR;
  const out = collectTickets({
    window: WINDOW, weekId: WEEK, linearRefreshPending: false,
    readJson: read({ 'linear.json': noStamp, 'github.json': (({ stamp: _s, ...g }) => g)(GITHUB) }),
  });
  assert.equal(out.status, 'no-data');
  assert.match(out.reason, /stamp/);
});

test('an empty week is a real zero, not no-data', () => {
  const out = collectTickets({
    window: { start: '2026-06-06', end: '2026-06-12' }, weekId: '2026-W24',
    readJson: read(), linearRefreshPending: false,
  });
  assert.equal(out.status, 'ok');
  assert.equal(out.total, 0);
  assert.deepEqual(out.byPerson, { kishan: 0, sanket: 0, odai: 0, talal: 0 });
});

// ── the review queue ────────────────────────────────────────────────────────
// Closed-this-week is the headline and it cannot see work that is done but not
// landed. Linear can: both boards carry an `In Review` state, and the internal
// dashboard's per-person summary already counts it.
test('tickets in review are summed across both boards', () => {
  const out = collectTickets({ window: WINDOW, weekId: WEEK, readJson: read(), linearRefreshPending: false });
  assert.equal(out.inReview, 10);
});

// Scoped to the same two people the box names underneath. The fixture parks 9
// on a third person precisely so a number that swallowed the whole workspace
// fails here rather than on the page, where nobody could tell 10 from 19.
test('only the people the tile reports on are counted', () => {
  // Someone outside the roster entirely — Ahmad authors the step-settings work
  // upstream but is not on this team's people list, so his queue is not this
  // tile's queue. `odai` was the outsider here until 2026-09-19, when he joined
  // the roster and this test started passing for the wrong reason.
  const summary = [{ person: 'ahmad', team: 'Pieces', inReview: 7 }];
  const out = collectTickets({ window: WINDOW, weekId: WEEK, linearRefreshPending: false,
    readJson: read({ 'linear.json': { ...LINEAR, summary } }) });
  assert.equal(out.inReview, null, 'a queue belonging to nobody this tile names is not this tile\'s queue');
});

// A queue that was looked at and found empty is a 0 and must survive as one —
// it is the honest answer to "what is waiting?", and the view keeps it apart
// from the null below.
test('an empty queue is zero, not null', () => {
  const summary = [{ person: 'kishan', team: 'Pieces', inReview: 0 }, { person: 'sanket', team: 'GIT', inReview: 0 }];
  const out = collectTickets({ window: WINDOW, weekId: WEEK, linearRefreshPending: false,
    readJson: read({ 'linear.json': { ...LINEAR, summary } }) });
  assert.equal(out.inReview, 0);
});

// The refresh that writes linear.json predates this field, and every archived
// week was collected without it. A missing or malformed summary is "not
// measured", never "nothing in review".
test('a file with no usable summary reports no queue rather than an empty one', () => {
  for (const summary of [undefined, null, {}, 'four', [{ person: 'kishan', inReview: 'four' }]]) {
    const out = collectTickets({ window: WINDOW, weekId: WEEK, linearRefreshPending: false,
      readJson: read({ 'linear.json': { ...LINEAR, summary } }) });
    assert.equal(out.status, 'ok', 'the queue is detail — losing it must not degrade the tile');
    assert.equal(out.inReview, null, `summary ${JSON.stringify(summary)} should yield null`);
  }
});
