// test/weekly-targets.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TARGET_KEYS, validateTargets, validateTargetsFile, targetsForWeek } from '../weekly/lib/targets.mjs';

const FILE = { from: '2026-W40', targets: { aiActions: { kishan: 20, odai: 20 }, tickets: { kishan: 5 } } };

test('the committed targets file is valid and starts at W39', () => {
  const file = JSON.parse(readFileSync(new URL('../weekly/data/targets.json', import.meta.url), 'utf8'));
  assert.doesNotThrow(() => validateTargetsFile(file));
  assert.equal(file.from, '2026-W39');
  assert.deepEqual(file.targets, {
    aiActions: { kishan: 20, odai: 20 },
    uiImprovements: { talal: 15 },
    tickets: { kishan: 5, odai: 5 },
  });
});

test('only the four tiles that carry targets are accepted', () =>
  assert.deepEqual(TARGET_KEYS, ['aiActions', 'uiImprovements', 'connectionIdentifier', 'testing', 'tickets']));

test('an unknown workstream is named in the error', () =>
  assert.throws(() => validateTargets({ aiAction: { kishan: 20 } }), /targets\.aiAction: no such workstream/));

test('a person off the roster is named in the error', () =>
  assert.throws(() => validateTargets({ tickets: { ahmad: 5 } }), /targets\.tickets\.ahmad: not on the team roster/));

test('without a roster, only the shape is checked', () => {
  assert.doesNotThrow(() => validateTargets({ tickets: { ahmad: 5 } }, 'targets', { roster: null }));
  assert.throws(() => validateTargets({ tickets: { ahmad: '5' } }, 'targets', { roster: null }), /must be a positive integer/);
});

test('a target must be a positive integer — a string, a zero or a fraction is a typo', () => {
  for (const bad of ['20', 0, -1, 2.5, null]) {
    assert.throws(() => validateTargets({ tickets: { kishan: bad } }), /targets\.tickets\.kishan must be a positive integer/);
  }
});

test('the file needs a real week id in `from`', () => {
  assert.throws(() => validateTargetsFile({ ...FILE, from: 'W40' }), /from must be YYYY-Wnn/);
  assert.throws(() => validateTargetsFile({ targets: FILE.targets }), /from must be YYYY-Wnn/);
});

test('targets apply from `from` on, and never to a week before it', () => {
  assert.equal(targetsForWeek(FILE, '2026-W39'), null);
  assert.deepEqual(targetsForWeek(FILE, '2026-W40'), FILE.targets);
  assert.deepEqual(targetsForWeek(FILE, '2027-W02'), FILE.targets);
  assert.equal(targetsForWeek(null, '2026-W40'), null);
});

test('the snapshot gets a COPY — editing the file later cannot reach into history', () => {
  const t = targetsForWeek(FILE, '2026-W40');
  t.aiActions.kishan = 1;
  assert.equal(FILE.targets.aiActions.kishan, 20);
});

import { targetsFor, checkedByPerson } from '../weekly/lib/targets.mjs';

const AI = { key: 'aiActions', done: ['merged', 'approved'] };
const UI = { key: 'uiImprovements', done: ['live', 'merged'] };
const TESTING = { key: 'testing' };
const TICKETS = { key: 'tickets' };

const row = (name, stage, author) => ({ name, actions: 1, stage, ...(author ? { author } : {}) });
const wk = (week, over = {}) => ({ week, start: '2026-09-26', end: '2026-10-02', builtAt: '2026-10-03', decisions: [], ...over });
const ok = (roster, more = {}) => ({ status: 'ok', roster, ...more });

const TARGETS = { aiActions: { kishan: 20, odai: 20 }, uiImprovements: { talal: 15 },
                  testing: { sanket: 70 }, tickets: { kishan: 5, odai: 5 } };

