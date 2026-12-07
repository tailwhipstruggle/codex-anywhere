# Vendored: Codex Control Core

- **What:** `codex-control-core` v0.2.1 — the shared Codex control layer
  (app-tools pipe codec/client, shared app-server WebSocket client,
  rollout reader). Zero dependencies, ESM, TypeScript declarations
  included.
- **Source of truth:** the `codex-control-core` repository
  at version 0.2.1. This directory is a copy.
- **Refresh:** copy `src/`, `tests/`, `package.json`, `README.md`,
  `LICENSE` from the source repo over this directory.
- **Used by Codex Anywhere:**
  - `src/connector/native-frame-reader.ts` re-exports the core
    `FrameReader` as `NativeFrameReader` (the core class is a port of
    the reader that originated in this repo).
  - `src/connector/desktop-native-pipe.ts` frames requests with the
    core `encodeFrame` and takes `MAX_FRAME_BYTES` from the core.
- **Not yet migrated (deliberate):** pipe *discovery* in
  `codex-desktop.ts` and the shared-app-server *transport* in
  `shared-app-server-controls.ts` still use this repo's own
  implementations — both files carry in-flight work, and the core's
  v0.2.1 hooks (`onServerRequest`, `respond`) were added so the
  transport migration can happen without core changes when that work
  resumes.
