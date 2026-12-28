// weekly/lib/archive.mjs
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { validateTargets } from './targets.mjs';

const WEEK_RE = /^\d{4}-W\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Numeric fields every `status: 'ok'` workstream must carry. Absence is an
// error; zero is not — a silent 0 is exactly what the no-data path exists to
// prevent, so a genuine 0 has to be distinguishable from a missing field.
const REQUIRED = {
  outputSchema: ['live', 'mergedNotLive', 'review', 'todo', 'totalPieces'],
  aiActions: ['merged', 'prOpen', 'assigned', 'held', 'totalPieces', 'blockersOpen'],
  // `live` is NOT required here, and that is the one asymmetry with
  // outputSchema above. Every field listed is derivable from PR dates alone,
  // which is what let the six already-archived weeks be reconstructed
  // (scripts/backfill-ui-improvements.mjs); cloud state is only ever knowable
  // NOW, so a past week that records `merged` and omits `live` is the honest
  // shape and has to validate. See OPTIONAL_NUMBERS.
  uiImprovements: ['merged', 'review', 'assigned', 'totalPieces'],
  // Same shape and the same asymmetry as uiImprovements, for the same reason:
  // the weeks archived before it existed were rebuilt from PR timestamps
  // (scripts/backfill-connection-identifier.mjs), which know what had merged
  // and never what cloud served.
  connectionIdentifier: ['merged', 'review', 'assigned', 'totalPieces'],
  testing: ['prsMerged', 'commits'],
  tickets: ['total'],
  // The QA sweeps (weekly/collect/qa-sweeps.mjs). The board-state counts
  // (`inReview`, `inProgress`, `open`, `canceled`) are NOT required, for the
  // reason `live` is not on the rollouts: the weeks before the tile existed
  // were restated from ticket dates (scripts/backfill-qa-sweeps.mjs), and a
  // past day's board is not knowable. See validateQaSweeps.
  qaSweeps: ['total', 'fixed', 'fixedThisWeek'],
};

// Counts a workstream MAY carry. Required where listed above, rejected when
// present and not a number — the page divides by one of these and subtracts
// another, so a string or a null has to fail here rather than render as
// "of undefined pieces" or a NaN delta.
const OPTIONAL_NUMBERS = {
  uiImprovements: ['live'],
  connectionIdentifier: ['live'],
  // Open PRs the lead has approved (lib/ai-roster.mjs). Optional because every
  // week before 2026-09-26 predates the stage, and a week without it had none.
  aiActions: ['approved'],
};

// The four optional string fields a roster row may carry. All four are optional
// for the same reason as `roster` itself — rows written before each field existed
// must keep validating — and each is rejected rather than coerced when present,
// because each one reaches the page: as an `<img src>`, as the chip's name, as
// the key that decides which pieces get claimed for this week, or as the person
// credited with it.
//
// `nullable` is the difference between them, and it tracks what a null MEANS:
//
// · `logo` and `displayName` are DECORATION resolved per row from the catalog, and
//   `null` is a recorded answer — "the catalog had none for this piece" — in
//   preference to guessing. Both degrade visibly and harmlessly (no image; the
//   slug), so tolerating it costs a chip its polish and never the week's snapshot.
// · `folder` is the piece's directory: the catalog's own key and the identity the
//   "done this week" diff is computed on. Absence already says "not recorded" and
//   the diff falls back to the name for that row, so a null spells nothing new —
//   while junk in it would quietly change which pieces the page claims.
function optionalString(at, field, value, { nullable }) {
  if (value === undefined || (nullable && value === null)) return;
  if (typeof value !== 'string' || !value) {
    throw new Error(`${at}.${field} must be a non-empty string${nullable ? ' or null' : ''} when present, got ${
      value === null ? 'null' : typeof value === 'string' ? 'an empty string' : typeof value}`);
  }
}

