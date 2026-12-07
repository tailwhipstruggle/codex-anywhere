// MVP smoke: drive the connector's own CodexDesktopClient against the
// live Desktop app-tools pipe. Exercises fork discovery + the Codex
// Control Core frame codec (vendored) end to end. Read-only.
// Run: npx tsx scripts/smoke-desktop-core.ts <callerThreadId>
import { CodexDesktopClient } from '../src/connector/codex-desktop.js';

const caller = process.argv[2];
if (!caller) { console.error('usage: smoke-desktop-core.ts <callerThreadId>'); process.exit(2); }
const client = new CodexDesktopClient({ timeoutMs: 15_000 });
const threads = await client.listThreads({ callerThreadId: caller, limit: 5 });
console.log(`SMOKE list_threads: ${threads.length} threads`);
const projects = await client.listProjects(caller);
console.log(`SMOKE list_projects: ${projects.length} projects`);
process.exit(threads.length > 0 ? 0 : 1);
