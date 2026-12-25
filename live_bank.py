"""Read a prepared Live set without writing to the arrangement or sound library."""

import base64
import hashlib
import json
from pathlib import Path
import re

from sound_trace import read_bytes


# Version 1 mirrors the eight strips in web/live/session.mjs. Slots 1–3 also
# have a stretched layer. Slots 6/7 and 8/10 share strips in the mixer.
SLOTS = {f"neb{i:02d}": i - 1 for i in range(1, 11)}
SLOTS.update({f"neb{i:02d}b": i - 1 for i in range(1, 4)})
RATE = 48_000
BARS = 8
MAX_MANIFEST = 64 * 1024
MAX_CLIP = 4 * 1024 * 1024
MAX_BANK = 24 * 1024 * 1024


def fingerprint(project):
    """Match the complete musical arrangement, independently of title edits."""
    data = {key: project[key] for key in ("id", "bpm", "bars", "tracks")}
    encoded = json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(encoded.encode()).hexdigest()


def _check(condition):
    if not condition:
        raise ValueError("Invalid Live bank.")


def _label(value):
    return isinstance(value, str) and value.isprintable() and value.strip() and len(value) <= 64


def _validate_clip(info, field):
    _check(isinstance(info, dict) and info.keys() == {"label", "peaks", "sha256", field})
    _check(_label(info["label"]))
    _check(isinstance(info["sha256"], str) and re.fullmatch("[0-9a-f]{64}", info["sha256"]))
    peaks = info["peaks"]
    _check(isinstance(peaks, list) and len(peaks) == 96)
    _check(all(type(value) in (float, int) and 0 <= value <= 1 for value in peaks))


def _matrix(project, data):
    """Eight stable mixer columns. A repeated slot reuses one decoded loop."""
    _check(data.keys() == {"version", "arrangement", "clips", "scenes", "locked", "macros"})
    scenes, locked, macros = data["scenes"], data["locked"], data["macros"]
    _check(len(project["tracks"]) == 8 and isinstance(scenes, list) and 1 <= len(scenes) <= 5)
    _check(isinstance(locked, list) and len(locked) == 8 and all(type(v) is bool for v in locked))
    _check(isinstance(macros, list) and len(macros) == 8)
    _check(all(isinstance(v, str) and re.fullmatch("[a-zA-Z]{1,24}", v) for v in macros))
    keys = set()
    for scene in scenes:
        _check(isinstance(scene, dict) and scene.keys() == {"name", "slots"} and _label(scene["name"]))
        _check(isinstance(scene["slots"], list) and len(scene["slots"]) == 8)
        for column, slot in enumerate(scene["slots"]):
            _check(type(slot) is int and 100 <= slot < 140 and (slot - 100) % 8 == column)
            keys.add(f"neb{slot}")
    clips = data["clips"]
    _check(isinstance(clips, dict) and clips.keys() == keys)
    frames = round(BARS * 240 * RATE / project["bpm"])
    _check(frames <= RATE * 20)
    for clip in clips.values():
        _validate_clip(clip, "gainDb")
        _check(type(clip["gainDb"]) in (int, float) and -60 <= clip["gainDb"] <= 6)
        clip.update(bars=BARS, duration=frames / RATE)
    return dict(projectId=project["id"], revision=project["revision"], title=project["title"],
                version=2, bpm=project["bpm"], bars=BARS, clips=clips, scenes=scenes,
                locked=locked, macros=macros)


def read_clip(projects, project, key, digest):
    """Only serve a slot that still belongs to the validated scene manifest."""
    bank = read(projects, project)
    _check(bank and bank.get("version") == 2 and key in bank["clips"])
    _check(bank["clips"][key]["sha256"] == digest)
    path = Path("live") / project["id"] / f"{key}.flac"
    try:
        raw = read_bytes(projects, path, MAX_CLIP)
    except OSError as error:
        raise ValueError("Missing Live clip.") from error
    _validate_flac(raw, digest, round(BARS * 240 * RATE / project["bpm"]))
    return raw


def _validate_flac(raw, digest, frames):
    _check(hashlib.sha256(raw).hexdigest() == digest)
    # STREAMINFO packs rate, channels - 1, bit depth - 1 and frame count
    # into 64 bits. Bound the decoded duration before handing it to Web Audio.
    _check(len(raw) > 42 and raw[:4] == b"fLaC" and raw[4] in (0, 128)
           and raw[5:8] == b"\x00\x00\x22")
    expected = RATE << 44 | 1 << 41 | 15 << 36 | frames
    _check(int.from_bytes(raw[18:26], "big") == expected)


def _load(projects, project, directory):
    try:
        raw = read_bytes(projects, directory / "manifest.json", MAX_MANIFEST)
    except FileNotFoundError:
        return None
    data = json.loads(raw)
    _check(isinstance(data, dict) and {"version", "arrangement", "clips"} <= data.keys())
    _check(type(data["version"]) is int and data["version"] in (1, 2))
    _check(isinstance(data["arrangement"], str) and re.fullmatch("[0-9a-f]{64}", data["arrangement"]))
    if data["arrangement"] != fingerprint(project):
        return None
    if data["version"] == 2:
        return _matrix(project, data)
    _check(len(data) == 3 and len(project["tracks"]) == 10)
    clips = data["clips"]
    _check(isinstance(clips, dict) and clips.keys() == SLOTS.keys())
    frames = round(BARS * 240 * RATE / project["bpm"])
    remaining = MAX_BANK
    result = {}
    for key, index in SLOTS.items():
        track, info = project["tracks"][index], clips[key]
        _validate_clip(info, "startBar")
        start = info["startBar"]
        _check(type(start) is int and 0 <= start <= track["loopBars"] - BARS)
        # No path from the bank manifest is ever opened.
        audio = read_bytes(projects, directory / f"{key}.flac", min(MAX_CLIP, remaining))
        remaining -= len(audio)
        _validate_flac(audio, info["sha256"], frames)
        result[key] = dict(label=info["label"], startBar=info["startBar"], peaks=info["peaks"],
                           bars=BARS, duration=frames / RATE, gainDb=track["gainDb"],
                           audio=base64.b64encode(audio).decode("ascii"))
    return dict(projectId=project["id"], revision=project["revision"], title=project["title"],
                bpm=project["bpm"], clips=result)


def read(projects, project):
    """Given a validated Studio project, return its current bank or None.

    An absent or outdated bank is normal. A matching but broken bank fails as
    one unit, never as a partial mix. Do not expose local paths over HTTP.
    """
    identifier = project["id"]
    _check(isinstance(identifier, str) and re.fullmatch("[A-Za-z0-9_-]{1,64}", identifier))
    try:
        return _load(projects, project, Path("live") / identifier)
    except (OSError, ValueError, RecursionError) as error:
        raise ValueError("The Live bank is unreadable or incomplete.") from error
