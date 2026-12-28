// The team, in one place.
//
// It lived in two files as a two-name literal, and on 2026-09-19 both were two
// names out of date: Odai had 24 merged PRs in the dashboard's own window and
// Talal 7, a fifth of the team's output, and neither appeared anywhere on the
// page. Nobody had lied about it -- adding a person meant editing a literal in
// this repo AND two in the internal dashboard, and a change nobody can make in
// one place is a change nobody makes.
//
// These are the `key`s the internal dashboard's refresh writes into
// linear.json and github.json, NOT GitHub handles and not Linear display
// names. The mapping to those lives where each is fetched:
// dashboard/pull-github.mjs (PEOPLE[].gh), dashboard/refresh-linear.sh (the
// assignee ids in the prompt), and — since 2026-11-08 — dashboard/refresh-qa.sh
// (the same ids, plus PEOPLE_KEYS) and dashboard/validate-qa.mjs (its default
// roster). All of those and this one have to name the same people; the internal
// build validates every event row against its own roster, which is the guard
// that catches a half-done change. For the QA file the guard is this way round:
// a person added here but not there arrives as "other" and earns no row; a
// person added there but not here makes the QA collector refuse the file.
export const PEOPLE = ['kishan', 'sanket', 'odai', 'talal'];

export const zeroed = () => Object.fromEntries(PEOPLE.map((p) => [p, 0]));

// Sum a per-person map over the roster, ignoring keys the roster does not
// name. A data file written before someone joined simply contributes nothing
// for them, which is the truth: they were not being counted yet.
export const sumOverPeople = (byPerson) =>
  PEOPLE.reduce((sum, p) => sum + (Number(byPerson?.[p]) || 0), 0);

// `kishan` -> `Kishan`. The per-person line is the one place a reader sees
// these keys, and a lowercase name reads like a database column.
export const displayName = (key) => key.charAt(0).toUpperCase() + key.slice(1);

// Each person's GitHub login, keyed like PEOPLE. The same handles the internal
// dashboard's pull-github.mjs uses (PEOPLE[].gh) — the weekly targets credit a
// piece to the AUTHOR of the PR that shipped it, and the archive stores that
// login as a fact, so this is where a login becomes a person. Never an
// assignee: assignees and `git -S` both credit the wrong person.
export const GITHUB = {
  kishan: 'kishanprmr',
  sanket: 'sanket-a11y',
  odai: 'OdaiAhmed99',
  talal: 'Talaljaber',
};

// The company's own logins beside the team's. Used only to tell our open PRs from the
// community's in a review queue, never for credit.
const COMPANY = ['ibrahim-abuznaid', 'AhmadTash'];
export const isTeamLogin = (login) => personOf(login) !== null
  || COMPANY.some((c) => c.toLowerCase() === String(login).toLowerCase());

// GitHub treats logins case-insensitively and so do its APIs' answers, so a
// login is matched the same way. Null for anyone off the team — the caller
// decides whether that is "others" or "not credited".
export function personOf(login) {
  if (typeof login !== 'string' || !login) return null;
  const want = login.toLowerCase();
  return PEOPLE.find((p) => GITHUB[p]?.toLowerCase() === want) ?? null;
}
