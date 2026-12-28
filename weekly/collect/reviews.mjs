// weekly/collect/reviews.mjs
// PRs each person reviewed inside the week, from github.json's dated review
// events ({d, p, n}: UTC day, person, PR number). One PR counts once per person
// however many times they reviewed it that week.
//
// Until 2026-12-28 this read a Monday-to-Sunday bucket dated by the PR's last
// UPDATE, so any later push or comment counted an old review again. A file
// without `events` throws, and the caller reports the week as not measured.
import { PEOPLE } from './people.mjs';

export function reviewsInWindow(github, { start, end }) {
  if (github?.reviews?.failed) throw new Error(`the review fetch failed (${github.reviews.failed})`);
  const events = github?.reviews?.events;
  if (!Array.isArray(events)) throw new Error('github.json has no `reviews.events` array');
  return Object.fromEntries(PEOPLE.map((p) => [p,
    new Set(events.filter((e) => e.p === p && e.d >= start && e.d <= end).map((e) => e.n)).size]));
}

// The same, or null when reviews were not measured: a failed review fetch costs the
// reviews tile, never the PRs and tickets collected beside it.
export function reviewsOrNull(github, window) {
  try { return reviewsInWindow(github, window); } catch (err) {
    console.warn(`⚠ reviews not measured: ${err.message}`);
    return null;
  }
}