const W39 = wk('2026-W39', {
  aiActions: ok([row('gmail', 'merged', 'kishanprmr'), row('asana', 'pr-open', 'kishanprmr')]),
  uiImprovements: ok([row('slack', 'merged', 'Talaljaber')]),
  testing: ok([row('apify', 'covered')]),
});
const W40 = wk('2026-W40', {
  targets: TARGETS,
  aiActions: ok([
    row('gmail', 'merged', 'kishanprmr'),        // done last week — not this week's
    row('asana', 'approved', 'kishanprmr'),      // approved this week — counts now
    row('docs', 'merged', 'kishanprmr'),         // one PR, two pieces: both count
    row('sheets', 'merged', 'kishanprmr'),
    row('notion', 'merged', 'OdaiAhmed99'),
    row('hubspot', 'merged', 'Talaljaber'),      // on the team, no AI target
    row('stripe', 'merged', 'ibrahim-abuznaid'), // off the team
    row('mistral', 'merged'),                    // no author found
    row('zoom', 'pr-open', 'OdaiAhmed99'),       // not done
  ]),
  uiImprovements: ok([row('slack', 'live', 'Talaljaber'), row('gmail', 'merged', 'talaljaber')]),
  testing: ok([row('apify', 'covered'), row('slack', 'covered'), row('gmail', 'covered')]),
  tickets: { status: 'ok', total: 9, byPerson: { kishan: 6, sanket: 1, odai: 2, talal: 0 } },
  qaSweeps: { status: 'ok', total: 0, fixed: 0, fixedThisWeek: 0, byPerson: {}, others: { fixed: 0, fixedThisWeek: 0 }, unassigned: { fixed: 0, fixedThisWeek: 0 }, projects: [], fixedIds: [] },
});
const WEEKS = [W39, W40];

test('AI actions: newly done pieces credited to their PR author', () => {
  const t = targetsFor(AI, WEEKS, W40);
  assert.deepEqual(t.rows, [
    { person: 'kishan', name: 'Kishan', actual: 3, target: 20, hit: false, actions: null, newActions: null },
    { person: 'odai', name: 'Odai', actual: 1, target: 20, hit: false, actions: null, newActions: null },
  ]);
  assert.equal(t.also, 'Talal 1 · 1 other · 1 not credited');
});

test('the rows and the also line add up to every piece done this week', () => {
  const t = targetsFor(AI, WEEKS, W40);
  const alsoTotal = [...t.also.matchAll(/(\d+)/g)].reduce((s, m) => s + Number(m[1]), 0);
  const rowsTotal = t.rows.reduce((s, r) => s + r.actual, 0);
  assert.equal(rowsTotal + alsoTotal, 7, 'asana, docs, sheets, notion, hubspot, stripe, mistral');
});

test('an approved piece that merges the next week does not count twice', () => {
  const W41 = wk('2026-W41', { targets: TARGETS,
    aiActions: ok(W40.aiActions.roster.map((r) => (r.name === 'asana' ? { ...r, stage: 'merged' } : r))) });
  const t = targetsFor(AI, [W39, W40, W41], W41);
  assert.equal(t.rows.find((r) => r.person === 'kishan').actual, 0);
});

// Ibrahim's call 2026-10-03: from W40 an open AI-actions PR counts for its
// author the week it first appears, once. The headline stays main-only.
const AI_OPEN = { ...AI, credit: ['merged', 'approved', 'pr-open'], creditFrom: '2026-W40' };

test('from creditFrom on, an open PR counts for its author, and the row says how many are open', () => {
  const t = targetsFor(AI_OPEN, WEEKS, W40);
  assert.deepEqual(t.rows, [
    { person: 'kishan', name: 'Kishan', actual: 3, target: 20, hit: false, open: 0, actions: null, newActions: null },
    { person: 'odai', name: 'Odai', actual: 2, target: 20, hit: false, open: 1, actions: null, newActions: null },
  ]);
  assert.equal(t.also, 'Talal 1 · 1 other · 1 not credited');
});

test('an open PR credited one week does not count again when it merges', () => {
  const W41 = wk('2026-W41', { targets: TARGETS,
    aiActions: ok(W40.aiActions.roster.map((r) => (r.name === 'zoom' ? { ...r, stage: 'merged' } : r))) });
  const t = targetsFor(AI_OPEN, [W39, W40, W41], W41);
  assert.equal(t.rows.find((r) => r.person === 'odai').actual, 0);
});

