# Codex Control Core

The shared Codex control layer: dependency-free Node (ESM) clients for
the three transports that can drive a local Codex install —

- **App-tools pipe** (`src/pipe-client.mjs`) — length-prefixed JSON-RPC
  over the Windows named pipes exposed by the Codex Desktop backend;
  discovery probes `tools/list` and accepts only a host exposing
  `codex_app` thread tools.
- **Shared app-server WebSocket** (`src/ws-client.mjs`) — a hand-rolled
  RFC 6455 client (Node's global WebSocket cannot set the Authorization
  header) plus the capability-token handshake and `initialize` flow for
  a stock `codex app-server` endpoint, including the
  `expectedTurnId`-guarded turn operations the protocol supports.
- **Rollout files** (`src/rollout.mjs`) — read-only discovery and
  summarization of a thread's on-disk rollout JSONL under
  `~/.codex/sessions`.

Protocol only — no product policy. Callers supply their own caller
identity, guardrails, and credential locations.

**Consumers:** Codex MCP Bridge (vendors these modules
under `src/helper/core/`) and the Codex Anywhere GUI (its connector's
pipe frame codec runs on this core since v0.2.0; its discovery and
shared-server transport remain fork-side for now — see the fork's
`vendor/codex-control-core/README.md`).

**Status:** Extracted from the verified Codex MCP Bridge helper on
2026-12-07. Zero
dependencies, no build step. TypeScript declarations ship beside every
module. Unit tests: `npm test`.

## Changelog

- **0.2.1** (2026-12-07) — declarations renamed `.d.ts` → `.d.mts` so
  NodeNext-resolution TypeScript consumers (the Anywhere connector)
  resolve them beside the `.mjs` modules.
- **0.2.0** (2026-12-07) — `FrameReader` + `encodeFrame` exported (the
  fork's `NativeFrameReader` ported back; `PipeClient` now parses
  through it). `connectAppServer` accepts `onNotification` /
  `onServerRequest` hooks and `WsClient` gains `respond` /
  `respondError` for answering server→client requests (approvals).
  TypeScript declarations for all modules. Unit tests added.
- **0.1.0** (2026-12-07) — initial extraction from the bridge helper.

## Layout

- `src/pipe-client.mjs` — `PipeClient`, `FrameReader`, `encodeFrame`, `discoverAppToolsPipe`, `callToolRaw`, `parsePayload`
- `src/ws-client.mjs` — `WsClient`, `connectAppServer`
- `src/rollout.mjs` — `findRollout`, `rolloutSummary`, `textOf`
- `src/index.mjs` — public surface
- `tests/` — frame codec and rollout fixture tests (`node --test`)
