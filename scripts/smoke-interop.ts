// MVP interop: this fork's SharedAppServerControls (unmodified product
// code) starts and steers a turn on the shared app-server, on a thread
// created by the Codex MCP Bridge. The bridge verifies the result
// independently. Use a disposable bridge thread after its first completed turn.
// Run: npx tsx scripts/smoke-interop.ts <threadId> <tokenFile>
import { SharedAppServerControls } from '../src/connector/shared-app-server-controls.js';

const [threadId, tokenFile] = process.argv.slice(2);
if (!threadId || !tokenFile) { console.error('usage: smoke-interop.ts <threadId> <tokenFile>'); process.exit(2); }
const controls = new SharedAppServerControls({ url: 'ws://127.0.0.1:39177', tokenFile, managedThreadId: threadId });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

try {
  if ((await controls.read(threadId))?.status !== 'idle') throw new Error('The test thread must be idle.');
  await controls.sendMessage(threadId, 'Count from 1 to 40, one number per line, pausing to think carefully between each number.');
  let turnId: string | null = null;
  for (let i = 0; i < 30; i++) {
    const state = await controls.read(threadId);
    if (state?.status === 'active' && state.turnId) { turnId = state.turnId; break; }
    await sleep(500);
  }
  if (!turnId) throw new Error('The test turn did not become active.');
  await controls.sendMessage(threadId, 'Stop counting. Reply with exactly: FORK-STEER-OK', undefined, turnId);
  for (let i = 0; i < 90; i++) {
    if ((await controls.read(threadId))?.status === 'idle') { console.log('Test thread returned to idle after steer.'); break; }
    if (i === 89) throw new Error('The test thread did not become idle.');
    await sleep(1000);
  }
} finally {
  controls.close();
}