// `roster` is the optional per-piece detail a workstream may carry. It is
// OPTIONAL on purpose: snapshots taken before the field existed must keep
// validating, so absence is fine — but a present roster has to be usable by the
// renderer, which means every row needs a label and a count.
function validateRoster(key, ws) {
  if (ws.roster === undefined) return;
  if (!Array.isArray(ws.roster)) throw new Error(`${key}.roster must be an array, got ${typeof ws.roster}`);
  ws.roster.forEach((row, i) => {
    const at = `${key}.roster[${i}]`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${at} must be an object`);
    if (typeof row.name !== 'string' || !row.name) throw new Error(`${at}.name must be a non-empty string`);
    if (typeof row.actions !== 'number') throw new Error(`${at}.actions must be a number`);
    optionalString(at, 'folder', row.folder, { nullable: false });
    optionalString(at, 'logo', row.logo, { nullable: true });
    // `name` is the row's identity — a display name is what the reader is SHOWN,
    // so it rides alongside rather than replacing it. The AI-actions roster puts a
    // slug in `name` and the catalog's editorial name here.
    optionalString(at, 'displayName', row.displayName, { nullable: true });
    // The PR author credited with the piece (weekly/lib/targets.mjs). A login is
    // a fact or it is absent — the collectors spread it, so null never lands here.
    optionalString(at, 'author', row.author, { nullable: false });
  });
}

// `catalogPieces` is the whole-catalog denominator a workstream may record
// alongside its own tracked count. OPTIONAL for the same reason as `roster`:
// snapshots written before it existed must keep validating. When it IS present
// the page divides by it, so a string or a null has to fail here rather than
// render as "of undefined pieces".
function validateCatalogPieces(key, ws) {
  if (ws.catalogPieces === undefined) return;
  if (typeof ws.catalogPieces !== 'number') {
    throw new Error(`${key}.catalogPieces must be a number when present, got ${
      ws.catalogPieces === null ? 'null' : typeof ws.catalogPieces}`);
  }
}

// The AI actions a week's merged PRs landed (weekly/collect/ai-actions.mjs).
// OPTIONAL like `roster`: every week before the field existed has none, and a
// week the scan could not vouch for records none — absent is "not measured".
//
// When present every number in it reaches the page, so it has to be the
// measurement it claims to be, and AUDITABLE from this file alone: the people
// add up to the total (the rule checkedByPerson holds the tickets to), the PRs
// listed add up to it too — they are the whole story behind it, not a sample —
// and each PR's count is its pieces'. Negatives are legal everywhere: a PR
// that removes agent atomics lands fewer, and the total says so.
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const sumOf = (values) => values.reduce((a, b) => a + b, 0);

function validateActionsLanded(ws) {
  const block = ws.actionsLanded;
  if (block === undefined) return;
  const at = 'aiActions.actionsLanded';
  if (!isObject(block)) throw new Error(`${at} must be an object when present`);
  if (!finite(block.total)) throw new Error(`${at}.total must be a number`);
  if (!isObject(block.byPerson)) throw new Error(`${at}.byPerson must be an object of person → count`);
  for (const [person, n] of Object.entries(block.byPerson)) {
    if (!finite(n)) throw new Error(`${at}.byPerson.${person} must be a finite number, got ${JSON.stringify(n)}`);
  }
  const people = sumOf(Object.values(block.byPerson));
  if (people !== block.total) throw new Error(`${at}.byPerson adds up to ${people}, not the total ${block.total}`);
  if (!Array.isArray(block.prs)) throw new Error(`${at}.prs must be an array`);
  block.prs.forEach((row, i) => {
    const rowAt = `${at}.prs[${i}]`;
    if (!isObject(row)) throw new Error(`${rowAt} must be an object`);
    if (!Number.isInteger(row.pr)) throw new Error(`${rowAt}.pr must be an integer PR number, got ${JSON.stringify(row.pr)}`);
    if (!finite(row.n)) throw new Error(`${rowAt}.n must be a number`);
    if (!isObject(row.pieces) || !Object.values(row.pieces).every(finite)) {
      throw new Error(`${rowAt}.pieces must be an object of piece → count`);
    }
    if (sumOf(Object.values(row.pieces)) !== row.n) throw new Error(`${rowAt}: its pieces do not add up to n ${row.n}`);
    optionalString(rowAt, 'author', row.author, { nullable: false });
  });
  const listed = sumOf(block.prs.map((row) => row.n));
  if (listed !== block.total) throw new Error(`${at}.prs add up to ${listed}, not the total ${block.total}`);
  validateNewActions(block, at);
}

// The actions CREATED, beside the agent-only atomics above (see the collector).
// Optional inside the block, because the first blocks were archived without it
// (2026-11-08, re-stated the same day); when present it is held to the same
// three sums — people to total, PRs to total, each PR to its pieces.
function validateNewActions(block, at) {
  const sub = block.newActions;
  if (sub === undefined) return;
  const subAt = `${at}.newActions`;
  if (!isObject(sub)) throw new Error(`${subAt} must be an object when present`);
  if (!finite(sub.total)) throw new Error(`${subAt}.total must be a number`);
  if (!isObject(sub.byPerson)) throw new Error(`${subAt}.byPerson must be an object of person → count`);
  for (const [person, n] of Object.entries(sub.byPerson)) {
    if (!finite(n)) throw new Error(`${subAt}.byPerson.${person} must be a finite number, got ${JSON.stringify(n)}`);
  }
  const people = sumOf(Object.values(sub.byPerson));
  if (people !== sub.total) throw new Error(`${subAt}.byPerson adds up to ${people}, not the total ${sub.total}`);
  block.prs.forEach((row, i) => {
    const rowAt = `${at}.prs[${i}]`;
    if (!finite(row.nNew)) throw new Error(`${rowAt}.nNew must be a number when newActions is recorded`);
    if (!isObject(row.newActions) || !Object.values(row.newActions).every(finite)) {
      throw new Error(`${rowAt}.newActions must be an object of piece → count`);
    }
    if (sumOf(Object.values(row.newActions)) !== row.nNew) throw new Error(`${rowAt}: its newActions do not add up to nNew ${row.nNew}`);
  });
  const listed = sumOf(block.prs.map((row) => row.nNew));
  if (listed !== sub.total) throw new Error(`${subAt}: the PRs' nNew add up to ${listed}, not the total ${sub.total}`);
}

// The QA sweeps block (weekly/collect/qa-sweeps.mjs). Every number in it
// reaches the page, so it is held AUDITABLE from this file alone, on the rule
// actionsLanded follows: the people, plus others and unassigned, add up to
// `fixed` and to `fixedThisWeek`; the projects add up to `total`, `fixed` and
// `fixedThisWeek`; `fixedIds` lists exactly `fixedThisWeek` ids. A block that
// read the board carries `open`, and then fixed + inReview + inProgress + open
// is `total` and every person's `assigned` is recorded — the per-person rows
// divide by it. A dates-only block carries none of those, and must carry none
// of them: a past week claiming an `assigned` it never read is the overclaim
// the backfill rule exists to prevent.
const COUNTS_ON_BOARD = ['inReview', 'inProgress', 'open', 'canceled'];
const PERSON_ON_BOARD = ['assigned', 'inReview', 'inProgress'];

function validateQaSweeps(ws) {
  if (ws.status !== 'ok') return;
  const at = 'qaSweeps';
  const onBoard = ws.open !== undefined;
  for (const f of COUNTS_ON_BOARD) {
    if (onBoard ? !Number.isInteger(ws[f]) : ws[f] !== undefined) {
      throw new Error(onBoard ? `${at}.${f} must be an integer when the board was read` : `${at}.${f} must be absent on a dates-only block`);
    }
  }
  if (onBoard && ws.fixed + ws.inReview + ws.inProgress + ws.open !== ws.total) {
    throw new Error(`${at}: fixed + inReview + inProgress + open is not the total ${ws.total}`);
  }
  for (const f of ['total', 'fixed', 'fixedThisWeek']) {
    if (!Number.isInteger(ws[f]) || ws[f] < 0) throw new Error(`${at}.${f} must be a non-negative integer`);
  }
  if (ws.fixedThisWeek > ws.fixed || ws.fixed > ws.total) {
    throw new Error(`${at}: fixedThisWeek ${ws.fixedThisWeek} ≤ fixed ${ws.fixed} ≤ total ${ws.total} does not hold`);
  }
  if (!isObject(ws.byPerson)) throw new Error(`${at}.byPerson must be an object of person → counts`);
  const buckets = [...Object.entries(ws.byPerson), ['others', ws.others], ['unassigned', ws.unassigned]];
  const sums = { fixed: 0, fixedThisWeek: 0, assigned: 0, inReview: 0, inProgress: 0 };
  for (const [who, row] of buckets) {
    const rowAt = `${at}.${who}`;
    if (!isObject(row)) throw new Error(`${rowAt} must be an object of counts`);
    for (const f of ['fixed', 'fixedThisWeek']) {
      if (!Number.isInteger(row[f])) throw new Error(`${rowAt}.${f} must be an integer`);
    }
    for (const f of PERSON_ON_BOARD) {
      if (onBoard ? !Number.isInteger(row[f]) : row[f] !== undefined) {
        throw new Error(onBoard ? `${rowAt}.${f} must be an integer when the board was read` : `${rowAt}.${f} must be absent on a dates-only block`);
      }
    }
    for (const f of ['fixed', 'fixedThisWeek', ...(onBoard ? PERSON_ON_BOARD : [])]) {
      if (row[f] < 0) throw new Error(`${rowAt}.${f} must not be negative`);
    }
    sums.fixed += row.fixed; sums.fixedThisWeek += row.fixedThisWeek;
    if (onBoard) { sums.assigned += row.assigned; sums.inReview += row.inReview; sums.inProgress += row.inProgress; }
  }
  if (sums.fixed !== ws.fixed) throw new Error(`${at}: the people add up to ${sums.fixed} fixed, not ${ws.fixed}`);
  if (sums.fixedThisWeek !== ws.fixedThisWeek) throw new Error(`${at}: the people add up to ${sums.fixedThisWeek} fixed this week, not ${ws.fixedThisWeek}`);
  if (onBoard && sums.assigned !== ws.total) throw new Error(`${at}: the assignments add up to ${sums.assigned}, not the total ${ws.total}`);
  if (onBoard && sums.inReview !== ws.inReview) throw new Error(`${at}: the people add up to ${sums.inReview} in review, not ${ws.inReview}`);
  if (onBoard && sums.inProgress !== ws.inProgress) throw new Error(`${at}: the people add up to ${sums.inProgress} in progress, not ${ws.inProgress}`);
  if (!Array.isArray(ws.projects)) throw new Error(`${at}.projects must be an array`);
  const byProject = { total: 0, fixed: 0, fixedThisWeek: 0 };
  ws.projects.forEach((p, i) => {
    const rowAt = `${at}.projects[${i}]`;
    if (!isObject(p)) throw new Error(`${rowAt} must be an object`);
    if (typeof p.id !== 'string' || !p.id) throw new Error(`${rowAt}.id must be a non-empty string`);
    if (typeof p.name !== 'string' || !p.name) throw new Error(`${rowAt}.name must be a non-empty string`);
    optionalString(rowAt, 'url', p.url, { nullable: false });
    for (const f of ['total', 'fixed', 'fixedThisWeek']) {
      if (!Number.isInteger(p[f])) throw new Error(`${rowAt}.${f} must be an integer`);
      byProject[f] += p[f];
    }
  });
  for (const f of ['total', 'fixed', 'fixedThisWeek']) {
    if (byProject[f] !== ws[f]) throw new Error(`${at}.projects add up to ${byProject[f]} ${f}, not ${ws[f]}`);
  }
  if (!Array.isArray(ws.fixedIds) || !ws.fixedIds.every((id) => typeof id === 'string' && /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(id))) {
    throw new Error(`${at}.fixedIds must be an array of Linear ids`);
  }
  if (ws.fixedIds.length !== ws.fixedThisWeek) throw new Error(`${at}.fixedIds lists ${ws.fixedIds.length} ids, not the ${ws.fixedThisWeek} fixed this week`);
  if (new Set(ws.fixedIds).size !== ws.fixedIds.length) throw new Error(`${at}.fixedIds lists an id twice`);
}

function validateOptionalNumbers(key, ws) {
  for (const f of OPTIONAL_NUMBERS[key] ?? []) {
    if (ws[f] === undefined) continue;
    if (typeof ws[f] !== 'number') {
      throw new Error(`${key}.${f} must be a number when present, got ${
        ws[f] === null ? 'null' : typeof ws[f]}`);
    }
  }
}

export function validateSnapshot(snap) {
  if (!snap || typeof snap !== 'object') throw new Error('snapshot must be an object');
  if (!WEEK_RE.test(snap.week ?? '')) throw new Error(`bad week id: ${snap.week}`);
  for (const f of ['start', 'end', 'builtAt']) {
    if (!DATE_RE.test(snap[f] ?? '')) throw new Error(`${f} must be YYYY-MM-DD, got ${snap[f]}`);
  }
  if (!Array.isArray(snap.decisions) || snap.decisions.some((d) => typeof d !== 'string')) {
    throw new Error('decisions must be an array of strings');
  }
  // Optional: every week before weekly/data/targets.json's `from` has none.
  // Shape only, no roster: an archived week keeps the names it was set with, so
  // the live roster is not checked here — the snapshot path (readTargets →
  // validateTargetsFile) already checked them when the week was written.
  if (snap.targets !== undefined) validateTargets(snap.targets, 'targets', { roster: null });
  for (const [key, fields] of Object.entries(REQUIRED)) {
    const ws = snap[key];
    if (!ws || typeof ws !== 'object') throw new Error(`missing workstream: ${key}`);
    validateRoster(key, ws);
    validateCatalogPieces(key, ws);
    validateOptionalNumbers(key, ws);
    if (key === 'aiActions') validateActionsLanded(ws);
    if (key === 'qaSweeps') validateQaSweeps(ws);
    if (ws.status === 'no-data') {
      if (typeof ws.reason !== 'string' || !ws.reason) throw new Error(`${key}: no-data needs a reason`);
      continue;
    }
    if (ws.status !== 'ok') throw new Error(`${key}: status must be "ok" or "no-data", got ${ws.status}`);
    for (const f of fields) {
      if (typeof ws[f] !== 'number') throw new Error(`${key}.${f} must be a number`);
    }
  }
}

export function appendWeek(archive, snap, { force = false } = {}) {
  validateSnapshot(snap);
  const weeks = [...(archive?.weeks ?? [])];
  const at = weeks.findIndex((w) => w.week === snap.week);
  if (at !== -1 && !force) throw new Error(`${snap.week} already exists — pass --force-week to replace it`);
  if (at !== -1) weeks[at] = snap;
  else weeks.push(snap);
  weeks.sort((a, b) => a.week.localeCompare(b.week));
  return { ...archive, weeks };
}

export const WORKSTREAMS = ['outputSchema', 'aiActions', 'uiImprovements', 'connectionIdentifier', 'testing', 'tickets', 'shipping', 'qaSweeps'];

// A no-data tile is a collector that failed, never a measured quiet week (a
// quiet week is `ok` with zeros), so this list is what the week is still missing.
// `reviews` is the one tile that can fail alone inside a collected workstream: its own
// fetch, its own null (weekly/collect/reviews.mjs).
export const degradedWorkstreams = (snap) => [
  ...WORKSTREAMS.filter((k) => snap?.[k]?.status === 'no-data'),
  ...(snap?.shipping?.status === 'ok' && snap.shipping.reviews === null ? ['reviews'] : []),
];

// The one way an archived week may be replaced without --force-week. A week
// archived degraded used to be sealed by the job's own guard: the next run saw
// the week and stopped, so one bad Saturday stayed bad (W33, W41, W42). A retry
// may only make it better: every tile it fails must already have failed, and it
// must fail fewer. Anything else leaves the archive exactly as it was.
export function healWeek(archive, snap) {
  const existing = archive?.weeks?.find((w) => w.week === snap.week);
  if (!existing) return { archive: appendWeek(archive, snap), replaced: true };
  const before = degradedWorkstreams(existing);
  const after = degradedWorkstreams(snap);
  const better = after.length < before.length && after.every((k) => before.includes(k) || (k === 'reviews' && before.includes('shipping')));
  if (!better) return { archive, replaced: false };
  return { archive: appendWeek(archive, snap, { force: true }), replaced: true };
}

export function readArchive(path) {
  if (!existsSync(path)) return { weeks: [] };
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  // A corrupt or hand-edited archive must surface as empty here rather than as
  // a TypeError three call frames later in the renderer.
  return { ...parsed, weeks: Array.isArray(parsed?.weeks) ? parsed.weeks : [] };
}

export function writeArchive(path, archive) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(archive, null, 2)}\n`);
}
