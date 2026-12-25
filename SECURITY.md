# Security and privacy

Antipode Studio is a local music studio and optional stdio MCP server, not a
public network service. No telemetry, analytics, or cloud audio API is configured
by this project. Installing dependencies needs network access; once installed,
Studio operates offline. If you connect an AI coding agent via `studio_mcp.py`,
your host agent has its own data and network policies and may send prompts,
arrangements, and tool results to its provider.

## Local server and filesystem boundaries

- **Loopback HTTP server (`studio.py`)**: Binds strictly to `127.0.0.1`,
  validates exact `Host` and `Origin` headers (returning HTTP 403 on mismatch),
  and sends `Content-Security-Policy`, `X-Content-Type-Options: nosniff`,
  `Cross-Origin-Resource-Policy: same-origin`, and `Cache-Control: no-store`.
- **Workspace confinement**: Studio validates project IDs and relative paths,
  rejects symlinks and enforces size and duration limits (64 MiB WAV, 64 KiB recipe,
  1 MiB project or provenance record, 24 MiB legacy Live bank). Scene matrices
  allow 40 individually verified clips of up to 4 MiB each, with at most
  20 seconds of stereo audio per clip. Project saves use a
  cross-process file lock and atomic replacement. For older sounds directly in
  `~/.antipode/audio/`, Studio can also read a matching recipe in
  `~/.antipode/` when no adjacent recipe is available. Custom audio workspaces
  do not use this fallback.
- **Optional CoreMIDI connection (`live_midi.py`)** — The main input is
  read-only. Selecting the XL 3 DAW port in Song or Scenes enables a fixed
  mode handshake on its paired USB endpoint. Once Mixer mode is confirmed,
  the active session can switch six fixed Focus LEDs on or off together
  (CC 30–35, from Morph through Warp).
  Studio requests standalone mode on disconnect or lease expiry. No presets
  are written. The local API accepts neither MIDI payloads nor output IDs.
  The native bridge runs in a short-lived subprocess over private pipes.
- **Optional WiiM streaming (`wiim_dlna.py`, `wiim_stream.py`)**: Only accepts
  private RFC-1918 IPv4 addresses on the local network and exposes a temporary
  single-receiver MP3 stream under a random capability URL restricted to the
  selected player's IP. Studio's web interface and project files remain
  loopback-only.
- **Optional Live camera preview**: Runs strictly on-device in the browser,
  never opens a microphone, and is excluded from recorded takes.

These checks are not an operating-system sandbox. Use project and audio
workspaces you control, not directories where untrusted local processes can swap
files or links during a request. Both `studio.py` and `studio_mcp.py` inherit
the permissions of the user who runs them. Do not expose `studio.py` behind an
untrusted network proxy or tunnel.

## Reporting a vulnerability

Report suspected vulnerabilities through
[GitHub private vulnerability reporting](https://github.com/mchl-schrdng/antipode-studio/security/advisories/new).
Avoid posting sensitive audio, local paths, credentials, or exploit details in a
public issue.
