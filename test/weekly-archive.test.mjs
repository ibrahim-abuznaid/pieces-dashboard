// test/weekly-archive.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateSnapshot, appendWeek, readArchive, degradedWorkstreams, healWeek } from '../weekly/lib/archive.mjs';

const ok = (over = {}) => ({
  week: '2026-W31', start: '2026-07-25', end: '2026-07-31', builtAt: '2026-08-01',
  outputSchema: { status: 'ok', live: 9, mergedNotLive: 6, review: 8, todo: 733, totalPieces: 756 },
  aiActions: { status: 'ok', merged: 2, prOpen: 24, assigned: 0, held: 2, totalPieces: 28, blockersOpen: 30 },
  uiImprovements: { status: 'ok', merged: 5, live: 5, review: 2, assigned: 0, totalPieces: 765 },
  connectionIdentifier: { status: 'ok', merged: 58, live: 58, review: 0, assigned: 0, totalPieces: 111 },
  testing: { status: 'ok', prsMerged: 1, commits: 4, shipped: [] },
  tickets: { status: 'ok', total: 11, byPerson: { kishan: 5, sanket: 6 },
             prsMerged: { kishan: 3, sanket: 4 }, reviews: { kishan: 12, sanket: 9 }, shipped: [] },
  qaSweeps: { status: 'ok', total: 0, fixed: 0, fixedThisWeek: 0, byPerson: {}, others: { fixed: 0, fixedThisWeek: 0 }, unassigned: { fixed: 0, fixedThisWeek: 0 }, projects: [], fixedIds: [] },
  decisions: [],
  ...over,
});

test('a well-formed snapshot validates', () => validateSnapshot(ok()));

test('a no-data workstream validates when it carries a reason', () =>
  validateSnapshot(ok({ tickets: { status: 'no-data', reason: 'Linear refresh pending' } })));

test('no-data without a reason is rejected', () =>
  assert.throws(() => validateSnapshot(ok({ tickets: { status: 'no-data' } })), /tickets.*reason/));

test('a bad week id is rejected', () =>
  assert.throws(() => validateSnapshot(ok({ week: '2026-31' })), /week/));

test('a missing workstream is rejected', () => {
  const snap = ok();
  delete snap.testing;
  assert.throws(() => validateSnapshot(snap), /testing/);
});

test('an ok workstream missing a numeric field is rejected', () =>
  assert.throws(() => validateSnapshot(ok({ testing: { status: 'ok', commits: 4, shipped: [] } })), /prsMerged/));

test('a zero value is valid — only absence is an error', () =>
  validateSnapshot(ok({ testing: { status: 'ok', prsMerged: 0, commits: 0, shipped: [] } })));

test('decisions must be an array of strings', () =>
  assert.throws(() => validateSnapshot(ok({ decisions: 'nope' })), /decisions/));

test('appendWeek adds to an empty archive', () => {
  const out = appendWeek({ weeks: [] }, ok());
  assert.equal(out.weeks.length, 1);
  assert.equal(out.weeks[0].week, '2026-W31');
});

test('appendWeek does not mutate the input archive', () => {
  const before = { weeks: [] };
  appendWeek(before, ok());
  assert.equal(before.weeks.length, 0);
});

test('appendWeek keeps weeks sorted ascending', () => {
  const a = appendWeek({ weeks: [] }, ok({ week: '2026-W31' }));
  const b = appendWeek(a, ok({ week: '2026-W29' }));
  const c = appendWeek(b, ok({ week: '2026-W30' }));
  assert.deepEqual(c.weeks.map((w) => w.week), ['2026-W29', '2026-W30', '2026-W31']);
});

test('a corrupt archive with a non-array weeks field reads as empty', () => {
  const p = join(tmpdir(), `weekly-corrupt-${process.pid}.json`);
  writeFileSync(p, JSON.stringify({ weeks: null }));
  try {
    assert.deepEqual(readArchive(p).weeks, []);
  } finally {
    rmSync(p, { force: true });
  }
});

test('re-appending an existing week throws', () => {
  const a = appendWeek({ weeks: [] }, ok());
  assert.throws(() => appendWeek(a, ok()), /2026-W31 already exists/);
});

