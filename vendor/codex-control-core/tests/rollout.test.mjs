// rolloutSummary against a synthetic on-disk rollout fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const THREAD = '0192test-0000-4000-8000-0000000000aa';

// findRollout reads homedir(); point HOME (POSIX) and USERPROFILE
// (Windows) at the fixture before import — os.homedir() uses
// USERPROFILE on Windows and ignores HOME there.
const home = mkdtempSync(join(tmpdir(), 'core-rollout-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
const dir = join(home, '.codex', 'sessions', '2026', '12', '07');
mkdirSync(dir, { recursive: true });
const rows = [
  { timestamp: '2026-12-07T00:00:00Z', type: 'session_meta', payload: { id: THREAD, cwd: 'C:\\work', timestamp: '2026-12-07T00:00:00Z', originator: 'codex-mcp-bridge' } },
  { timestamp: '2026-12-07T00:00:01Z', type: 'turn_context', payload: {} },
  { timestamp: '2026-12-07T00:00:02Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello core' }] } },
  { timestamp: '2026-12-07T00:00:03Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi there' }] } },
];
writeFileSync(join(dir, `rollout-2026-12-07T00-00-00-${THREAD}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

const { rolloutSummary, findRollout } = await import('../src/rollout.mjs');

test('findRollout locates the fixture file', async () => {
  const p = await findRollout(THREAD);
  assert.ok(p && p.includes(THREAD));
});

test('rolloutSummary counts turns, roles, and texts', async () => {
  const s = await rolloutSummary(THREAD);
  assert.equal(s.found, true);
  assert.equal(s.parsed, true);
  assert.equal(s.turnContexts, 1);
  assert.equal(s.userMessages, 1);
  assert.equal(s.assistantMessages, 1);
  assert.equal(s.firstUserText, 'hello core');
  assert.equal(s.lastAssistantText, 'hi there');
  assert.equal(s.sessionMeta.originator, 'codex-mcp-bridge');
});

test('rolloutSummary reports a missing thread plainly', async () => {
  const s = await rolloutSummary('00000000-0000-4000-8000-000000000000');
  assert.deepEqual(s, { found: false });
});
