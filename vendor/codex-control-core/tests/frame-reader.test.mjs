// FrameReader / encodeFrame unit tests: chunk-split round-trips,
// multiple frames per chunk, and header validation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameReader, encodeFrame, MAX_FRAME_BYTES } from '../src/pipe-client.mjs';

function collect() {
  const bodies = [];
  const reader = new FrameReader();
  return { reader, bodies, consume: (b) => { bodies.push(Buffer.from(b)); return true; } };
}

test('round-trip: two frames fed byte by byte', () => {
  const { reader, bodies, consume } = collect();
  const f1 = encodeFrame({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const f2 = encodeFrame({ jsonrpc: '2.0', id: 2, result: { ok: true } });
  const all = Buffer.concat([f1, f2]);
  for (let i = 0; i < all.length; i++) reader.push(all.subarray(i, i + 1), consume);
  assert.equal(bodies.length, 2);
  assert.equal(JSON.parse(bodies[0].toString('utf8')).method, 'tools/list');
  assert.equal(JSON.parse(bodies[1].toString('utf8')).result.ok, true);
});

test('round-trip: both frames in one chunk, split mid-body', () => {
  const { reader, bodies, consume } = collect();
  const f1 = encodeFrame({ a: 'x'.repeat(100) });
  const f2 = encodeFrame({ b: 2 });
  const all = Buffer.concat([f1, f2]);
  const cut = f1.length - 3;
  reader.push(all.subarray(0, cut), consume);
  assert.equal(bodies.length, 0);
  reader.push(all.subarray(cut), consume);
  assert.equal(bodies.length, 2);
});

test('zero length header throws invalid frame size', () => {
  const { reader, consume } = collect();
  const bad = Buffer.alloc(4); bad.writeUInt32LE(0, 0);
  assert.throws(() => reader.push(bad, consume), /invalid frame size/);
});

test('oversize length header throws before allocation', () => {
  const { reader, consume } = collect();
  const bad = Buffer.alloc(4); bad.writeUInt32LE(MAX_FRAME_BYTES + 1, 0);
  assert.throws(() => reader.push(bad, consume), /invalid frame size/);
});

test('encodeFrame rejects oversize payloads', () => {
  assert.throws(() => encodeFrame({ big: 'x'.repeat(MAX_FRAME_BYTES) }), /request_too_large/);
});

test('consume returning false stops mid-chunk', () => {
  const bodies = [];
  const reader = new FrameReader();
  const all = Buffer.concat([encodeFrame({ n: 1 }), encodeFrame({ n: 2 })]);
  reader.push(all, (b) => { bodies.push(b); return false; });
  assert.equal(bodies.length, 1);
});
