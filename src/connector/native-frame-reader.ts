// The frame codec lives in Codex Control Core (vendored under
// vendor/codex-control-core) — one implementation shared by this
// connector and the Codex MCP Bridge. This module keeps the historical
// import path working. The core's FrameReader is the direct port of
// the reader that used to live here (same incremental parsing, same
// reject-the-length-before-allocating behavior).
export { FrameReader as NativeFrameReader } from '../../vendor/codex-control-core/src/pipe-client.mjs';
