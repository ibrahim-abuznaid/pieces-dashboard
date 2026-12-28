// weekly/lib/view.mjs
// Pure: archive + selected week → everything the template renders. No I/O, no
// clock, so the whole page shape is unit-testable.
//
// The reader is a project manager, which sets the whole scope: a week header,
// a number per box, the pieces behind each number, and an ask when there is one.
// Nothing else is built here — a field computed but never rendered is how the
// next reader gets misled about what the page actually shows.
//
// Two invariants the page depends on:
//   1. `tiles` is ALWAYS the same length in a fixed order, even when workstreams are
//      degraded — the layout must not reflow because a collector failed.
//   2. A degraded workstream renders as "unknown", never as 0. `value` and
//      `delta` both go empty and the box says it was not measured — see
//      NOT_MEASURED below for why it does not repeat the collector's own words.
//
// A tile's `strip` is the opposite kind of field: OPTIONAL detail that exists
// only when a snapshot recorded a roster, so older snapshots stay renderable.
import { pick, deltaFor } from './deltas.mjs';
import { previousWeekId } from '../../lib/isoweek.mjs';
import { landedRows } from './landed.mjs';
import { targetsFor, checkedByPerson } from './targets.mjs';
import { isTeamLogin } from '../collect/people.mjs';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Every count on this page meets a noun, and "1 PRs shipped" is the kind of
// detail that makes a dashboard look unmaintained. Every phrase that needs it is
// assembled here, so the template no longer carries a copy of it.
export const plural = (n, word) => (n === 1 ? word : `${word}s`);

// "Jul 25–31" inside a month, "Jul 27 – Aug 2" across one. The year lives in
// the caption, so it is not repeated here.
const rangeOf = (start, end) => {
  const [, am, ad] = start.split('-').map(Number);
  const [, bm, bd] = end.split('-').map(Number);
  return am === bm
    ? `${MONTHS[am - 1]} ${ad}–${bd}`
    : `${MONTHS[am - 1]} ${ad} – ${MONTHS[bm - 1]} ${bd}`;
};

// MERGED, not cloud-live. Both `live` and `merged-not-live` are finished work;
// `live` merely also caught a release train the team does not control, so
// leading with `live` under-reports delivery by whatever is queued behind it.
// Derived rather than stored, which is why `pick` takes an accessor: every
// snapshot already in the archive keeps working, with no backfill.
const mergedSchemas = (snap) => {
  const live = pick(snap, 'outputSchema.live');
  const mergedNotLive = pick(snap, 'outputSchema.mergedNotLive');
  return live === null || mergedNotLive === null ? null : live + mergedNotLive;
};

// AI-actions DONE: merged, plus open PRs the lead has approved. Approval is
// where the team's part of the work ends -- the merge button is his, and it is
// often pressed a day later -- so the week the work was finished is the week it
// counts in. Kept as two stored stages rather than one, so the tile can say how
// many are not on main yet and nothing downstream mistakes `approved` for
// `merged`. A week recorded before the stage existed has no `approved` and
// reads as none, which is what it had.
const doneAiActions = (snap) => {
  const merged = pick(snap, 'aiActions.merged');
  if (merged === null) return null;
  return merged + (pick(snap, 'aiActions.approved') ?? 0);
};

// ── AI actions, not pieces ──────────────────────────────────────────────────
// The tile's number is PIECES with at least one agent atomic, and a piece
// counts once. Beside it the page shows the actions themselves — on main in
// all, and how many this week's merged PRs added — because adding 103 actions
// to a piece that already counted (#17034, bexio) is real work the pieces
// number cannot see. Shown, never targeted.
//
// `onMain` is the sum of the MERGED roster rows' own counts: approved and open
// rows are not on main yet, and their `actions` are 0 by construction anyway
// (lib/ai-roster.mjs). No roster, or an empty one, is no reading — the
// collector returns `roster: []` when it loses the file — so null, never 0.
// `landed` and `others` come straight off aiActions.actionsLanded, and are
// null for every week recorded before it (or that the scan could not vouch for).
// `newActions`/`newOthers` are the actions the same PRs CREATED, any audience
// (the collector's `newActions`) — the count that sees an action built once for
// humans and agents alike, which the agent-only count by design does not. Null
// on a block archived before it was measured.
const aiActionCounts = (ws) => {
  const rows = Array.isArray(ws.roster) ? ws.roster : [];
  const onMain = rows.length
    ? rows.filter((r) => r.stage === 'merged').reduce((sum, r) => sum + r.actions, 0)
    : null;
  const number = (v) => (typeof v === 'number' ? v : null);
  return {
    onMain,
    landed: number(ws.actionsLanded?.total),
    others: number(ws.actionsLanded?.byPerson?.others),
    newActions: number(ws.actionsLanded?.newActions?.total),
    newOthers: number(ws.actionsLanded?.newActions?.byPerson?.others),
  };
};

// ── who closed the tickets ──────────────────────────────────────────────────
// One line inside the tickets box, read out of the SAME object the total is
// summed from. Never out of a list of names kept here: the team is hiring a
// third member, and a view iterating its own roster would print their tickets as
// a silent 0 beside a total that already counts them — a box contradicting
// itself, with nothing on the page to say so.
//
// So the attribution is CHECKED against the number it sits under, and dropped
// when the two disagree — a snapshot with no `byPerson` at all, a count that is
// not a number, a person the collector recorded after the total was computed.
// The archive validates `tickets.total` and nothing else here, so all of those
// are legal shapes on disk. A missing line is honest; a wrong one is not.
//
// The key is the collector's own person key ('kishan'), which is the display
// name lowercased, so a leading capital is the whole transform.
const titled = (key) => key.charAt(0).toUpperCase() + key.slice(1);