test('a PR open before creditFrom was never credited, so it counts in the first week of the rule', () => {
  const W39open = wk('2026-W39', { aiActions: ok([row('gmail', 'merged', 'kishanprmr'), row('zoom', 'pr-open', 'OdaiAhmed99')]) });
  const t = targetsFor(AI_OPEN, [W39open, W40], W40);
  assert.equal(t.rows.find((r) => r.person === 'odai').actual, 2);
});

test('before creditFrom an open PR counts for nobody, and rows carry no open count', () => {
  const W38 = wk('2026-W38', { aiActions: ok([row('gmail', 'merged', 'kishanprmr')]) });
  const W39t = { ...W39, targets: TARGETS };
  const t = targetsFor(AI_OPEN, [W38, W39t], W39t);
  assert.deepEqual(t.rows, [
    { person: 'kishan', name: 'Kishan', actual: 0, target: 20, hit: false, actions: null, newActions: null },
    { person: 'odai', name: 'Odai', actual: 0, target: 20, hit: false, actions: null, newActions: null },
  ]);
});

const UI_OPEN = { ...UI, credit: ['live', 'merged', 'review'], creditFrom: '2026-W40' };

test('UI improvements: from creditFrom an open PR in review counts for its author, once', () => {
  const W40ui = { ...W40, uiImprovements: ok([...W40.uiImprovements.roster, row('twilio', 'review', 'Talaljaber')]) };
  const t = targetsFor(UI_OPEN, [W39, W40ui], W40ui);
  assert.deepEqual(t.rows, [{ person: 'talal', name: 'Talal', actual: 2, target: 15, hit: false, open: 1 }]);
  const W41 = wk('2026-W41', { targets: TARGETS, uiImprovements: ok(W40ui.uiImprovements.roster.map((r) =>
    (r.name === 'twilio' ? { ...r, stage: 'live' } : r))) });
  assert.equal(targetsFor(UI_OPEN, [W39, W40ui, W41], W41).rows[0].actual, 0);
});

test('UI improvements: live and merged both count, logins match case-insensitively', () => {
  const t = targetsFor(UI, WEEKS, W40);
  assert.deepEqual(t.rows, [{ person: 'talal', name: 'Talal', actual: 1, target: 15, hit: false }]);
  assert.equal(t.also, '');
});

// Wired but unset: the moment the lead adds a number to targets.json, the
// pieces a person's PRs landed this week count for them, open PRs included.
const CI_OPEN = { key: 'connectionIdentifier', done: ['live', 'merged'], credit: ['live', 'merged', 'review'], creditFrom: '2026-W41' };

test('connection identifier: no target set, no rows drawn', () => {
  const W41 = wk('2026-W41', { targets: { aiActions: { odai: 20 } },
    connectionIdentifier: ok([row('box', 'live', 'OdaiAhmed99')]) });
  assert.equal(targetsFor(CI_OPEN, [W40, W41], W41), null);
});

test('connection identifier: with a target, landed and open pieces credit their PR author', () => {
  const W40ci = { ...W40, connectionIdentifier: ok([row('asana', 'live', 'ibrahim-abuznaid')]) };
  const W41 = wk('2026-W41', { targets: { connectionIdentifier: { odai: 8 } }, connectionIdentifier: ok([
    row('asana', 'live', 'ibrahim-abuznaid'),   // done last week
    row('box', 'live', 'OdaiAhmed99'),
    row('figma', 'merged', 'OdaiAhmed99'),
    row('zoho-crm', 'review', 'OdaiAhmed99'),
  ]) });
  const t = targetsFor(CI_OPEN, [W40ci, W41], W41);
  assert.deepEqual(t.rows, [{ person: 'odai', name: 'Odai', actual: 3, target: 8, hit: false, open: 1 }]);
});

