// The per-piece half of fetch-cloud.sh is one single-quoted `sh -c '…'` string. An
// apostrophe in a comment ends it early, `bash -n` stays happy, and every piece fails at
// run time (2026-12-28, caught before a Saturday run). So parse the inner script too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

test('the script inside fetch-cloud.sh parses on its own', () => {
  const src = readFileSync(new URL('../scripts/fetch-cloud.sh', import.meta.url), 'utf8');
  const inner = /sh -c '([^']*)'/.exec(src)?.[1];
  assert.ok(inner, "found the sh -c '…' block");
  const { status, stderr } = spawnSync('sh', ['-n', '-c', inner], { encoding: 'utf8' });
  assert.equal(status, 0, stderr);
});