//
// Every person the map names, ZEROS INCLUDED. Dropping them would shorten the
// line on a four-person roster, and it would also destroy the guarantee above:
// a reader seeing "Kishan 5" beside a total of 5 could no longer tell whether
// Sanket did nothing or is not being counted at all, which is exactly the
// failure this function was written to make impossible. Who had a quiet week is
// information; a line that silently omits people is not.
//
// `total` is passed rather than read off the workstream because three tiles now
// share this and they keep their totals under three different names.
function personLine(byPerson, total) {
  const checked = checkedByPerson(byPerson, total);
  return checked ? Object.entries(checked).map(([key, n]) => `${titled(key)} ${n}`).join(' · ') : '';
}

const perPersonLine = (ws) => personLine(ws.byPerson, ws.total);

// ── the pieces strip ────────────────────────────────────────────────────────
// The pieces behind a number, inside the box that carries the number, so the
// reader never holds a figure in their head and scrolls for the list it means.
//
// CAPPED, not truncated: a big week must not push the page past one screen, so
// the strip OPENS at five chips — but the overflow rides along in `rest`, and
// the "+N more" chip is a button that reveals it in place. The page a reader
// lands on always fits the screen; a page a reader deliberately expanded is
// allowed to scroll, because that height was asked for. Capped here rather
// than in the template because the split is part of the view model a test can
// read, and `more` stays the count `rest` must agree with.
//
// Five, measured rather than chosen. A COLLAPSED strip's height is ROWS of
// chips, and the page's CSS guarantees two chips per row whatever the names
// are (a chip is one line and at most half a row wide — see template.html), so
// the cap is what decides how many rows a box can grow to: five plus the
// "+N more" chip is six chips, three rows, a 202px box.
//
// Measured in headless Chrome at 1366x768, which is 681px of viewport. The
// tallest legitimate week — two weeks recorded, every strip at the cap plus
// "+N more", all four workstreams ok, one "Needs you" line — comes to 662px at
// five and 691px at six. See the one-screen tests in test/weekly-render.test.mjs.
export const STRIP_CAP = 5;

const capped = (kind, label, items, cap = STRIP_CAP) => ({
  kind, label, items: items.slice(0, cap), rest: items.slice(cap),
  more: Math.max(0, items.length - cap),
});

// ── a PR title, for a reader outside the repo ───────────────────────────────
// A shipped PR's title is a commit subject: `feat(health): piece health board,
// needs-attention inbox, persisted ru…`. Everything up to the colon is a
// machine-readable classifier — a conventional-commit type and scope, written for
// the repo's own tooling — and it is charged to the front of a chip clamped to half
// a strip row, so what it actually costs is the words at the END of the sentence,
// ellipsized away. This reader can use `piece health board`; they cannot use
// `feat(health)`.
//
// DISPLAY ONLY. The collector records the subject verbatim and the committed
// archive keeps it that way, because that is the record of what shipped; this is
// the last transform before the chip. Here rather than in the template so it is
// unit-testable — see test/weekly-view.test.mjs.
//
// Matched against the conventional-commit VOCABULARY rather than `\w+:`, and only
// in lower case, which is the form the specification defines and the form the repo
// commits in. A colon is ordinary punctuation: a generic pattern amputates whatever
// stands in front of one — `Update: the tester UI` losing its verb, a bare URL
// losing its scheme — and a page that drops a word to save nine characters is
// misleading its reader, which costs more than the nine characters buy. An
// unrecognised prefix therefore stays, exactly as a title with no prefix does.
const CC_TYPES = ['build', 'chore', 'ci', 'docs', 'feat', 'fix', 'perf', 'refactor', 'revert', 'style', 'test'];
// `type(scope)!:` — the scope and the breaking-change marker are both optional, and
// both belong to the classifier rather than to the sentence.
const CC_PREFIX = new RegExp(`^(?:${CC_TYPES.join('|')})(?:\\([^)]*\\))?!?:\\s*`);

