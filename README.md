<p align="center">
  <img src="docs/images/cover.svg" alt="Antipode Studio — Arrange it. Play it live." width="100%">
</p>

<h3 align="center">A local music studio and live mixer for macOS.</h3>

<p align="center">
  Build a track from <a href="https://github.com/mchl-schrdng/antipode-audio">Antipode Audio</a> recipes and WAVs. Play its parts live and record the performance.<br>
  <strong>24 tracks · 8 faders · 48 kHz stereo</strong>
</p>

<p align="center">
  <a href="https://github.com/mchl-schrdng/antipode-studio/actions/workflows/check.yml"><img src="https://github.com/mchl-schrdng/antipode-studio/actions/workflows/check.yml/badge.svg?branch=main" alt="CI — Linux &amp; macOS"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0f172a?style=flat-square" alt="Apache-2.0 License"></a>
  <a href="docs/guide.md#launch-control-xl-3"><img src="https://img.shields.io/badge/MIDI-Launch%20Control%20XL%203-0f172a?style=flat-square" alt="MIDI — Launch Control XL 3"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/python-3.11%20%7C%203.12-2563eb?style=flat-square" alt="Python 3.11 | 3.12"></a>
  <a href="https://antipode.quest"><img src="https://img.shields.io/badge/listening%20room-antipode.quest-10b981?style=flat-square" alt="Listening Room"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#first-take">First take</a> ·
  <a href="docs/guide.md">User guide</a> ·
  <a href="docs/guide.md#launch-control-xl-3">MIDI</a> ·
  <a href="docs/guide.md#wiim">WiiM</a> ·
  <a href="#agent-setup">MCP</a>
</p>

| Studio · Arrangement | Live · Focus |
| --- | --- |
| [![Timeline with eight tracks, a gold pan curve and editable reverb automation](docs/images/studio.png)](docs/images/studio.png) | [![Live mixer with eight faders and 24 controls focused on the Metal track](docs/images/live.png)](docs/images/live.png) |
| Follow the gold curves to see what’s in the sound. Edit the mint curves to change the mix. | Put all 24 knobs on one sound while the eight faders keep controlling the mix. |

## Quick start

You need Git, Python 3.11 or 3.12 and a browser with Web Audio on macOS.

```sh
git clone https://github.com/mchl-schrdng/antipode-studio.git
cd antipode-studio
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
"./Launch Antipode Studio.command"
```

Open [the local Studio](http://127.0.0.1:4318) if the browser stays closed. On Linux, start the server directly with `.venv/bin/python -B studio.py --open` and use a browser with Web MIDI for controller support. When no projects are saved, Studio creates **Low Tide**, a four-track demo. The screenshots show an eight-track variation of that demo.

## First take

1. Press **Play**. Click **Pad** to open **Inspector** and see its layers, panning and effects.
2. Click **Live** at the top left. Studio saves the arrangement and opens **Song** with playback stopped.
3. Click a quarter of the way along the waveform to reach bar 3. Choose **2 bars**, press **Loop** and start playback. Click **Glass** to focus the knobs on that track. Turn up **Space**, then **Dub**. Press **Release** to let the song continue.
4. Press **Record** to start a take. When you’re done, press **Finish**, stop playback and download the WAV from **Takes**. Return to **Studio** to pick up the arrangement where you left it.

Live keeps its mix separate from the arrangement. Use **Organize** to route tracks to eight groups, or switch banks to reach individual tracks. For short passages with quantized transitions, stop playback and choose **Scenes**.

Select a channel in **Focus** to play Cloud, Morph, Rift, Gong, Spectre and Warp in Song or Scenes. On the Launch Control XL 3, the six [colour-coded knobs](docs/guide.md#launch-control-xl-3) keep the same positions across both modes.

Use **Camera preview** beside Help to check your framing. The camera stays off until you click it. Live records only the stereo mix.

A keyboard and mouse are enough. The **Launch Control XL 3** is optional. For timing-sensitive playing, monitor locally. Streaming to a **WiiM** adds a few seconds of delay.

## Where the music lives

| Data | Default location |
| --- | --- |
| Project files and inline recipes | `~/.antipode/studio/projects` · `ANTIPODE_STUDIO_PROJECTS` |
| WAVs and saved recipes | `~/.antipode/audio` · `ANTIPODE_WORKSPACE` |
| Live settings and takes | Browser storage for the Studio address |

Back up both folders. Projects reference WAVs by relative path. Download important takes before clearing browser data. **Organize → Export** saves the routing and knob assignments as JSON.

## Agent setup

To let a Codex agent work on the same local projects, run this from the repository root after installation.

```sh
codex mcp add antipode-studio -- "$PWD/Launch Antipode Studio.command" --mcp
```

[Studio MCP](studio_mcp.py) reads and edits versioned arrangements. [Antipode Audio](https://github.com/mchl-schrdng/antipode-audio) handles sound synthesis, processing and analysis. If you already use the Antipode Audio plugin, keep it and check that both servers use the same audio workspace. Otherwise, register the engine installed with Studio.

```sh
codex mcp add antipode -- "$PWD/.venv/bin/antipode-mcp" --workspace "$HOME/.antipode/audio"
```

If you registered Studio before the launcher was renamed, update the command in your MCP client to the new path and reconnect. See [the guide](docs/guide.md#working-with-an-agent) for a first session.

## Development

The [Python server](studio.py) serves the [Studio](web/app.js) and [Live](web/live/studio.mjs) directly. Node.js 24 runs the JavaScript tests. Install FFmpeg with `libmp3lame` and `ffprobe` for the WiiM stream check.

```sh
.venv/bin/python -m unittest discover -s tests -v
node --test tests/test_*.mjs
```

The [check workflow](https://github.com/mchl-schrdng/antipode-studio/actions/workflows/check.yml) tests the server on Linux with Python 3.11 and 3.12 and on macOS with Python 3.12. A separate Node.js 24 job checks the browser code for Studio and Live. The tests use simulated MIDI input and a local WiiM receiver. See the [user guide](docs/guide.md) for recording limits, keyboard shortcuts and controller setup.

---

[Antipode Audio](https://github.com/mchl-schrdng/antipode-audio) · [Listening room](https://antipode.quest) · [Security](SECURITY.md) · [Apache-2.0](LICENSE) · [Notices](NOTICE) · [Space Grotesk license](web/assets/SPACE-GROTESK-LICENSE.txt)