test('force replaces an existing week in place', () => {
  const a = appendWeek({ weeks: [] }, ok());
  const b = appendWeek(a, ok({ builtAt: '2026-08-08' }), { force: true });
  assert.equal(b.weeks.length, 1);
  assert.equal(b.weeks[0].builtAt, '2026-08-08');
});

test('appendWeek validates before appending', () =>
  assert.throws(() => appendWeek({ weeks: [] }, ok({ week: 'bad' })), /week/));

test('readArchive on a missing file yields an empty archive', () =>
  assert.deepEqual(readArchive('/tmp/definitely-not-here-9f3a.json'), { weeks: [] }));

// --- roster (optional per-piece detail) --------------------------------------

const withRoster = (roster) => ok({
  outputSchema: { status: 'ok', live: 9, mergedNotLive: 6, review: 8, todo: 733, totalPieces: 756, roster },
});

test('a snapshot with no roster field validates — the field is optional', () => {
  const snap = ok();
  assert.equal(snap.outputSchema.roster, undefined);
  validateSnapshot(snap);
});

test('every already-committed snapshot still validates unchanged', () => {
  const archive = JSON.parse(readFileSync(new URL('../weekly/data/weeks.json', import.meta.url), 'utf8'));
  assert.ok(archive.weeks.length > 0, 'the committed archive should not be empty');
  for (const w of archive.weeks) validateSnapshot(w);
});

