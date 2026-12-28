#!/usr/bin/env node
// Every merged "ui improvement" PR, and the piece it was for → data/ui-prs.json.
//
// Why: some of those pieces have nothing to group. A step with one field gets no
// propertyGroups and no Advanced section, so the piece never shows the signal the build
// looks for and the work counted for nobody (36 PRs by 2026-12-28; Ibrahim: "there is
// nothing to improve"). ui-improvements/build.mjs counts such a piece as done when its
// PR is here AND its biggest form is small. A big form with no groups stays not done.
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { uiPrsByPiece } from '../lib/ui-prs.mjs';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '../data/ui-prs.json');
const QUERY = `query($q:String!,$after:String){search(type:ISSUE,first:50,after:$after,query:$q){
  issueCount pageInfo{hasNextPage endCursor}
  nodes{... on PullRequest{number title mergedAt baseRefName author{login}}}}}`;
const q = 'repo:activepieces/activepieces is:pr is:merged "ui improvement" in:title';

function page(after) {
  const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `q=${q}`, ...(after ? ['-f', `after=${after}`] : [])];
  for (let attempt = 1; ; attempt += 1) {
    try { return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })).data.search; } catch (e) {
      if (attempt === 3) throw e;
      execFileSync('sleep', [String(attempt * 3)]);
    }
  }
}

const prs = [];
let total = 0;
for (let after = null; ;) {
  const s = page(after);
  total = s.issueCount;
  prs.push(...s.nodes);
  if (!s.pageInfo.hasNextPage) break;
  after = s.pageInfo.endCursor;
}
if (total > 1000 || prs.length < total) throw new Error(`got ${prs.length} of ${total} "ui improvement" PRs — GitHub search stops at 1000, split the query`);
const pieces = uiPrsByPiece(prs);
writeFileSync(OUT, `${JSON.stringify(pieces, null, 1)}\n`);
console.log(`✓ ${prs.length} merged "ui improvement" PRs → ${Object.keys(pieces).length} pieces → data/ui-prs.json`);