test('piece testing: every newly covered piece is Sanket\'s — a set difference, never negative', () => {
  const t = targetsFor(TESTING, WEEKS, W40);
  assert.deepEqual(t.rows, [{ person: 'sanket', name: 'Sanket', actual: 2, target: 70, hit: false }]);
  const shrunk = wk('2026-W40', { targets: TARGETS, testing: ok([row('zendesk', 'covered')]) });
  assert.equal(targetsFor(TESTING, [W39, shrunk], shrunk).rows[0].actual, 1, 'a reset week still counts what it added');
});

test('tickets: read straight off byPerson, the rest of the team on the also line', () => {
  const t = targetsFor(TICKETS, WEEKS, W40);
  assert.deepEqual(t.rows, [
    { person: 'kishan', name: 'Kishan', actual: 6, target: 5, hit: true },
    { person: 'odai', name: 'Odai', actual: 2, target: 5, hit: false },
  ]);
  assert.equal(t.also, 'Sanket 1');
});

test('hitting the target exactly is a hit', () => {
  const exact = wk('2026-W40', { targets: { tickets: { kishan: 6 } }, tickets: W40.tickets });
  assert.equal(targetsFor(TICKETS, [exact], exact).rows[0].hit, true);
});

test('no prior week to diff against: not measured, never zero', () => {
  const t = targetsFor(AI, [W40], W40);
  assert.deepEqual(t.rows.map((r) => [r.actual, r.hit]), [[null, false], [null, false]]);
  assert.equal(t.also, '');
});

test('a gap in the archive is not measured either', () => {
  const W38 = { ...W39, week: '2026-W38' };
  assert.equal(targetsFor(AI, [W38, W40], W40).rows[0].actual, null);
});

// The rollout collectors return `roster: []` with status ok when pieces.json
// is lost or one row is malformed, so an empty roster there is a broken
// reading, not a week in which nobody finished anything.
test('a rollout whose roster is empty THIS week is not measured, never 0', () => {
  const empty = wk('2026-W40', { targets: TARGETS, aiActions: ok([]), uiImprovements: ok([]) });
  for (const spec of [AI, UI]) {
    const t = targetsFor(spec, [W39, empty], empty);
    assert.ok(t.rows.every((r) => r.actual === null && r.hit === false), spec.key);
    assert.equal(t.also, '');
  }
});

test('a rollout whose PRIOR roster is empty is not measured either', () => {
  const W39empty = wk('2026-W39', { aiActions: ok([]), uiImprovements: ok([]) });
  for (const spec of [AI, UI]) {
    assert.ok(targetsFor(spec, [W39empty, W40], W40).rows.every((r) => r.actual === null), spec.key);
  }
});

test('an empty coverage roster is still a reading: the tester added nothing', () => {
  const none = wk('2026-W40', { targets: TARGETS, testing: ok([]) });
  assert.equal(targetsFor(TESTING, [W39, none], none).rows[0].actual, 0);
});

test('tickets whose per-person counts do not add up are not measured', () => {
  const bad = wk('2026-W40', { targets: TARGETS, tickets: { status: 'ok', total: 99, byPerson: { kishan: 6 } } });
  assert.equal(targetsFor(TICKETS, [bad], bad).rows[0].actual, null);
});

test('a degraded workstream draws no target rows', () => {
  const down = wk('2026-W40', { targets: TARGETS, aiActions: { status: 'no-data', reason: 'x' } });
  assert.equal(targetsFor(AI, [W39, down], down), null);
});

test('a week with no targets, or none for this tile, has none', () => {
  assert.equal(targetsFor(AI, WEEKS, { ...W40, targets: undefined }), null);
  assert.equal(targetsFor(AI, WEEKS, { ...W40, targets: { tickets: { kishan: 5 } } }), null);
});

test('checkedByPerson refuses a map that does not sum to its total', () => {
  assert.deepEqual(checkedByPerson({ kishan: 2, odai: 3 }, 5), { kishan: 2, odai: 3 });
  assert.equal(checkedByPerson({ kishan: 2, odai: 3 }, 6), null);
  assert.equal(checkedByPerson({ kishan: '2' }, 2), null);
  assert.equal(checkedByPerson({}, 0), null);
  assert.equal(checkedByPerson(undefined, 0), null);
});

