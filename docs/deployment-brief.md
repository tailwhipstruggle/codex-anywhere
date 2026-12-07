# Deployment brief — one known-good self-hosted pattern

This fork can be deployed many ways; this brief records one
pattern that is known to work end to end, so a fresh operator can
reproduce it: a Windows host running the relay and connector as
user processes, fronted by a private-network HTTPS endpoint.

## Topology

```
phone / browser
  │  HTTPS (private network only, e.g. Tailscale Serve)
  ▼
relay  (127.0.0.1:3300) ── device registry, auth, message routing
  │  ws://127.0.0.1:3300/ws
  ▼
connector (desktop mode) ── Codex Desktop app-tools pipe
  │  ws://127.0.0.1:4519 (shared approval app-server)
  ▼
Codex Desktop + its shared app-server
```

Nothing listens on a public interface. The relay binds loopback;
the HTTPS front is provided by the private-network layer, which
also authenticates the network path.

## Private state directory

Keep all mutable state out of the checkout, in one private
directory (e.g. `%LOCALAPPDATA%\CodexAnywhere-<name>\`):

- `devices.json` (+ activity sidecar) — the device registry.
- `connector-identity.json` — the connector's device identity.
  **Contains a private key: never commit it, never copy it into
  the repo tree, restrict its ACL to the user.**
- `relay-token.dpapi` — the relay token, DPAPI-wrapped for the
  user. Note the consequence: processes running in a different
  logon session (e.g. a service session) cannot unwrap it; the
  relay must run in the user's interactive session.
- `approval-shared-runtime.json` + `.token` — the shared approval
  app-server's endpoint, process id, and capability token
  (ACL-restricted like any other token).

The launcher validates the shared server's listening PID against
the runtime file before starting; a mismatch means a stale or
foreign server is on the port and startup refuses rather than
attaching to the wrong process.

## Launcher shape

One script starts both processes with explicit environment:

- Relay: `HOST=127.0.0.1`, `PORT=3300`, token + registry paths
  pointed at the state directory.
- Connector: bridge URL `ws://127.0.0.1:3300/ws`, a stable device
  id and label, identity file in the state directory, desktop
  mode, an explicit allowed-roots list, and the shared-server
  trio (URL, token file, managed thread id) from the runtime file.
  Desktop projects on; network, full-access, and downloads off
  unless the operator deliberately enables them.

Start the pair detached (e.g. via WMI `Win32_Process.Create`) so
they survive the launching shell's teardown, and have the
launcher refuse to start if the relay port is already bound.

## The managed thread and the writer lock

The connector's keeper holds the configured managed thread on the
shared server so approvals and steering are instant. A held thread
is locked against other backends (Desktop included) — that is the
writer lock working as designed, not a fault. The keeper releases
the thread after an idle window (5 minutes in this deployment) via
archive → verify unloaded → unarchive, and reclaims it on demand.
If a thread ever appears stuck, check for its lock file under the
Codex home (`thread-writer-locks\`) and identify the holder before
touching anything; the check-in/check-out discipline is documented
in the bridge repo's `docs/COORDINATION.md`.

## Verify a deployment

- `GET /health` on the HTTPS endpoint returns `{"ok":true}`.
- The relay port is listening and the connector holds established
  connections to both the relay and the shared app-server.
- Open the managed chat, leave it idle, and confirm its writer
  lock disappears after the idle window and returns when the UI
  next touches the thread.