export function prTitle(title) {
  const sentence = title.replace(CC_PREFIX, '');
  // Nothing but a prefix is all the title there is: stripping it would render a
  // chip with no name at all, which reads as a broken page rather than as a PR.
  if (sentence === title || !sentence) return title;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

// ── links on chips ──────────────────────────────────────────────────────────
// A chip that names an artifact with a home of its own — a PR, a ticket — links
// to it, so the reader who wants the detail behind a one-line name is one click
// from the source instead of searching for it. https only, checked here rather
// than trusted from the archive: a chip's href lands verbatim in an <a>, and
// weeks.json is hand-editable, so this is the same boundary the template's
// escaping defends. A refused href costs the chip its link, never its place.
const httpsHref = (v) => (typeof v === 'string' && /^https:\/\//.test(v) ? v : undefined);

// The PRs merged box ships PRs, not pieces: its strip is their titles, and there
// is no logo to show for a pull request. The collector already windowed them to
// this week, so no diff is involved. Piece testing used to share it, until its
// repo went private — see the TILES entry.
//
// `shipped` is optional detail the archive does not validate — a snapshot
// missing it, or carrying a titleless entry, costs the strip and never the
// tile's number. `href` is omitted rather than set undefined when the URL is
// unusable, so a chip's shape says what it carries.
// A list can hold fewer rows than the number above it: the PR list was capped at 20
// until 2026-12-28 and the ticket list still holds the newest 24. Say so.
export const listLabel = (label, held, total) =>
  (typeof total === 'number' && held < total ? `Latest ${held} of ${total}` : label);

function prStrip(shipped, total) {
  const items = (Array.isArray(shipped) ? shipped : [])
    .filter((pr) => typeof pr?.title === 'string' && pr.title)
    .map(({ title, url }) => {
      const href = httpsHref(url);
      return href ? { name: prTitle(title), href } : { name: prTitle(title) };
    });
  return items.length ? capped('prs', listLabel('Shipped', items.length, total), items) : null;
}

// ── the tickets a week closed ───────────────────────────────────────────────
// One chip per closed ticket: the id, a shortened title, and a link to the
// ticket itself. The strip carries NO label — the tile's unit line ("closed
// this week") already says exactly what these are, and a second heading between
// the number and its list was the kind of filler this page has none of.
//
// The link is the ticket's home in Linear, built from the id rather than stored:
// the workspace is fixed for this team, and Linear resolves id-only URLs. Only
// ids in Linear's own shape get a chip at all — the id goes into a URL, so junk
// stays off the page entirely rather than becoming a dead link.
const LINEAR_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const ticketUrl = (id) => `https://linear.app/activepieces/issue/${id}`;

// A ticket's subject leads with routing tags — `[BUG] [Pieces] [Salesforce]
// Find Record always fails: …` — written for the tracker's triage, not for a
// reader. Tags are stripped by VOCABULARY, exactly as prTitle strips
// conventional-commit types: `[BUG]` and `[Pieces]` classify, but `[Salesforce]`
// is the sentence's subject and a generic bracket-stripper would amputate it.
// The verbatim title survives in the chip's hover tooltip and in weeks.json.
const TICKET_TAGS = ['bug', 'feature', 'improvement', 'request', 'task', 'pieces', 'piece'];
const TICKET_TAG = new RegExp(`^\\[\\s*(?:${TICKET_TAGS.join('|')})\\s*\\]\\s*:?\\s*`, 'i');

export function ticketTitle(title) {
  let out = String(title);
  while (TICKET_TAG.test(out)) out = out.replace(TICKET_TAG, '');
  // Nothing left but tags is all the title there is — as with prTitle, an empty
  // chip reads as a broken page, so the verbatim title wins.
  if (!out || out === title) return title;
  return out.charAt(0).toUpperCase() + out.slice(1);
}

// A QA sweep ticket somebody closed counts here and in the QA sweeps tile. Both are
// right; the note keeps a reader from adding them up.
export function qaOverlapNote(ws, snap) {
  if (snap?.qaSweeps?.status !== 'ok') return '';
  const n = Object.values(snap.qaSweeps.byPerson ?? {}).reduce((sum, p) => sum + (p?.fixedThisWeek ?? 0), 0);
  return n > 0 ? `${n} of them are QA sweep tickets` : '';
}

function ticketStrip(ws) {
  const items = (Array.isArray(ws.shipped) ? ws.shipped : [])
    .filter((t) => typeof t?.id === 'string' && LINEAR_ID.test(t.id))
    .map((t) => ({
      id: t.id,
      name: typeof t.title === 'string' && t.title ? ticketTitle(t.title) : '',
      href: ticketUrl(t.id),
    }));
  return items.length ? capped('tickets', listLabel('', items.length, ws.total), items) : null;
}

// ── the pieces the tester covers ────────────────────────────────────────────
// When a snapshot recorded the tester's coverage (see collect/testing.mjs), the
// tile's headline is pieces COVERED — cumulative state, not weekly output, so
// there is no done-this-week diff to run and no label to carry: the unit line
// ("of 720 pieces covered") has already said what the chips are. Rows arrive
// most-tested first from the collector, so the cap keeps the most meaningful.
//
// An empty roster is still a measurement: the tile says 0 covered, with no
// strip. That is different from no roster at all, which is "coverage was not
// measured" and falls back to build progress — see the TILES entry.
const coveredRows = (ws) => (Array.isArray(ws?.roster) ? ws.roster : null);

// Accessor (not a stored field) so every already-committed snapshot keeps
// working, and so the delta compares like with like: a week that did not
// measure coverage yields null here, never a PR count in disguise.
const coveredCount = (snap) => {
  const rows = coveredRows(snap.testing);
  return rows ? rows.length : null;
};

function coveredStrip(ws) {
  const rows = coveredRows(ws) ?? [];
  return rows.length ? capped('pieces', '', rows.map(toChip)) : null;
}

// ── the QA sweeps ───────────────────────────────────────────────────────────
// The bug tickets the automated QA sweeps file in Linear, and how far the
// team has worked through them (weekly/collect/qa-sweeps.mjs). The number is
// tickets FIXED, a running total; `total` is every ticket in scope, canceled
// ones excluded. A week with no ticket of this team's yet — W31–W43: the
// Engineering sweeps existed, ours did not — says so rather than "0 of 0".
// The week's change in the running total, compared like with like, project by
// project: a sweep the week before counted adds what it gained since; a sweep
// newly in scope adds its own week's fixes, not its whole history. 2026-W51
// first counted P-PIE-518 (111 fixed, 61 that week), and the plain difference
// said +126 for a week that fixed 76. Null — the plain difference — when the
// projects do not add up to the week's total, so a block that cannot be split
// by project is read the way it always was.
const qaDelta = (cur, prev) => {
  const rows = Array.isArray(cur?.projects) ? cur.projects : [];
  const fixedOf = new Map((Array.isArray(prev?.projects) ? prev.projects : []).map((p) => [p.id, p.fixed]));
  if (!rows.length || !rows.every((p) => Number.isFinite(p.fixed))) return null;
  if (rows.reduce((n, p) => n + p.fixed, 0) !== cur.fixed) return null;
  let delta = 0;
  for (const p of rows) {
    if (Number.isFinite(fixedOf.get(p.id))) delta += p.fixed - fixedOf.get(p.id);
    else if (Number.isFinite(p.fixedThisWeek)) delta += p.fixedThisWeek;
    else return null;
  }
  return delta;
};

const qaUnit = (ws) => (ws.total > 0
  ? `of ${ws.total} QA ${plural(ws.total, 'ticket')} fixed`
  : 'QA tickets — none for the team yet');

// Per-person rows, in the target rows' shape, with the ASSIGNMENT as the
// denominator: `Odai 0/49 fixed`. The assignment is a fact the board records;
// a target would be a management decision this page does not get to make.
// Only on a block that read the board (`assigned` present) — a dates-only
// week keeps the plain per-person line below — and only for people with
// tickets. What the rows do not show rides on the "also" line: fixes with no
// assignee, and fixes by logins off the team.
const qaDetail = (row) => {
  const parts = [];
  if (row.fixedThisWeek > 0) parts.push(`+${row.fixedThisWeek} this week`);
  if (row.inReview > 0) parts.push(`${row.inReview} in review`);
  return parts.join(' · ');
};

function qaRows(ws) {
  if (!Object.values(ws.byPerson ?? {}).every((r) => typeof r?.assigned === 'number')) return null;
  const rows = Object.entries(ws.byPerson)
    .filter(([, r]) => r.assigned > 0)
    .map(([person, r]) => ({ person, name: titled(person), actual: r.fixed, target: r.assigned,
      hit: r.fixed >= r.assigned, unit: 'fixed', detail: qaDetail(r) }));
  if (!rows.length) return null;
  const also = [];
  if (ws.unassigned?.fixed > 0) also.push(`${ws.unassigned.fixed} fixed with no assignee`);
  if (ws.others?.fixed > 0) also.push(`${ws.others.fixed} fixed by others`);
  // Tickets held by someone off the roster (the lead reviewing one himself,
  // 2026-11-08): no row, but not silently missing from the total either.
  if (ws.others?.assigned > 0) also.push(`${ws.others.assigned} assigned to others`);
  return { label: 'Fixed over assigned', rows, also: also.join(' · ') };
}

// The dates-only line: who fixed what THIS WEEK — said, because it sits
// under a running total and would otherwise read as each person's share of
// it — with the no-assignee and off-team shares, so the parts add up to the
// tile's own fixedThisWeek. Zeros included, as on the tickets tile: a quiet
// week is information. Nothing at all while the team has no ticket yet.
function qaPersonLine(ws) {
  if (!(ws.total > 0)) return '';
  const parts = Object.entries(ws.byPerson ?? {})
    .filter(([, r]) => Number.isInteger(r?.fixedThisWeek))
    .map(([key, r]) => `${titled(key)} ${r.fixedThisWeek}`);
  if (ws.unassigned?.fixedThisWeek > 0) parts.push(`${ws.unassigned.fixedThisWeek} with no assignee`);
  if (ws.others?.fixedThisWeek > 0) parts.push(`${ws.others.fixedThisWeek} by others`);
  return parts.length ? `fixed this week: ${parts.join(' · ')}` : '';
}

// One link per sweep, with its own fixed/total, so the reader can open the
// project in Linear from the tile. The project's name is the only Linear text
// on the page for this tile; see qaStrip for why.
function qaLinks(ws) {
  const items = (Array.isArray(ws.projects) ? ws.projects : [])
    .filter((p) => typeof p?.name === 'string' && p.name)
    .map((p) => {
      const href = httpsHref(p.url);
      const text = `${p.name} ${p.fixed}/${p.total}`;
      return href ? { text, href } : { text };
    });
  return items.length ? items : null;
}

// The tickets fixed this week, as id chips linking to Linear. IDS ONLY, never
// a title: these are bug reports, several of them labelled `security`, and
// this repo is public — a title such as "pre-auth crash of the self-hosted
// API" is not something this page may publish before the fix ships. The
// tickets tile shows titles because its tickets were chosen for the page;
// these were not. A week that measured and fixed nothing says so.
function qaStrip(ws) {
  if (!(ws.total > 0)) return null;
  const items = (Array.isArray(ws.fixedIds) ? ws.fixedIds : [])
    .filter((id) => typeof id === 'string' && LINEAR_ID.test(id))
    .map((id) => ({ id, name: '', href: ticketUrl(id) }));
  return items.length
    ? capped('tickets', 'Fixed this week', items)
    : { kind: 'tickets', label: 'Nothing fixed this week', items: [], rest: [], more: 0 };
}

// The plugin's bugs opened this week. IDS ONLY, for the same reason as qaStrip.
function pluginStrip({ plugin }) {
  const items = (Array.isArray(plugin.openedIds) ? plugin.openedIds : [])
    .filter((id) => typeof id === 'string' && LINEAR_ID.test(id))
    .map((id) => ({ id, name: '', href: ticketUrl(id) }));
  return items.length
    ? capped('tickets', 'Opened this week', items)
    : { kind: 'tickets', label: 'Nothing opened this week', items: [], rest: [], more: 0 };
}

// Whose PRs a rollout's review queue holds: the team's or everybody else's. Read off the
// roster when each queued row names its author, or off the count a collector stored
// (outputSchema's rows carry none). Null when the parts would not add up to the queue.
function reviewSplit(spec, ws, total) {
  if (!Number.isInteger(total) || total === 0) return null;
  if (Number.isInteger(ws.prOpenTeam)) return { team: ws.prOpenTeam, community: total - ws.prOpenTeam };
  const rows = (Array.isArray(ws.roster) ? ws.roster : []).filter((r) => r.stage === 'review' || r.stage === 'pr-open');
  if (rows.length !== total || !rows.every((r) => usable(r.author))) return null;
  const team = rows.filter((r) => isTeamLogin(r.author)).length;
  return { team, community: total - team };
}

// key, title, the metric the big number shows, and how to phrase it. A box is a
// number, its unit and the pieces behind it: the sub-lines each one used to
// carry (`9 live on cloud · 8 in review`, `28 tracked · 24 PRs open`,
// `2 commits`) were collector detail, not signal for this reader.
//
// `strip` is the pieces the number refers to — see pieceStrip below — and `done`
// is which of a workstream's stages count as finished for it.
//
// `review` is the queue BEHIND the number: work that is FINISHED BUT NOT LANDED,
// counted separately and never added in. Read that literally — it is the only
// thing the pill may ever mean — and note that it is a claim about work, not
// about a PR. Three collectors measure it, by two roads. uiImprovements.review
// and aiActions.prOpen are both deriveStage() → 'pr-open' (see lib/stages.mjs),
// read off a live GitHub PR state; they disagree only on what to call it,
// because the two builds were written against different trackers and the page
// does not rename a stored field to tidy up a spec table. tickets.inReview is
// Linear's own `In Review` state, read off the board rather than inferred from
// a diff — a different instrument, the same reading.
//
// outputSchema is the trap, and it is why this comment is long. That collector
// publishes TWO fields and only one of them belongs here. `outputSchema.review`
// counts pieces FLAGGED FOR A HUMAN DECISION — webhook, forms, store, tables,
// subflows, whose payload is caller-defined, so the open question is whether a
// schema is possible at all, not whether someone has reviewed a diff. It is a
// sibling of `skip`, no PR sits behind it, and it has not moved in six weeks.
// Rendering it as "+5 in review" claims five pieces are one approval from
// landing when nobody has written a line of them.
//
// `outputSchema.prOpen` is the real queue, and the path the tile names below.
// Same deriveStage() → 'pr-open' as the other two rollouts. It read 0 for as
// long as this tile existed — not because nothing was in flight, but because a
// PR only became visible once somebody typed its number into a claims file, and
// for eight pieces nobody had. lib/discover.mjs now finds them in the diff,
// which is what finally made the field worth rendering.
//
// Piece testing names no path, for the plainer reason that the tester's coverage
// is a piece it has RUN: nothing waits on a reviewer for that number to move. It
// reports null rather than an empty queue nobody is measuring — a 0 would claim
// the queue was looked at and found empty.
//
// `running` marks a RUNNING TOTAL: a count that only grows as work lands (the
// rollouts, and testing coverage on a week that measured it), as against a
// WEEKLY count that starts from zero every week (PRs, tickets, reviews). The
// pill says how much got done this week and the week before, and the two kinds
// say it differently: a running total's work is its change, a weekly count's
// work is the count itself. Subtracting two weekly counts ("+29 vs prior week"
// beside 66 PRs merged) read as 29 PRs done, which is why the flag exists.
const TILES = [
  // ── what the team did with the week ───────────────────────────────────────
  // These two lead, and that is the point of adding them. The page opened on
  // three rollout tiles and a ticket count for six weeks, so a week in which
  // the team merged fourteen PRs and gave twenty reviews could render as
  // "outputSchema 86, unchanged" -- rollouts move in months, and a weekly page
  // led by them reports mostly nothing, mostly forever.
  //
  // Counted across the whole team, not the piece rollouts: a bugfix in a piece
  // nobody is retrofitting is still the week's work.
  { key: 'prsMerged', ws: 'shipping', title: 'PRs merged', path: 'shipping.prsMerged',
    unit: () => 'into activepieces',
    perPerson: (ws) => personLine(ws.byPerson, ws.prsMerged),
    // Said only when it says something: on a week where every PR touched a
    // piece this line would repeat the headline back to the reader.
    note: (ws) => (typeof ws.piecePrs === 'number' && ws.piecePrs < ws.prsMerged
      ? `${ws.piecePrs} of them touched a piece` : ''),
    strip: (ws) => prStrip(ws.shipped, ws.prsMerged) },
  // Tickets are not pieces, so the strip is ids and titles, each linking to the
  // ticket itself. Who closed them is the one line of detail management does
  // read, so it stays folded into this box rather than becoming a table.
  //
  // The only queue on the page that is not a PR. `closed this week` is a
  // WINDOWED count and `inReview` is a standing one, which is the one place the
  // pill's "+" earns its keep twice over: it already says "additional to", and
  // here it also says "not from the same seven days". Nothing in review is
  // closed, so the two still cannot double-count a ticket.
  { key: 'tickets', title: 'Tickets solved', path: 'tickets.total',
    unit: () => 'closed this week', review: 'tickets.inReview',
    perPerson: perPersonLine, strip: (ws) => ticketStrip(ws), note: qaOverlapNote },
  // Reviewing is most of what a maintainer does on a busy week and none of what
  // the page used to show: 269 of them in six months, invisible. Counted as PRs
  // reviewed, by the review's own date (weekly/collect/reviews.mjs). No strip:
  // the snapshot keeps the counts, not the list of PRs.
  { key: 'reviews', ws: 'shipping', title: 'Reviews given', path: 'shipping.reviews',
    measured: (ws) => ws.reviews !== null, // null = that fetch failed, the PRs beside it did not
    unit: () => 'on other people\'s PRs',
    perPerson: (ws) => personLine(ws.reviewsByPerson, ws.reviews) },
  // Two headlines, chosen by what the snapshot measured. With coverage recorded
  // the number a PM wants is pieces COVERED, and build progress (PRs, commits)
  // drops to the note line; without it — every older snapshot, and any week the
  // tester was unreachable — the tile is build progress exactly as it always
  // was. `pathFor` picks per week, and hands deltaFor the same accessor it
  // hands `value`, so a delta can never compare a coverage count against a PR
  // count across the changeover: coveredCount is null on unmeasured weeks, and
  // a null side yields no delta at all.
  //
  // No PR strip in either mode. activepieces/pieces-tester went private on
  // 2026-10-19 and this page is public, so the box shows counts of that repo
  // and nothing else. Weeks archived before then carried `shipped` — titles and
  // URLs of its PRs — and were scrubbed; it is never read here, so a copy that
  // survives anywhere still cannot reach the page.
  { key: 'testing', title: 'Piece testing',
    pathFor: (ws) => (coveredRows(ws) ? coveredCount : 'testing.prsMerged'),
    running: (ws) => Boolean(coveredRows(ws)),
    unit: (ws) => (coveredRows(ws)
      ? (typeof ws.catalogPieces === 'number'
        ? `of ${ws.catalogPieces} pieces covered`
        : `${plural(coveredRows(ws).length, 'piece')} covered`)
      : `${plural(ws.prsMerged, 'PR')} shipped`),
    strip: (ws) => (coveredRows(ws) ? coveredStrip(ws) : null),
    note: (ws) => (coveredRows(ws)
      ? `${ws.prsMerged} ${plural(ws.prsMerged, 'PR')} merged · ${ws.commits} ${plural(ws.commits, 'commit')} this week`
      : '') },
  // ── the rollouts ──────────────────────────────────────────────────────────
  // Below the week's work, because that is the order they matter in to someone
  // opening this on a Monday. Nothing was dropped to make room.
  //
  // Done = MERGED, so both `live` and `merged-not-live`: the work landed either
  // way; `live` merely also caught a cloud release the team does not control, so
  // counting only `live` under-reports delivery by whatever is queued behind it.
  { key: 'outputSchema', title: 'outputSchema', path: mergedSchemas,
    unit: (ws) => `of ${ws.totalPieces} merged`,
    // `prOpen`, never `review` — the two are unrelated and one of them is a
    // trap. Read the note above before touching this line.
    review: 'outputSchema.prOpen',
    strip: pieceStrip, done: ['live', 'merged-not-live'], running: true },
  // `totalPieces` here is only the pieces on the roster -- 28 when this was
  // written, 60 by W39 once main was read for it (lib/ai-roster.mjs) -- so
  // "2 of 28 merged" reads as ~7% catalog coverage when the real figure is
  // 0.3%. When the snapshot recorded the catalog size, count against that. When
  // it did not — every snapshot written before the field existed — keep the old
  // wording: a historical week must not be retrofitted with a denominator it
  // never measured.
  { key: 'aiActions', title: 'AI-actions', path: doneAiActions,
    unit: (ws) => (typeof ws.catalogPieces === 'number'
      ? `of ${ws.catalogPieces} have AI actions`
      : `of ${ws.totalPieces} merged`),
    // Named `prOpen` here and `review` on the rollout below; both are the same
    // derived 'pr-open' stage — see the note above the table.
    review: 'aiActions.prOpen',
    note: (ws) => (ws.approved > 0 ? `incl. ${ws.approved} approved, not yet merged` : ''),
    // The target rows also count open PRs from W40 on (Ibrahim's call
    // 2026-10-03, see countsFor in targets.mjs); the headline and strip do not.
    strip: pieceStrip, done: ['merged', 'approved'], running: true,
    credit: ['merged', 'approved', 'pr-open'], creditFrom: '2026-W40',
    // The actions behind the pieces — see aiActionCounts above.
    actions: aiActionCounts },
  // Two headlines, chosen by what the snapshot measured. With coverage recorded
  // the number a PM wants is pieces COVERED, and build progress (PRs, commits)
  // drops to the note line; without it — every older snapshot, and any week the
  // tester was unreachable — the tile is build progress exactly as it always
  // was. `pathFor` picks per week, and hands deltaFor the same accessor it
  // hands `value`, so a delta can never compare a coverage count against a PR
  // count across the changeover: coveredCount is null on unmeasured weeks, and
  // a null side yields no delta at all.
  // The QA sweeps: the bug tickets Linear's QA projects hold for this team, and
  // how many are fixed. WIDE, and first of the wide tiles — directly under the
  // small grid, because it is the week's work, not a rollout; a ninth small
  // tile would leave a hole in the two-column grid. Running total with the
  // same pill the rollouts carry; "+N in review" is the queue behind it. The
  // per-person rows are the assignment, not a target — see qaRows.
  { key: 'qaSweeps', title: 'QA sweeps', path: 'qaSweeps.fixed',
    unit: qaUnit, review: 'qaSweeps.inReview', wide: true, running: true, delta: qaDelta,
    rows: qaRows, perPerson: qaPersonLine, links: qaLinks, strip: qaStrip },
  // The bugs our piece-review plugin found (Ibrahim, 2026-12-28). The headline is what it
  // OPENED, so the pill is this week's finds; how many are fixed is in the unit and the
  // rows. Same Linear read as the sweeps above, so it fails with them, and absent from
  // the weeks before the first such ticket.
  { key: 'pluginBugs', ws: 'qaSweeps', title: 'Bugs found by the piece plugin', path: 'qaSweeps.plugin.total',
    when: (ws) => Boolean(ws?.plugin),
    unit: ({ plugin }) => `${plural(plugin.total, 'bug')} opened, ${plugin.fixed} fixed`,
    review: 'qaSweeps.plugin.inReview', wide: true, running: true,
    delta: (cur) => cur.plugin?.openedThisWeek ?? null,
    rows: (ws) => qaRows(ws.plugin), perPerson: (ws) => qaPersonLine(ws.plugin),
    links: (ws) => qaLinks(ws.plugin), strip: pluginStrip,
    note: () => 'These tickets are also counted in QA sweeps' },
  // The property-UI rollout: pieces carrying the new step-settings UI — grouped
  // props, the essential/Advanced split, the widget set.
  //
  // MERGED is the headline for the same reason outputSchema's is: `live` also
  // waits on a cloud release train the team does not control, so leading with it
  // would report the release queue rather than the week's work. Stored rather
  // than derived from the two counts (as mergedSchemas does above), because a
  // week reconstructed from PR dates knows `merged` and cannot know `live` —
  // see the backfill note in ../lib/archive.mjs.
  //
  // WIDE, and the only tile that is. It took the full-width UI-improvements
  // BAND's place at the foot of the page — the band was curated prose, which is
  // what a workstream gets while it has no number — so a reader who knew where
  // to look for this still finds it there, now carrying the same kind of number
  // as the other rollouts. The prose did not die with the band: it moved to
  // weekly/data/notes.json and renders as this tile's note line.
  { key: 'uiImprovements', title: 'UI improvements', path: 'uiImprovements.merged',
    unit: (ws) => `of ${ws.totalPieces} pieces`,
    review: 'uiImprovements.review',
    // Open PRs count on the target row from W40, as on AI actions above.
    strip: pieceStrip, done: ['live', 'merged'], wide: true, running: true,
    credit: ['live', 'merged', 'review'], creditFrom: '2026-W40' },
  // The connection-identifier rollout: pieces that label a new connection with
  // the account it belongs to, by a hook or straight off the OAuth token (see
  // lib/connection-identifier.mjs). Same reading as UI improvements — landed is
  // the headline, `live` the subset cloud serves — and the same reason to be
  // wide: a hook wave lands twenty pieces in one PR, and the strip needs the row.
  //
  // Wired for per-person credit from W41, open PRs included, but targets.json
  // sets none yet; a row draws only once the lead adds one.
  { key: 'connectionIdentifier', title: 'Connection identifier', path: 'connectionIdentifier.merged',
    unit: (ws) => `of ${ws.totalPieces} pieces show the account`,
    review: 'connectionIdentifier.review',
    strip: pieceStrip, done: ['live', 'merged'], wide: true, running: true,
    credit: ['live', 'merged', 'review'], creditFrom: '2026-W41' },
];

// ── decisions ───────────────────────────────────────────────────────────────
// The band earns attention only if every line asks someone to DO something.
// Pure status (PRs sitting in review, blockers open) and "no data" reports are
// already carried by the tiles, and repeating them there is exactly what taught
// readers to skip the band. Filtering here rather than only at snapshot time
// cleans up the weeks already committed to the archive as they render.
const NOT_AN_ASK = [
  /awaiting review/i,
  /blockers?\b[^.]*\bopen\b/i,
  /\bno data\b/i,
];

const isAsk = (line) =>
  typeof line === 'string' && line.trim() !== '' && !NOT_AN_ASK.some((re) => re.test(line));

// ── which pieces are done ───────────────────────────────────────────────────
// A snapshot's roster is the per-piece record behind two of the numbers. The
// page has no roster SECTION any more — stage-grouped tables of every tracked
// piece, which is the cross-referencing this page was rebuilt to remove — so the
// only question asked of a roster now is which pieces are DONE, and of those,
// which crossed the line this week.

// A strip chip: the two things a reader recognises a piece by, and nothing else.
//
// The NAME is the piece's published name when the snapshot resolved one, and the
// row's own `name` otherwise. The AI-actions roster identifies a piece by slug, so
// without this the box read `apify`, `firecrawl`, `google-docs` beside a box
// reading `ClickUp`, `Google Sheets` — one page, two naming conventions, one of
// them the name of a directory in a monorepo this reader has never opened.
//
// It is resolved HERE and not by renaming the row, because `name` is the identity
// the done-this-week diff matches on and the only key the snapshots in the archive
// carry — see `alreadyDone` in landed.mjs. The diff never sees this function.
//
// Both fields are normalised rather than trusted: an empty string in an `<img src>`
// re-requests the page and renders as a broken image, an empty display name renders
// as a chip with no name at all, and a snapshot written before either field existed
// carries neither. In every one of those cases the honest answer is what the row
// already says.
const usable = (v) => (typeof v === 'string' && v ? v : null);

const toChip = ({ name, displayName, logo }) =>
  ({ name: usable(displayName) ?? name, logo: usable(logo) });

// The pieces strip: the LABEL and the list come out of this one computation, so
// they can never end up describing different weeks.
//
// The label is the load-bearing part. What crossed the line THIS WEEK is only
// claimable against a real immediately-preceding week; with no prior week, or
// across a gap in the archive, the strip is the running TOTAL and has to say so.
// A finished backlog presented as one week's output is the overclaim this page
// has guarded against throughout.
//
// `filter` copies, so the collector's ordering (actions desc) is preserved and
// the input roster is never sorted in place.
function pieceStrip(ws, spec, weeks, selected) {
  const rows = Array.isArray(ws.roster) ? ws.roster : [];
  if (!rows.length) return null;                  // no roster recorded: nothing to show
  const isDone = (r) => spec.done.includes(r.stage);
  const landed = landedRows(weeks, selected, spec.key, isDone);
  // With nothing to diff against, the tile's own number is the whole answer, so
  // a workstream with nothing finished yet carries no strip at all.
  if (!landed) {
    const done = rows.filter(isDone);
    return done.length ? capped('pieces', 'Done in total', done.map(toChip)) : null;
  }
  // A week that moved nothing has to say it out loud — silence reads as "not
  // measured".
  return landed.length
    ? capped('pieces', 'Done this week', [...landed].sort((a, b) => a.name.localeCompare(b.name)).map(toChip))
    : { kind: 'pieces', label: 'Nothing new this week', items: [], rest: [], more: 0 };
}

// ── a box with no number ────────────────────────────────────────────────────
// A degraded box has to explain its em dash or it reads as a broken page. What it
// must not do is repeat the collector's `reason`: those are written for whoever
// has to fix the pipeline, and they carry the internal marker the tickets refresh
// writes (NEEDS-LINEAR-REFRESH), the JSON field that went missing
// (`summary.json has no status block`) and the commands to re-run (`npm run fetch
// && npm run build`). An internal field name and a process explanation — the two
// things this page was stripped of everywhere else, sitting on the one box that is
// dark in the week the site is serving right now.
//
// So the box says the only part this reader can use: the number is MISSING, not
// zero. The collector's sentence is not lost — every snapshot stores it verbatim
// in weekly/data/weeks.json, which is committed, where whoever can act on it is
// already looking. The same trade as the pieces-tester caveat, which moved to
// README.md rather than being deleted.
//
// Phrased on RENDER rather than at snapshot time, so the weeks already in the
// archive read clean too — as with the NOT_AN_ASK filter above. Which is also why
// there is no per-workstream wording: the tile's own heading already names what is
// missing, and a second copy of that name is the filler this page has none of.
const NOT_MEASURED = 'not measured this week';

// ── the note line ───────────────────────────────────────────────────────────
// One sentence of prose under a tile's number: the "what actually happened"
// that no derived count can say. Curated per week in weekly/data/notes.json —
// display layer, never the archive, so a note can be written or fixed after
// the week is sealed — and passed in by the caller because this module does no
// I/O. A tile with no curated note falls back to whatever its spec derives
// (today only piece testing derives one), and to nothing at all.
//
// Collapsed to one line before it renders: the note shares the page's height
// budget, and a pasted paragraph would spend it.
const curatedNote = (v) =>
  (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null);

// ── what the week before did ────────────────────────────────────────────────
// In the same terms as this week's half of the pill (see `running` above
// TILES): a running total's previous change, a weekly count's previous count.
// Null when the archive does not hold the literal previous ISO week, for the
// reason deltaFor gives: a hole must not pass for one week's work. A running
// total needs the week before THAT one too, and deltaFor checks it.
function priorFor(weeks, selected, path, running, spec) {
  const before = weeks.find((w) => w.week === previousWeekId(selected.week));
  if (!before) return null;
  return running ? deltaOf(spec, weeks, before.week, path) : pick(before, path);
}

// deltaFor, unless the tile can compare the two weeks more closely (`spec.delta`,
// today only the QA sweeps). Asked only where deltaFor found both weeks, so the
// gap guard holds for it too; its null falls back to the plain difference.
function deltaOf(spec, weeks, weekId, path) {
  const plain = deltaFor(weeks, weekId, path);
  if (plain === null || !spec.delta) return plain;
  const at = weeks.findIndex((w) => w.week === weekId);
  const key = spec.ws ?? spec.key;
  return spec.delta(weeks[at][key], weeks[at - 1][key]) ?? plain;
}

// `opts.today` is accepted for caller symmetry with snapshot.mjs but deliberately
// unused: the newest entry in the archive already is the newest complete week,
// and reading a clock here would break purity.
export function buildView(archive, { weekId, notes } = {}) {
  const weeks = archive?.weeks ?? [];
  if (!weeks.length) return { empty: true, weeks: [] };

  // Resolve the selection FIRST, then only ever use `selected.week` downstream.
  // `deltaFor` → `previousWeekId` throws on a week id that is not `YYYY-Wnn`, so
  // an unknown or malformed caller-supplied id must never reach it.
  const selected = weeks.find((w) => w.week === weekId) ?? weeks.at(-1);
  const list = weeks.map((w) => w.week).reverse();

  const tiles = TILES.filter((spec) => !spec.when || spec.when(selected[spec.ws ?? spec.key])).map((spec) => {
    // `ws` defaults to `key` and differs only where two tiles read one
    // collector: PRs merged and Reviews given are both `shipping`, because they
    // come from one file, one freshness gate and one roster. Splitting them
    // into two collectors to satisfy a naming convention would have duplicated
    // all three.
    const ws = selected[spec.ws ?? spec.key];
    if (ws?.status !== 'ok' || spec.measured?.(ws) === false) {
      // No strip on a degraded tile: that the number is missing is the only honest
      // content it has, and a stale list beside it would read as this week's work.
      // A workstream absent from the snapshot altogether lands here too — there is
      // nothing to distinguish for this reader between "not collected" and
      // "collected and failed".
      return { key: spec.key, title: spec.title, wide: spec.wide === true,
               status: 'no-data', reason: NOT_MEASURED,
               value: null, delta: null, running: false, prior: null,
               inReview: null, reviewSplit: null, unit: '', strip: null, perPerson: '',
               targets: null, note: '', actions: null, links: null };
    }
    // Resolved per week when the spec asks (pathFor), so value and delta always
    // share one metric — see the piece-testing entry in TILES.
    const path = spec.pathFor ? spec.pathFor(ws) : spec.path;
    const running = typeof spec.running === 'function' ? spec.running(ws) : spec.running === true;
    // The lead's targets when the week set any; else the tile's own rows
    // (today only the QA sweeps build them, from the assignment).
    const targets = targetsFor(spec, weeks, selected) ?? spec.rows?.(ws) ?? null;
    return {
      key: spec.key, title: spec.title, wide: spec.wide === true, status: 'ok', reason: '',
      value: pick(selected, path),
      delta: deltaOf(spec, weeks, selected.week, path),
      running,
      prior: priorFor(weeks, selected, path, running, spec),
      // `pick` is what keeps a real 0 apart from a count the snapshot never
      // took: it yields the number when there is one and null otherwise, so a
      // week written before a collector recorded its queue reports no queue
      // rather than an empty one. Whether a 0 draws is the template's call.
      inReview: spec.review ? pick(selected, spec.review) : null,
      reviewSplit: spec.done ? reviewSplit(spec, ws, pick(selected, spec.review)) : null,
      unit: spec.unit(ws),
      strip: spec.strip?.(ws, spec, weeks, selected) ?? null,
      perPerson: targets ? '' : (spec.perPerson?.(ws) ?? ''),
      // The lead's per-person targets for this tile, from the week's own
      // snapshot (weekly/lib/targets.mjs). They replace the tickets tile's name
      // line rather than repeating it: the rows plus their "also" line are
      // checked to add up to the same total, so every ticket closed stays in
      // view. A zero with no target behind it is not listed.
      targets,
      note: curatedNote(notes?.[selected.week]?.[spec.key]) ?? spec.note?.(ws, selected) ?? '',
      // On every tile so the shape never varies; only AI actions fills it.
      actions: spec.actions?.(ws) ?? null,
      // Links under the headline — the sweeps' projects in Linear. Every tile
      // carries the field; only the QA sweeps fill it.
      links: spec.links?.(ws) ?? null,
    };
  });

  const weekNo = Number(selected.week.split('-W')[1]);

  return {
    // `start`/`end` are the counting window itself, published in
    // dist/weekly/summary.json for machine readers. The page shows `range`
    // instead, which is lossy on purpose — no year, no ISO dates.
    week: selected.week, start: selected.start, end: selected.end, builtAt: selected.builtAt,
    title: `Pieces Team · Week ${weekNo}`,
    range: rangeOf(selected.start, selected.end),
    weeks: list,
    tiles,
    // Said once, in the caption, rather than stamped on all four tiles.
    noPriorWeek: tiles.every((tile) => tile.delta === null && tile.prior === null),
    decisions: (selected.decisions ?? []).filter(isAsk),
  };
}