// ── AI actions landed, per person ───────────────────────────────────────────
// Shown beside the pieces score, never targeted. Only the AI-actions rows carry
// it: null when the week did not measure it, and a measured 0 stays 0 — a quiet
// week reads "+0 actions", not as missing.
const LANDED = { total: 115, byPerson: { kishan: 12, sanket: 0, odai: 103, talal: 0, others: 0 }, prs: [] };

test('AI-actions rows carry the actions their person landed this week', () => {
  const W40a = { ...W40, aiActions: { ...W40.aiActions, actionsLanded: LANDED } };
  const t = targetsFor(AI_OPEN, [W39, W40a], W40a);
  assert.deepEqual(t.rows.map((r) => [r.person, r.actions]), [['kishan', 12], ['odai', 103]]);
});

test('a measured zero stays zero', () => {
  const quiet = { ...LANDED, total: 103, byPerson: { ...LANDED.byPerson, kishan: 0 } };
  const W40a = { ...W40, aiActions: { ...W40.aiActions, actionsLanded: quiet } };
  assert.equal(targetsFor(AI, [W39, W40a], W40a).rows.find((r) => r.person === 'kishan').actions, 0);
});

test('a week that did not measure actions carries null, never 0', () => {
  const t = targetsFor(AI, WEEKS, W40);
  assert.ok(t.rows.every((r) => r.actions === null && r.newActions === null));
});

test('AI-actions rows carry the actions their person created, when the block recorded it', () => {
  const block = { ...LANDED, newActions: { total: 166, byPerson: { kishan: 12, sanket: 0, odai: 154, talal: 0, others: 0 } } };
  const W40a = { ...W40, aiActions: { ...W40.aiActions, actionsLanded: block } };
  const t = targetsFor(AI_OPEN, [W39, W40a], W40a);
  assert.deepEqual(t.rows.map((r) => [r.person, r.actions, r.newActions]), [['kishan', 12, 12], ['odai', 103, 154]]);
  const without = targetsFor(AI_OPEN, [W39, { ...W40, aiActions: { ...W40.aiActions, actionsLanded: LANDED } }], { ...W40, aiActions: { ...W40.aiActions, actionsLanded: LANDED } });
  assert.ok(without.rows.every((r) => r.newActions === null), 'a block archived without it reads null');
});

test('actions are carried even when the pieces count could not be measured', () => {
  const W40a = { ...W40, aiActions: { ...W40.aiActions, actionsLanded: LANDED } };
  const t = targetsFor(AI, [W40a], W40a);
  assert.deepEqual(t.rows.map((r) => [r.actual, r.actions]), [[null, 12], [null, 103]]);
});

test('no other tile\'s rows carry an actions key', () => {
  for (const spec of [UI, TESTING, TICKETS]) {
    const t = targetsFor(spec, WEEKS, W40);
    assert.ok(t.rows.every((r) => !('actions' in r)), spec.key);
  }
});

// 2026-W51: a community PR was already open on matomo, so Talal's own PR counted for nobody.
test('an open PR counts for its author even when someone else already had one open', async () => {
  const { landedRows } = await import('../weekly/lib/landed.mjs');
  const row = (folder, stage, author) => ({ folder, name: folder, stage, author, actions: 1 });
  const week = (id, roster) => ({ week: id, uiImprovements: { status: 'ok', roster } });
  const inPlay = (r) => ['live', 'review'].includes(r.stage);
  const weeks = [
    week('2026-W50', [row('matomo', 'review', 'joe'), row('odoo', 'review', 'Talaljaber'), row('klaviyo', 'review', 'Talaljaber')]),
    week('2026-W51', [row('matomo', 'review', 'Talaljaber'), row('odoo', 'review', 'Talaljaber'), row('klaviyo', 'live', 'OdaiAhmed99')]),
  ];
  assert.deepEqual(landedRows(weeks, weeks[1], 'uiImprovements', inPlay).map((r) => r.folder), ['matomo']);
});
