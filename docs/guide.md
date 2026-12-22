# Antipode Studio user guide

[Setup](../README.md#quick-start) · [Timeline](#read-the-timeline) · [Live](#play-live) · [MIDI](#launch-control-xl-3) · [WiiM](#wiim) · [MCP](#working-with-an-agent)

## First session

After [installation](../README.md#quick-start), open **Launch Antipode Studio.command**. The server listens on [127.0.0.1:4318](http://127.0.0.1:4318). To use another port, run `.venv/bin/python -B studio.py --port 4319 --open` from the repository root.

With an empty projects folder, Studio creates **Low Tide**. Press **Play**. Listen for **Glass** and **Pulse** at bar 3. Mute each in turn with **M** to hear how they fit together. Click **New** when you want a blank project.

## Arrange a song

Each project holds up to 24 tracks and 256 bars of 4/4 at 40–200 BPM. A song can end on any beat. For example, 8.5 bars gives you eight bars and two beats.

| Task | Action |
| --- | --- |
| Place a clip | Click an empty cell. Drag to move a clip or hold Option while dragging to copy it. |
| Repeat or remove | Select a clip. **Repeat** fills the next available positions. Backspace removes the selection. |
| Move a track | Drag the track handle, use the arrows in the inspector or press Option + ↑/↓. You can undo and redo a move. |
| Hear a part | **V** shows volume automation. **M** mutes and **S** solos. Leaving solo restores the previous mutes. |
| Compare curves | Choose **S**, **M** or **L** for track height. Pin two curves, then choose **Pinned**. Other views are **Selection**, **All** and **Collapsed**. |

## Read the timeline

Click a track name to open the inspector. **Gold dashes** show changes already rendered into the sound, such as a moving pan in an Antipode layer. **Mint lines** show Studio automation. Click a Studio curve label to edit it. The readout follows the playhead. A dash means that the curve has no value at that position.

Click the waveform or overview to seek. With the timeline or a track name focused, ←/→ moves one beat and Shift + ←/→ moves one bar.

**Sources** lists recipes and verified intermediate sources. Opening a source pauses the song. The source clock uses seconds within that recipe. Positions after time stretching are estimates. Use ←/→ to move by 0.1 seconds, or hold Shift to move by one second. Escape returns to the same song position.

### WAV provenance

Studio can read a local provenance record in `provenance/` under the projects folder. The filename is the SHA-256 digest of the UTF-8 relative WAV path followed by `.json`. The [provenance tests](../tests/test_sound_trace.py) show the version 1 format. Studio verifies the referenced files before showing their history. A matching recipe filename alone cannot establish provenance. VOID curves appear separately. Studio never infers an effect setting from the shape of the waveform.

## Create and shape sounds

**New sound** offers templates and individual synthesis voices. **Library** opens local sounds. **Antipode DSP** lets you edit a recipe or process a WAV.

| Tool | What to try |
| --- | --- |
| Recipe | Combine up to 16 layers. Set the duration, target peak and random seed, or edit the full JSON. |
| Layer | Choose a voice, note or frequency. Adjust pitch movement, timing, fades, level, pan and filters. Some voices also offer material, gesture and damping controls. |
| Recipe effects | Shape the source with filters, saturation, stereo delay and reverb. |
| Keyboard | Play a voice or WAV across octaves. **Assign** sets the active layer’s note. |
| Render | **Auto-preview** plays each edit. **Save WAV** writes the sound and its JSON recipe to the audio workspace. |
| Analysis | Check peak, RMS level, spectral centroid, channel balance and clipping. |
| WAV processing | Try **Dark velvet**, **Air & clarity** or **Halo ×8**. Adjust Paulstretch from 1× to 32×, FFT window, seed, filters, spectral tilt, gain, fades, normalization and reverse. |
| Compare | Use **Preview**. **Apply** saves a new WAV and switches the track to it. **+ Track** keeps the original track alongside the new one. |

Input WAVs can be up to 64 MiB and 300 seconds at 8–48 kHz. Keep stretched output within 300 seconds. Recipes can run for up to 30 seconds. A recipe can use up to 64 KiB and a project up to 1 MiB.

### Effects and automation

In **Effects**, the volume curve acts after the fader. Try **Fade in**, **Fade out** or **Swell**. Pitch, delay, space, stereo phaser, resonant filter, granular freeze, cloud, resonator, flanger and dub echo each have a separate lane.

Enable **Write automation** and move a control during playback. Hold Shift for finer adjustments. Double-click to reset a control.

## Play live

Click **Live** at the top left. Studio saves the arrangement and opens **Song** with playback stopped. The performance uses a snapshot of the song, including clips, effects, automation and the master setting. Keep the tab active while playing so the browser can schedule audio ahead.

Click **Studio** to stop playback, finish the take, release the MIDI input and return to the arrangement. Your Live mix stays separate from the composition.

### Song

1. **Find a passage.** Click the waveform to seek to a beat. Set the loop length to 1, 2, 4, 8, 16 or 32 bars. **Loop** holds the section containing the playhead. The last section ends at the song boundary. **Release** lets playback continue. Seeking outside the loop also releases it.
2. **Move between banks.** **Previous** and **Next** show eight channels at a time. Tracks on other pages keep playing. Multiple solos can play together. Click the solo count to clear all solos.
3. **Group the mix.** Open **Organize** to name up to eight groups. **Group by name** suggests groups from repeated prefixes before a dash and leaves assigned tracks in place. Review the suggestions and click **Apply**. Each track feeds one group or goes directly to the master. When all tracks are grouped, Live opens on **Groups**. Choose **Tracks** for individual channels.
4. **Shape one part.** Click a channel name or **Focus** to put all 24 knobs on that track or group. Faders and mutes keep their targets. Click again to return to the mix. There, click a knob label to change its assignment. Choosing an existing assignment swaps the two positions.
5. **Reset a change.** Double-click a knob or fader to restore its starting value. **Reset** restores one channel or the whole mix and keeps your routing and knob assignments.

Live effects follow the timeline effects. Turn up **Delay** before changing **Division** and **Feedback**. **Root** and **Chord** tune the resonator. **Size**, **Density** and **Spread** shape the grain cloud.

Studio stores Song settings locally by project and track ID. Solos are temporary. **Organize → Export** saves groups and knob assignments as JSON. It excludes audio, levels and effect values. **Import → Apply** requires the same project and track IDs, in any order.

### Scenes

Stop playback to switch between **Song** and **Scenes**. Each mode has a separate mix. Switching releases the MIDI input and keeps the monitor level and takes available.

A compatible prepared bank under `projects/live/<project-id>/` provides eight channels, five scenes and synchronized variations. Otherwise Live groups audible tracks and renders up to five short loops. Each **Bar** label identifies the starting bar. Click the top of a channel to see which tracks play in each scene.

Automatic loops carry the passage’s settings and automation. Delay and reverb start with empty buffers. A track outside the selected passages may be absent. Use **Song** to hear the entire arrangement.

Choose a transition grid of 1, 2, 4 or 8 bars. Press a scene key twice to cancel a pending switch before the last 80 ms. Scene settings are tied to the project revision.

### Shortcuts

| Keys | Action |
| --- | --- |
| Space | Play or stop |
| 1–8 | Mute or unmute the corresponding channel |
| Shift + R | Start or finish a take |
| Shift + Esc | Silence playback and effect tails. Click **Rearm** before playing again. |
| Page Up / Page Down | Previous or next Song bank |
| G / F / B | Toggle groups, focus or loop in Song |
| O / F / D / T / R | Select scenes from left to right |

### Record a take

**Record** captures the protected stereo mix before monitor volume. Press **Finish**, stop playback and open **Takes** to download a 48 kHz, 16-bit PCM WAV. You can turn down the monitors while recording.

Takes live in the browser for the current Studio address. A take can last up to 30 minutes, or up to 6 minutes in memory if browser storage is unavailable. Finish recording before closing the tab. A crash or abrupt close can lose the current take.

## Launch Control XL 3

Use **MIDI** in Studio to explore the 48 main controls, even in an empty project. A simulation checks the software mapping without opening a device. Click a control or use the arrow keys to see its role and CC number.

Connecting from Studio starts a silent check. Each distinct control on channel 16 lights up on the map. This leaves playback alone. Close the panel to release the port, then connect from **Live** to play.

1. Connect the controller over USB and select [Custom Mode 16](https://userguides.novationmusic.com/hc/en-gb/articles/26260540230162-Launch-Control-XL-3-appendix).
2. In **Live → Launch Control XL 3**, click **Scan this Mac**, select the main MIDI port and click **Connect**. Studio uses CoreMIDI locally. Compatible browsers also offer **Web MIDI**.
3. Open **Silent test** to check channel, CC numbers and value ranges. If a button alternates between 127 and 0 on successive presses, choose **Toggle**. Otherwise use **Momentary**. End the test to play.
4. Move each physical control to the value shown on screen. This pickup step prevents jumps after a mouse edit, a bank change or a reconnect.

| Control | CC | Action |
| --- | --- | --- |
| Faders | 5–12 | Channel volume |
| Knobs, top to bottom | 13–20, 21–28, 29–36 | Three assignable rows in Song or 24 controls in Focus. In Scenes they control filter, space and the channel gesture. |
| Upper buttons | 37–44 | Channel mutes |
| Lower buttons | 45–52 | Previous, Next, Groups, Focus, Loop, Play, Record, Silence. In Scenes the first five buttons launch scenes. |
| Page ↑/↓, Track ←/→, Solo/Arm | 106/107, 103/102, 65 | Change bank, select a channel and toggle Focus in Song |

Studio only reads MIDI input. Unplugging the controller leaves playback and recording running. Reconnect manually. Studio sends no MIDI output or SysEx messages.

## WiiM

1. Connect the Mac and WiiM to the same local network. Install FFmpeg with the `libmp3lame` encoder on the Mac.
2. Open **WiiM** in Studio, Song or Scenes. Choose **Stream** next to the player. This replaces its current source at its existing volume. If discovery fails, enter the player’s local IPv4 address from WiiM Home.
3. When the connection turns green, press **Play**. The player’s buffer adds a few seconds of delay, even when silencing the mix. Monitor on the Mac when timing matters.
4. **WiiM → Switch to Mac** ends the stream. Pausing keeps the connection. Closing the tab or losing the network ends the session.

The output follows you between modes. The Live monitor level controls the stream. The DLNA stream uses stereo MP3 at 320 kbps and 48 kHz. Recorded takes and WAV exports keep their original quality. Only the selected player can access the temporary audio stream. The Studio interface and project files stay on the Mac.

## Working with an agent

Follow [Agent setup](../README.md#agent-setup). Point both servers to the same audio workspace. Try this first request in a new project.

> Create a four-bar glass pattern at 96 BPM. Save the WAV and its recipe with Antipode Audio. Add it to a new Studio project and automate Space over the last two bars.

The Audio server renders and analyzes sounds. The Studio server places them in the arrangement. Recipe timing uses seconds. Clip positions start at bar zero in the project file. Studio automation uses beats from the start of the song.

Read the current project revision before updating it. Studio can pick up effect-only changes automatically. Load a changed arrangement before entering Live. Edits arriving during a performance wait until you return to Studio. If two writers save at once, check the project picker for a separate copy before continuing.

## Backups

Keep `~/.antipode/studio/projects` and `~/.antipode/audio` together. Project JSON stores inline recipes and relative paths to WAVs. After replacing a WAV externally, save and reload the tab to refresh playback.

Set `ANTIPODE_STUDIO_PROJECTS` and `ANTIPODE_WORKSPACE` consistently in the server and MCP environments if you move these folders. Download takes and export your Live plan before changing browsers, switching ports or clearing site data.
