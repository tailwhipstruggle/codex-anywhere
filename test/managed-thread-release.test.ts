import assert from 'node:assert/strict';
import test from 'node:test';
import { SharedAppServerControls } from '../src/connector/shared-app-server-controls.js';

function fixture(status = 'idle') {
  const threadId = 'managed';
  const controls = new SharedAppServerControls({ url: 'ws://127.0.0.1:4500', tokenFile: 'unused', managedThreadId: threadId });
  const calls: string[] = [];
  const thread = { id: threadId, status: { type: status } };
  let failure = '';
  const backend = controls as unknown as {
    call(method: string): Promise<unknown>;
    connect(): Promise<void>;
    prune(): Promise<void>;
    subscriptions: Map<string, { ready: Promise<unknown>; touched: number }>;
  };
  backend.connect = async () => {};
  backend.call = async (method) => {
    calls.push(method);
    if (method === failure) throw new Error('shared_app_server_disconnected');
    if (method === 'thread/loaded/list') return { data: [] };
    return { thread };
  };
  backend.subscriptions.set(threadId, { ready: Promise.resolve({ thread }), touched: Date.now() - 360_000 });
  return { controls, backend, calls, threadId, setFailure: (method: string) => { failure = method; } };
}

test('managed check-in leaves an active writer alone', async () => {
  const { backend, calls } = fixture('active');
  await backend.prune();
  assert.deepEqual(calls, ['thread/read']);
});

test('managed check-in still restores visibility when verification disconnects', async () => {
  const { backend, controls, calls, threadId, setFailure } = fixture();
  setFailure('thread/loaded/list');
  await backend.prune();
  assert.deepEqual(calls, ['thread/read', 'thread/archive', 'thread/loaded/list', 'thread/unarchive']);
  calls.length = 0;
  setFailure('');
  await controls.read(threadId);
  assert.deepEqual(calls, ['thread/loaded/list', 'thread/read', 'thread/resume']);
});

test('a failed unarchive is retried before another interface request resumes the managed chat', async () => {
  const { backend, controls, calls, threadId, setFailure } = fixture();
  setFailure('thread/unarchive');
  await backend.prune();
  assert.deepEqual(calls, ['thread/read', 'thread/archive', 'thread/loaded/list', 'thread/unarchive']);
  calls.length = 0;
  setFailure('');
  await controls.read(threadId);
  assert.deepEqual(calls, ['thread/unarchive', 'thread/loaded/list', 'thread/read', 'thread/resume']);
});
