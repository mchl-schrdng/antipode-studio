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

Studio can read a local provenance record in `provenance/` under the projects folder. The filename is the SHA-256 digest of the UTF-8 relative WAV path followed by `.json`. The [provenance tests](../tests/test_sound_trace.py) show the version 1 format. Studio verifies the referenced files before showing their history. A matching recipe filename alone cannot establish provenance. The **Source** label identifies automation saved alongside a WAV in a `.void-curves.json` file. Studio never infers an effect setting from the shape of the waveform.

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

Use **Camera preview** beside Help to check your framing in Song or Scenes. Allow camera access if prompted. Live prefers a connected Logitech StreamCam. The preview stays on your device, never opens the microphone and is excluded from takes. Click the camera again, switch modes or leave Live to turn it off.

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

A compatible prepared bank under `projects/live/<project-id>/` provides eight channels, five scenes and synchronized variations. Otherwise Live groups audible tracks and renders up to five short loops. Each **Bar** label identifies the starting bar. Click the status below a waveform to see which tracks play in each scene.

Use the circular arrow next to **Mute** to reset one channel’s Live effects. The channel returns to its original sound while its volume and mute stay in place. To restore the channel’s level and mute as well, click its status below the waveform and choose **Reset this channel**. **Reset all** restores all eight channels.

Automatic loops carry the passage’s settings and automation. Delay and reverb start with empty buffers. A track outside the selected passages may be absent. Use **Song** to hear the entire arrangement.

Click a channel name or **Focus** to put all 24 knobs on one channel. Focus follows the same channel through scene changes, even when its clip changes or it falls silent.

#### Keep a channel across scenes

Click the **padlock** on any channel with a clip. The loop keeps playing across scene changes, with its level, mute and effects intact. You can still mix it. Unlocking leaves the clip in place until the next launch. Tap the current scene to bring back its own clip. Reopening Scenes restores the bank’s starting locks.