// activepieces/pieces-tester went private on 2026-10-19 and this repo is
// public, so the archive keeps counts of it and no PR detail. The weeks written
// before then had their `testing.shipped` scrubbed that day; git history still
// holds them.
test('the committed archive carries no detail of the private tester repo', () => {
  const raw = readFileSync(new URL('../weekly/data/weeks.json', import.meta.url), 'utf8');
  for (const w of JSON.parse(raw).weeks) assert.equal(w.testing?.shipped, undefined, `${w.week} keeps testing.shipped`);
  assert.doesNotMatch(raw, /github\.com\/(activepieces\/pieces-tester|ibrahim-abuznaid\/piece-tester-web)\//);
});

test('a well-formed roster validates', () =>
  validateSnapshot(withRoster([{ name: 'Slack', actions: 12, triggers: 3, stage: 'live', tier: 'P1' }])));

test('an empty roster validates', () => validateSnapshot(withRoster([])));

test('a roster entry with zero actions validates — only absence is an error', () =>
  validateSnapshot(withRoster([{ name: 'Slack', actions: 0 }])));

test('a non-array roster is rejected', () =>
  assert.throws(() => validateSnapshot(withRoster({ Slack: 12 })), /outputSchema\.roster must be an array/));

test('a roster entry that is not an object is rejected', () =>
  assert.throws(() => validateSnapshot(withRoster(['Slack'])), /outputSchema\.roster\[0\]/));

test('a roster entry without a name is rejected', () =>
  assert.throws(() => validateSnapshot(withRoster([{ actions: 12 }])), /outputSchema\.roster\[0\]\.name/));

test('a roster entry with an empty name is rejected', () =>
  assert.throws(() => validateSnapshot(withRoster([{ name: '', actions: 12 }])), /outputSchema\.roster\[0\]\.name/));

test('a roster entry with a non-numeric actions count is rejected', () =>
  assert.throws(() => validateSnapshot(withRoster([{ name: 'Slack', actions: '12' }])),
    /outputSchema\.roster\[0\]\.actions/));

test('the offending roster index is named, not just the first one', () =>
  assert.throws(() => validateSnapshot(withRoster([{ name: 'Slack', actions: 12 }, { name: 'Notion' }])),
    /outputSchema\.roster\[1\]\.actions/));

test('an aiActions roster is validated too', () =>
  assert.throws(() => validateSnapshot(ok({
    aiActions: { status: 'ok', merged: 2, prOpen: 24, assigned: 0, held: 2, totalPieces: 28, blockersOpen: 30,
                 roster: [{ name: 'gmail' }] },
  })), /aiActions\.roster\[0\]\.actions/));

// --- catalogPieces (optional catalog denominator) ----------------------------
// Optional exactly like `roster`: snapshots written before the field existed —
// including the one already committed — must keep validating. But a present
// value drives a denominator on the page, so a non-number has to be caught here
// rather than rendered as "of undefined pieces".

const withCatalog = (catalogPieces) => ok({
  aiActions: { status: 'ok', merged: 2, prOpen: 24, assigned: 0, held: 2,
               totalPieces: 28, blockersOpen: 30, catalogPieces },
});

test('a snapshot with no catalogPieces validates — the field is optional', () => {
  const snap = ok();
  assert.equal(snap.aiActions.catalogPieces, undefined);
  validateSnapshot(snap);
});

test('a numeric catalogPieces validates', () => validateSnapshot(withCatalog(756)));

test('a zero catalogPieces validates — only a wrong type is an error', () =>
  validateSnapshot(withCatalog(0)));

test('a non-numeric catalogPieces is rejected', () =>
  assert.throws(() => validateSnapshot(withCatalog('756')), /aiActions\.catalogPieces must be a number/));

test('a null catalogPieces is rejected', () =>
  assert.throws(() => validateSnapshot(withCatalog(null)), /aiActions\.catalogPieces must be a number/));

// --- uiImprovements.live (optional cloud measurement) -------------------------
// The one field the schema treats differently from its workstream's siblings,
// and the reason is the backfill: `merged`, `review` and `assigned` all follow
// from PR timestamps, which GitHub keeps forever, so the six weeks archived
// before this workstream existed could be reconstructed exactly. Cloud state
// cannot — it is only ever knowable now — so a reconstructed week records no
// `live` at all, and that shape has to validate. A present value is subtracted
// from `merged` to produce an ask, so a non-number still has to fail here.

const withUiLive = (live) => ok({
  uiImprovements: { status: 'ok', merged: 5, review: 2, assigned: 0, totalPieces: 765, live },
});

test('a reconstructed week with no cloud measurement validates', () => {
  const snap = ok({ uiImprovements: { status: 'ok', merged: 3, review: 3, assigned: 0, totalPieces: 765 } });
  assert.equal(snap.uiImprovements.live, undefined);
  validateSnapshot(snap);
});

test('a numeric live validates', () => validateSnapshot(withUiLive(5)));

test('a zero live validates — nothing has reached cloud yet is a real reading', () =>
  validateSnapshot(withUiLive(0)));

test('a non-numeric live is rejected', () =>
  assert.throws(() => validateSnapshot(withUiLive('5')), /uiImprovements\.live must be a number/));

test('a null live is rejected — absence says "not measured", null says nothing', () =>
  assert.throws(() => validateSnapshot(withUiLive(null)), /uiImprovements\.live must be a number/));

// The counts that a backfill CAN reconstruct stay mandatory: absence there is a
// collector that failed, and a missing number must not read as zero pieces.
test('the reconstructable uiImprovements counts stay required', () => {
  for (const f of ['merged', 'review', 'assigned', 'totalPieces']) {
    const ws = { status: 'ok', merged: 5, review: 2, assigned: 0, totalPieces: 765 };
    delete ws[f];
    assert.throws(() => validateSnapshot(ok({ uiImprovements: ws })),
      new RegExp(`uiImprovements\\.${f} must be a number`));
  }
});

// --- connectionIdentifier ------------------------------------------------------
// The same contract as uiImprovements, for the same reason: every week archived
// before it existed was rebuilt from PR timestamps
// (scripts/backfill-connection-identifier.mjs), which can say what had merged
// and never what cloud served — so `live` is optional and the rest required.
test('a week with no connectionIdentifier block is rejected', () => {
  const snap = ok();
  delete snap.connectionIdentifier;
  assert.throws(() => validateSnapshot(snap), /missing workstream: connectionIdentifier/);
});

test('a reconstructed connectionIdentifier week with no live validates', () =>
  validateSnapshot(ok({ connectionIdentifier: { status: 'ok', merged: 34, review: 0, assigned: 0, totalPieces: 111 } })));

test('a null connectionIdentifier.live is rejected', () =>
  assert.throws(() => validateSnapshot(ok({ connectionIdentifier: { status: 'ok', merged: 34, live: null, review: 0, assigned: 0, totalPieces: 111 } })),
    /connectionIdentifier\.live must be a number/));

test('the reconstructable connectionIdentifier counts stay required', () => {
  for (const f of ['merged', 'review', 'assigned', 'totalPieces']) {
    const ws = { status: 'ok', merged: 34, review: 0, assigned: 0, totalPieces: 111 };
    delete ws[f];
    assert.throws(() => validateSnapshot(ok({ connectionIdentifier: ws })),
      new RegExp(`connectionIdentifier\\.${f} must be a number`));
  }
});

test('a no-data connectionIdentifier validates when it carries a reason', () =>
  validateSnapshot(ok({ connectionIdentifier: { status: 'no-data', reason: 'build output missing' } })));

// --- logo (optional per-row logo URL) ----------------------------------------
// OPTIONAL for the same reason as `roster` and `catalogPieces`: the snapshot
// already committed has rows without it and must keep validating. `null` is the
// recorded answer for "the catalog had no URL for this piece" — the collectors
// never guess one — so it is a valid value, not a missing field.
//
// A present value goes straight into an `<img src>`, so a number, an object or
// an empty string has to fail here rather than render as a broken image.

const withLogo = (logo) => withRoster([{ name: 'Slack', actions: 12, logo }]);

test('a roster entry with no logo validates — the field is optional', () =>
  validateSnapshot(withRoster([{ name: 'Slack', actions: 12 }])));

test('a string logo validates', () =>
  validateSnapshot(withLogo('https://cdn.activepieces.com/pieces/slack.png')));

test('a null logo validates — it is the recorded answer for "not in the catalog"', () =>
  validateSnapshot(withLogo(null)));

test('a non-string logo is rejected', () =>
  assert.throws(() => validateSnapshot(withLogo(42)), /outputSchema\.roster\[0\]\.logo/));

test('an empty-string logo is rejected — null means unresolved, "" means broken image', () =>
  assert.throws(() => validateSnapshot(withLogo('')), /outputSchema\.roster\[0\]\.logo/));

test('the offending logo index is named, not just the first one', () =>
  assert.throws(() => validateSnapshot(withRoster([
    { name: 'Slack', actions: 12, logo: null },
    { name: 'Notion', actions: 3, logo: { url: 'x' } },
  ])), /outputSchema\.roster\[1\]\.logo/));

test('an aiActions roster logo is validated too', () =>
  assert.throws(() => validateSnapshot(ok({
    aiActions: { status: 'ok', merged: 2, prOpen: 24, assigned: 0, held: 2, totalPieces: 28, blockersOpen: 30,
                 roster: [{ name: 'gmail', actions: 19, logo: 12 }] },
  })), /aiActions\.roster\[0\]\.logo/));

// --- folder (optional per-row stable key) ------------------------------------
// The key the week-over-week diff is computed on, so a hand-edited or junk value
// would silently corrupt the honesty claim the whole page rests on: which pieces
// crossed the line THIS week. OPTIONAL like `logo` — the weeks already committed
// were written before the field existed and must keep validating — but a present
// value has to be a usable key.

const withFolder = (folder) => withRoster([{ name: 'Slack', actions: 12, folder }]);

test('a roster entry with no folder validates — the field is optional', () =>
  validateSnapshot(withRoster([{ name: 'Slack', actions: 12 }])));

test('a string folder validates', () => validateSnapshot(withFolder('slack')));

test('a non-string folder is rejected — the diff would key on junk', () =>
  assert.throws(() => validateSnapshot(withFolder(42)), /outputSchema\.roster\[0\]\.folder/));

test('an empty-string folder is rejected', () =>
  assert.throws(() => validateSnapshot(withFolder('')), /outputSchema\.roster\[0\]\.folder/));

test('a null folder is rejected — absence is how "not recorded" is expressed', () =>
  assert.throws(() => validateSnapshot(withFolder(null)), /outputSchema\.roster\[0\]\.folder/));

// --- displayName (optional per-row label for the page) -----------------------
// The AI-actions roster identifies a piece by SLUG in `name`, and that is the key
// the week-over-week diff matches on, so the catalog's editorial name rides
// ALONGSIDE it rather than replacing it. OPTIONAL like `logo` — the weeks already
// committed were written before the field existed — and nullable for the same
// reason a logo is: it is a display cue, so one unresolved label costs that chip
// its label (it falls back to the slug) and never the week's snapshot.
//
// A present value is exactly what the reader sees, so a number, an object or an
// empty string has to fail here rather than render as a nameless chip.

const withDisplayName = (displayName) => withRoster([{ name: 'google-docs', actions: 12, displayName }]);

test('a roster entry with no displayName validates — the field is optional', () =>
  validateSnapshot(withRoster([{ name: 'google-docs', actions: 12 }])));

test('a string displayName validates', () => validateSnapshot(withDisplayName('Google Docs')));

test('a null displayName validates — the chip falls back to the slug', () =>
  validateSnapshot(withDisplayName(null)));

test('a non-string displayName is rejected', () =>
  assert.throws(() => validateSnapshot(withDisplayName(42)), /outputSchema\.roster\[0\]\.displayName/));

test('an empty-string displayName is rejected — a chip with no name at all', () =>
  assert.throws(() => validateSnapshot(withDisplayName('')), /outputSchema\.roster\[0\]\.displayName/));

test('the offending displayName index is named, not just the first one', () =>
  assert.throws(() => validateSnapshot(withRoster([
    { name: 'apify', actions: 12, displayName: 'Apify' },
    { name: 'serp-api', actions: 3, displayName: { text: 'SerpApi' } },
  ])), /outputSchema\.roster\[1\]\.displayName/));

test('an aiActions roster displayName is validated too', () =>
  assert.throws(() => validateSnapshot(ok({
    aiActions: { status: 'ok', merged: 2, prOpen: 24, assigned: 0, held: 2, totalPieces: 28, blockersOpen: 30,
                 roster: [{ name: 'gmail', actions: 19, displayName: 12 }] },
  })), /aiActions\.roster\[0\]\.displayName/));

test('aiActions.approved must be a number when present', () => {
  const base = { status: 'ok', merged: 2, prOpen: 24, assigned: 0, held: 2, totalPieces: 28, blockersOpen: 30 };
  assert.doesNotThrow(() => validateSnapshot(ok({ aiActions: base })));
  assert.doesNotThrow(() => validateSnapshot(ok({ aiActions: { ...base, approved: 6 } })));
  assert.throws(() => validateSnapshot(ok({ aiActions: { ...base, approved: '6' } })), /aiActions\.approved/);
});

test('a roster row may carry an author login', () => {
  const s = ok();
  s.aiActions = { ...s.aiActions, roster: [{ name: 'gmail', actions: 3, stage: 'merged', author: 'kishanprmr' }] };
  assert.doesNotThrow(() => validateSnapshot(s));
});

test('a roster author must be a non-empty string when present', () => {
  for (const bad of ['', null, 42]) {
    const s = ok();
    s.aiActions = { ...s.aiActions, roster: [{ name: 'gmail', actions: 3, stage: 'merged', author: bad }] };
    assert.throws(() => validateSnapshot(s), /aiActions\.roster\[0\]\.author/);
  }
});

// ── AI actions landed ───────────────────────────────────────────────────────
// Optional: every week before the field existed has none. When present, every
// number in it reaches the page, and the per-person split has to add up to the
// total it sits under — the same rule checkedByPerson holds the tickets to.
const LANDED = () => ({
  total: 113,
  byPerson: { kishan: 12, sanket: 0, odai: 103, talal: 0, others: -2 },
  prs: [
    { pr: 17034, n: 103, pieces: { bexio: 103 }, author: 'OdaiAhmed99' },
    { pr: 17040, n: 12, pieces: { asana: 9, notion: 3 }, author: 'kishanprmr' },
    { pr: 17042, n: -2, pieces: { zoom: -2 } },
  ],
});
const withLanded = (actionsLanded) => {
  const s = ok();
  s.aiActions = { ...s.aiActions, actionsLanded };
  return s;
};

test('a week with no actionsLanded validates — the field is optional', () => validateSnapshot(ok()));

test('a well-formed actionsLanded block validates, negatives and a missing author included', () =>
  validateSnapshot(withLanded(LANDED())));

test('a quiet week validates: zero everywhere, no PRs', () =>
  validateSnapshot(withLanded({ total: 0, byPerson: { kishan: 0, odai: 0, others: 0 }, prs: [] })));

test('actionsLanded must be an object', () => {
  for (const bad of [null, [], 113]) {
    assert.throws(() => validateSnapshot(withLanded(bad)), /aiActions\.actionsLanded must be an object/);
  }
});

test('actionsLanded.total must be a number', () =>
  assert.throws(() => validateSnapshot(withLanded({ ...LANDED(), total: '113' })), /aiActions\.actionsLanded\.total/));

test('a per-person split that does not add up to the total is rejected', () =>
  assert.throws(() => validateSnapshot(withLanded({ ...LANDED(), byPerson: { kishan: 12, odai: 103 } })),
    /aiActions\.actionsLanded\.byPerson/));

test('a per-person count that is not a finite number is rejected', () => {
  for (const bad of ['12', null, Infinity]) {
    assert.throws(() => validateSnapshot(withLanded({ ...LANDED(), byPerson: { ...LANDED().byPerson, kishan: bad } })),
      /aiActions\.actionsLanded\.byPerson/);
  }
});

test('a PR number that is not an integer is rejected, and the row is named', () => {
  for (const bad of [17034.5, '17034', null]) {
    const block = LANDED();
    block.prs[1] = { ...block.prs[1], pr: bad };
    assert.throws(() => validateSnapshot(withLanded(block)), /aiActions\.actionsLanded\.prs\[1\]\.pr/);
  }
});

test('a PR row needs a numeric n and a pieces object of numbers', () => {
  const nBad = LANDED();
  nBad.prs[0] = { ...nBad.prs[0], n: '103' };
  assert.throws(() => validateSnapshot(withLanded(nBad)), /aiActions\.actionsLanded\.prs\[0\]\.n/);
  const piecesBad = LANDED();
  piecesBad.prs[0] = { ...piecesBad.prs[0], pieces: { bexio: '103' } };
  assert.throws(() => validateSnapshot(withLanded(piecesBad)), /aiActions\.actionsLanded\.prs\[0\]\.pieces/);
  const noPieces = LANDED();
  noPieces.prs[0] = { pr: 17034, n: 103, author: 'OdaiAhmed99' };
  assert.throws(() => validateSnapshot(withLanded(noPieces)), /aiActions\.actionsLanded\.prs\[0\]\.pieces/);
});

test('a PR author must be a non-empty string when present', () => {
  for (const bad of ['', null, 42]) {
    const block = LANDED();
    block.prs[0] = { ...block.prs[0], author: bad };
    assert.throws(() => validateSnapshot(withLanded(block)), /aiActions\.actionsLanded\.prs\[0\]\.author/);
  }
});

// Every number on the page is auditable from the archive: the PRs listed are the
// whole story behind the total, and each PR's count is its pieces'.
test('PRs that do not add up to the total, or pieces that do not add up to their PR, are rejected', () => {
  const short = LANDED();
  short.prs.pop();
  assert.throws(() => validateSnapshot(withLanded(short)), /aiActions\.actionsLanded\.prs/);
  const split = LANDED();
  split.prs[1] = { ...split.prs[1], pieces: { asana: 9 } };
  assert.throws(() => validateSnapshot(withLanded(split)), /aiActions\.actionsLanded\.prs\[1\]/);
});

// ── healing a degraded week ─────────────────────────────────────────────────
// A week archived with a no-data tile is not finished: its collector failed,
// and the job retries until the week is whole. Replacing an archived week is
// otherwise forbidden, so these pin the one case where it is allowed — the new
// snapshot is strictly better and gives up nothing the old one had.

const noData = (reason = 'internal refresh failed') => ({ status: 'no-data', reason });
const shipped = { status: 'ok', prsMerged: { kishan: 3 }, shipped: [] };

test('degradedWorkstreams names the no-data tiles, shipping included', () => {
  assert.deepEqual(degradedWorkstreams(ok({ shipping: shipped })), []);
  assert.deepEqual(degradedWorkstreams(ok({ tickets: noData(), shipping: noData() })), ['tickets', 'shipping']);
});

test('heal appends a week the archive does not have yet', () => {
  const { archive, replaced } = healWeek({ weeks: [] }, ok({ tickets: noData() }));
  assert.equal(replaced, true);
  assert.equal(archive.weeks.length, 1);
});

test('heal replaces a degraded week with a complete one', () => {
  const before = { weeks: [ok({ tickets: noData(), shipping: noData() })] };
  const { archive, replaced } = healWeek(before, ok({ builtAt: '2026-08-02', shipping: shipped }));
  assert.equal(replaced, true);
  assert.deepEqual(degradedWorkstreams(archive.weeks[0]), []);
  assert.equal(archive.weeks[0].builtAt, '2026-08-02');
});

test('heal keeps the archived week when the retry failed the same way', () => {
  const before = { weeks: [ok({ tickets: noData(), shipping: noData() })] };
  const { archive, replaced } = healWeek(before, ok({ builtAt: '2026-08-02', tickets: noData(), shipping: noData() }));
  assert.equal(replaced, false);
  assert.equal(archive, before);
});

test('heal never trades a tile that worked for one that did not', () => {
  const before = { weeks: [ok({ tickets: noData(), shipping: noData() })] };
  const { replaced } = healWeek(before, ok({ testing: noData(), shipping: shipped }));
  assert.equal(replaced, false);
});

test('heal never touches a complete week', () => {
  const before = { weeks: [ok({ shipping: shipped })] };
  const { replaced } = healWeek(before, ok({ builtAt: '2026-08-02', shipping: shipped }));
  assert.equal(replaced, false);
});

// ── the actions created, beside the agent-only ones ─────────────────────────
// Optional inside the block (the first blocks were archived without it), held
// to the same three sums when present.
const CREATED = () => {
  const block = LANDED();
  block.newActions = { total: 166, byPerson: { kishan: 12, sanket: 0, odai: 154, talal: 0, others: 0 } };
  block.prs[0] = { ...block.prs[0], nNew: 154, newActions: { bexio: 103, twitch: 51 } };
  block.prs[1] = { ...block.prs[1], nNew: 12, newActions: { asana: 9, notion: 3 } };
  block.prs[2] = { ...block.prs[2], nNew: 0, newActions: {} };
  return block;
};

test('a block with the actions created validates', () => validateSnapshot(withLanded(CREATED())));

test('newActions people, PRs and pieces must each add up', () => {
  const people = CREATED();
  people.newActions.byPerson.odai = 100;
  assert.throws(() => validateSnapshot(withLanded(people)), /aiActions\.actionsLanded\.newActions\.byPerson/);
  const prs = CREATED();
  prs.prs[1] = { ...prs.prs[1], nNew: 11, newActions: { asana: 8, notion: 3 } };
  assert.throws(() => validateSnapshot(withLanded(prs)), /aiActions\.actionsLanded\.newActions/);
  const pieces = CREATED();
  pieces.prs[1] = { ...pieces.prs[1], newActions: { asana: 9 } };
  assert.throws(() => validateSnapshot(withLanded(pieces)), /aiActions\.actionsLanded\.prs\[1\]/);
});

test('with newActions recorded, every PR row needs its own nNew and newActions', () => {
  const block = CREATED();
  const { nNew, newActions, ...row } = block.prs[2];
  block.prs[2] = row;
  assert.throws(() => validateSnapshot(withLanded(block)), /aiActions\.actionsLanded\.prs\[2\]\.nNew/);
});

// ── the QA sweeps block ─────────────────────────────────────────────────────
// Every number it carries reaches the page, so the block is held to its own
// sums (see validateQaSweeps). A dates-only block carries no board state.
const qaRow = (over = {}) => ({ assigned: 0, fixed: 0, fixedThisWeek: 0, inReview: 0, inProgress: 0, ...over });
const QA_LIVE = () => ({
  status: 'ok', total: 7, fixed: 4, fixedThisWeek: 3, inReview: 1, inProgress: 1, open: 1, canceled: 1,
  byPerson: { kishan: qaRow({ assigned: 1, inReview: 1 }), sanket: qaRow({ assigned: 2, fixed: 2, fixedThisWeek: 1 }),
    odai: qaRow({ assigned: 2, inProgress: 1 }), talal: qaRow() },
  others: qaRow(), unassigned: qaRow({ assigned: 2, fixed: 2, fixedThisWeek: 2 }),
  projects: [{ id: 'P-PIE-366', name: 'qa sweep 3', url: 'https://linear.app/x', total: 6, fixed: 3, fixedThisWeek: 2, inReview: 1, inProgress: 1, open: 1 },
    { id: 'P-ENG-336', name: 'QA Sweep 2', total: 1, fixed: 1, fixedThisWeek: 1, inReview: 0, inProgress: 0, open: 0 }],
  fixedIds: ['ENG-859', 'PIE-892', 'PIE-896'],
});
const qaBad = (name, mutate, re) => test(name, () => {
  const block = QA_LIVE(); mutate(block);
  assert.throws(() => validateSnapshot(ok({ qaSweeps: block })), re);
});

test('a live QA block validates', () => validateSnapshot(ok({ qaSweeps: QA_LIVE() })));
qaBad('QA: the people must add up to fixed', (b) => { b.byPerson.sanket.fixed = 1; }, /add up to 3 fixed, not 4/);
qaBad('QA: the people must add up to fixed this week', (b) => { b.unassigned.fixedThisWeek = 1; }, /2 fixed this week, not 3/);
qaBad('QA: the assignments must add up to the total', (b) => { b.byPerson.talal.assigned = 1; }, /assignments add up to 8/);
qaBad('QA: the people must add up to in review', (b) => { b.byPerson.odai.inReview = 1; }, /2 in review, not 1/);
qaBad('QA: the people must add up to in progress', (b) => { b.byPerson.odai.inProgress = 0; }, /0 in progress, not 1/);
qaBad('QA: the board states must add up to the total', (b) => { b.open = 2; }, /not the total 7/);
qaBad('QA: the projects must add up to the totals', (b) => { b.projects[1].fixed = 0; }, /projects add up to 3 fixed/);
qaBad('QA: fixedIds must be exactly the week\'s fixes', (b) => { b.fixedIds.pop(); }, /lists 2 ids, not the 3/);
qaBad('QA: an id listed twice is rejected', (b) => { b.fixedIds[2] = 'PIE-892'; }, /lists an id twice/);
qaBad('QA: fixed this week cannot exceed fixed', (b) => { b.fixedThisWeek = 5; b.unassigned.fixedThisWeek = 4; b.projects[0].fixedThisWeek = 4; b.fixedIds = ['A-1', 'A-2', 'A-3', 'A-4', 'A-5']; }, /fixedThisWeek 5 ≤ fixed 4/);
qaBad('QA: a negative count is rejected', (b) => { b.byPerson.kishan.fixed = -1; b.byPerson.sanket.fixed = 3; }, /must not be negative/);
qaBad('QA: a dates-only block may carry no board state', (b) => {
  for (const f of ['inReview', 'inProgress', 'open', 'canceled']) delete b[f];
}, /assigned must be absent on a dates-only block/);
qaBad('QA: a board block must carry every board count', (b) => { delete b.inProgress; }, /inProgress must be an integer when the board was read/);

test('a week that only missed its reviews is valid, degraded, and heals', () => {
  const missed = ok({ shipping: { ...shipped, reviews: null, reviewsByPerson: null } });
  missed.tickets = { ...missed.tickets, reviews: null };
  validateSnapshot(missed);
  assert.deepEqual(degradedWorkstreams(missed), ['reviews']);
  assert.equal(healWeek({ weeks: [missed] }, ok({ shipping: shipped })).replaced, true);
  const worse = ok({ tickets: noData(), shipping: noData() });
  assert.equal(healWeek({ weeks: [worse] }, missed).replaced, true);
});
