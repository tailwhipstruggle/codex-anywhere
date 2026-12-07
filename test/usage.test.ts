import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { normalizeAccountUsage } from '../src/connector/account-usage.js';
import { ApiCostsReader } from '../src/connector/api-costs.js';
import { readRolloutTokenTotals } from '../src/connector/rollout-tail.js';

test('account usage reports quota windows and excludes account identity details', () => {
  const usage = normalizeAccountUsage({ account: { type:'chatgpt', planType:'prolite', email:'private@example.com' } }, {
    rateLimits:{ limitId:'codex', primary:{ usedPercent:99 } },
    rateLimitsByLimitId:{ codex:{ limitId:'codex', primary:{ usedPercent:87, windowDurationMins:10080, resetsAt:1796022739 },
      secondary:null, credits:{hasCredits:true, unlimited:false, balance:'9.50'} } },
  }, 123);
  assert.deepEqual(usage, { account:{type:'chatgpt',plan:'prolite'}, capturedAt:123,
    limits:[{id:'codex', name:'Codex', windows:[{usedPercent:87,minutes:10080,resetsAt:1796022739000}]}],
    credits:{unlimited:false,balance:'9.50'} });
});

test('chat token totals come from the latest complete accounting record', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'anywhere-chat-usage-'));
  const path = join(directory, 'rollout.jsonl');
  const event = (total: number) => JSON.stringify({ type:'event_msg',payload:{ type:'token_count',info:{
    model_context_window:1000, total_token_usage:{total_tokens:total,input_tokens:total-50,cached_input_tokens:12,output_tokens:50,reasoning_output_tokens:14},
    last_token_usage:{total_tokens:73},
  } } });
  try {
    await writeFile(path, `${event(90)}\n${event(190)}\n{"type":"event_msg"`);
    assert.deepEqual(await readRolloutTokenTotals(path), {
      total:190,input:140,cachedInput:12,output:50,reasoningOutput:14,context:73,contextWindow:1000,
    });
  } finally { await unlink(path); await rmdir(directory); }
});

test('billed API spend scopes the query and sums UTC periods across cursors', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'anywhere-api-costs-'));
  const keyFile = join(directory, 'test-admin-key');
  const key = 'test-admin-fixture-only';
  const now = Date.UTC(2026,10,3,15);
  const bucket = (month: number, day: number, value: number) => ({ start_time:Date.UTC(2026,month,day)/1000,
    results:[{amount:{currency:'usd',value}}] });
  const requests: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.openai.com');
    assert.equal(url.searchParams.get('project_ids[]'), 'proj_example');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${key}`);
    requests.push(url.toString());
    return Response.json(url.searchParams.has('page')
      ? { data:[bucket(10,3,2)],has_more:false }
      : { data:[bucket(9,29,3),bucket(10,1,5)],has_more:true,next_page:'second' });
  };
  try {
    await writeFile(keyFile, key);
    const reader = new ApiCostsReader({keyFile,projectId:'proj_example'}, transport, () => now);
    assert.deepEqual(await reader.read(), {
      status:'ready',scope:'project',capturedAt:now,amounts:[{currency:'USD',today:2,sevenDays:10,monthToDate:7}],
    });
    await reader.read();
    assert.equal(requests.length, 2);
    assert.deepEqual(await new ApiCostsReader().read(), { status:'not-configured' });
  } finally { await unlink(keyFile); await rmdir(directory); }
});