On the [Launch Control XL 3](#launch-control-xl-3), use the button directly below the fader. Set **Under faders** to choose your gestures. Repeat the lock gesture to unlock.

| Under faders | Focus | Mute or unmute | Lock with a momentary upper row | Lock with Toggle |
| --- | --- | --- | --- | --- |
| **Mute** | Click a channel name | Tap | Hold for 550 ms | Double-tap |
| **Focus + Mute** | Tap | Double-tap | Hold for 550 ms | Triple-tap |

Leave less than 300 ms between taps. Live waits 300 ms before switching Focus. In Toggle mode, it also waits before muting to allow another tap for Lock. Tap a focused channel again to return to the mix. For an immediate mute, click **Mute** or press **1–8**.

For a hardware reset, set **Bottom button 7** to **Reset focused FX**. Focus the channel first, then press the seventh button on the bottom row. This assignment replaces the hardware Record button in Scenes only. Use **Record** on screen or **Shift + R** to record.

#### Launch a scene

Use buttons **1–5 on the bottom row**. During playback, each change lands on the next grid boundary (1, 2, 4 or 8 bars).

- **Tap once** to keep your current levels, mutes and effects. When stopped, this selects a scene without starting playback.
- **Double-tap the same button within 300 ms** for the **Original** mix. Unlocked channels return to their starting levels and effects with mutes cleared. Locked channels, monitor volume and Focus stay put. Match the new values to take over with the faders and knobs. When stopped, a double-tap starts playback.
- To cancel, tap the queued button again after the double-tap window, or click the queued scene on screen. Select a different scene to replace it. Finish any changes, including channel locks, more than 80 ms before the downbeat.

Scene settings are tied to the project revision.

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

### Focus effects in Song and Scenes

Choose **Under faders → Focus + Mute**. Tap below a fader to focus that channel, or click its name on screen. Live waits 300 ms to distinguish a tap from a double-tap. The six coloured knobs just above the faders now follow that channel. For example, **Morph 03** shapes channel 3 using channel 8, while fader 2 still controls channel 2. Follow the arrow to match the saved value before the knob takes over.

| Bottom row | Effect | Try this |
| --- | --- | --- |
| 1 · CC 29 | **Freeze** | Hold a fragment of the selected sound. |
| 2 · Green · CC 30 | **Morph** | Borrow the tone of channel 8. Turn further to imprint its motion on the selected sound. |
| 3 · Red · CC 31 | **Rift** | Fold the midrange into a growl with damped feedback. The low end stays on a separate path. |
| 4 · Yellow · CC 32 | **Gong** | Turn short hits into a ringing stereo plate. Above 80%, close resonances sustain and beat against one another. |
| 5 · Purple · CC 33 | **Cloud** | Scatter the sound, pulse in sixteenths around 35%, stretch it near 55% and reverse grains around 80%. |
| 6 · Orange · CC 34 | **Spectre** | Turn up slowly to spread the harmonics into a wide metallic shimmer. Higher settings sustain the shifted bands after each attack. |
| 7 · Blue · CC 35 | **Warp** | Rewind the previous sixteenth, accelerate through an eighth around 60%, then slow a whole beat to a near stop at full travel. Playback stays on the grid. |
| 8 · CC 36 | **Resonator** | Ring at tuned pitches. Click the label to choose **Root** and **Chord**. |

**Morph** reads the source before its Live effects, mute and fader. Lower fader 8 to hear the result on its own. In Scenes, lock channel 8 to keep the same reference across launches. In Song, track 8 stays the source on every track bank, including tracks 9–24. Groups use group 8 instead. The reference cannot morph into itself. If it is empty or falls silent, the target returns to its own sound.

Click the **Cloud** label for **Size**, **Density** and **Spread**. At **91%** or higher, Cloud holds a recent fragment while playback continues underneath. If the track is silent, it waits for sound. Turn below **86%** to release. Older mixes marked **Classic** keep the original Cloud response until you return to zero or reset the effects.

The six effects run in this order on the selected channel — **Cloud → Morph → Rift → Gong → Spectre → Warp**. Turn a knob fully left or double-click it to bypass that effect. Tap the channel again to leave Focus. Coloured dots mark active settings.

In Scenes, locked tracks keep their sound. A different clip clears the previous source at the transition. In Song, changing a group's members clears the group's effect history. Song and Scenes save separate mixes.

### Temporary DAW mode on Mac

Choose **Scan this Mac** and select the **DAW Out** port. Its label ends in **Focus LEDs** in Song and **Hold to lock** in Scenes. The six LEDs light in Focus and switch off during the silent test or when you leave Focus. With the main MIDI port or Web MIDI, follow the colours on screen.

Click **Connect**. Studio waits for the
controller to confirm [DAW Mixer mode](https://userguides.novationmusic.com/hc/en-gb/articles/27840466544402-Launch-Control-XL-3-programmer-s-DAW-mode).
Leave other DAW integrations disconnected while using this port. Both rows
now report press and release. In Scenes, hold the button immediately under a fader for
0.55 seconds to lock or unlock it. The screen shows a closed lock on held
channels. A tap still controls Focus and two taps control Mute when
**Under faders** is set to **Focus + Mute**.

The DAW port is optional. Disconnect to return to standalone mode. Studio
keeps the normal port’s button preference and leaves stored presets intact.

### Main MIDI port

1. Connect the controller over USB. Press **Mode**, select [Default Mode 16](https://userguides.novationmusic.com/hc/en-gb/articles/26260540230162-Launch-Control-XL-3-appendix) and press **Mode** again to exit the picker.
2. Open **Live → Launch Control XL 3**. On macOS, click **Scan this Mac** for CoreMIDI. On Linux, use **Web MIDI** in a compatible browser. Select the main MIDI port and click **Connect**.
3. Open **Silent test**. Press and release one button in each row twice. Watch the CC value and set **Buttons** to match both rows. The browser remembers this choice for Song and Scenes. End the test to play.
4. Move each physical control to the value shown on screen. This pickup step prevents jumps after a mouse edit, a bank change or a reconnect.

| What the buttons send | Choose |
| --- | --- |
| Both rows send 127 on press and 0 on release | **Momentary** |
| Both rows alternate 127 and 0 on successive presses, with no release message | **Toggle** |
| Upper row sends a release, lower row alternates on press | **Momentary top · Toggle bottom** |

Choosing **Momentary** in Studio cannot make a Toggle button send a release. For [hold-to-lock](#keep-a-channel-across-scenes) on a Toggle setup, use [Novation Components](https://support.novationmusic.com/hc/en-gb/articles/27203903097362-Launch-Control-XL-3-Components-guide) to set up a spare custom slot (1–15) with CC 5–52 on channel 16 as mapped below. Set the upper row (CC 37–44) to Momentary. Mode 16 is read-only.

| Control | CC | Action |
| --- | --- | --- |
| Faders | 5–12 | Channel volume |
| Knobs, top to bottom | 13–20, 21–28, 29–36 | Three assignable rows in Song or filter, space and macro in Scenes. Focus gives one channel all 24 knobs in either mode. |
| Upper buttons | 37–44 | Mute or Focus + Mute in both modes. In Scenes, also [lock a channel](#keep-a-channel-across-scenes). |
| Lower buttons | 45–52 | Previous, Next, Groups, Focus, Loop, Play, Record, Silence. In Scenes, tap buttons 1–5 to keep the mix or double-tap to reset unlocked channels. Button 7 can reset the focused effects. |
| Track ←/→ | 103/102 | Select the previous or next channel |
| Page ↑/↓ | 106/107 | Previous or next bank in Song. Mix or Focus in Scenes. |
| Solo/Arm | 65 | Toggle Focus in either mode |

Track, Page and Solo/Arm shortcuts require the controller to send those CCs. The silent test only shows CC 5–52. **Focus + Mute** lets you select a channel with the upper row alone in either mode.

The main port and Web MIDI are read-only. Unplugging the controller leaves playback and recording running. Reconnect manually.

## WiiM

1. Connect the Mac and WiiM to the same local network. Install FFmpeg with the `libmp3lame` encoder on the Mac.
2. Open **WiiM** in Studio, Song or Scenes. Choose **Stream** next to the player. This replaces its current source at its existing volume. If discovery fails, enter the player’s local IPv4 address from WiiM Home.
3. When the connection turns green, press **Play**. The player’s buffer adds a few seconds of delay, even when silencing the mix. Monitor on the Mac when timing matters.
4. **WiiM → Switch to local audio** ends the stream. Pausing keeps the connection. Closing the tab or losing the network ends the session.

The output follows you between modes. The Live monitor level controls the stream. The DLNA stream uses stereo MP3 at 320 kbps and 48 kHz. Recorded takes and WAV exports keep their original quality. Only the selected player can access the temporary audio stream. The Studio interface and project files stay on the Mac.

## Working with an agent

Follow [Agent setup](../README.md#agent-setup). Point both servers to the same audio workspace. Try this first request in a new project.

> Create a four-bar glass pattern at 96 BPM. Save the WAV and its recipe with Antipode Audio. Add it to a new Studio project and automate Space over the last two bars.

The Audio server renders and analyzes sounds. The Studio server places them in the arrangement. Recipe timing uses seconds. Clip positions start at bar zero in the project file. Studio automation uses beats from the start of the song.

Read the current project revision before updating it. Studio can pick up effect-only changes automatically. Load a changed arrangement before entering Live. Edits arriving during a performance wait until you return to Studio. If two writers save at once, check the project picker for a separate copy before continuing.

## Backups

Keep `~/.antipode/studio/projects` and `~/.antipode/audio` together. Project JSON stores inline recipes and relative paths to WAVs. After replacing a WAV externally, save and reload the tab to refresh playback.

Set `ANTIPODE_STUDIO_PROJECTS` and `ANTIPODE_WORKSPACE` consistently in the server and MCP environments if you move these folders. Download takes and export your Live plan before changing browsers, switching ports or clearing site data.
