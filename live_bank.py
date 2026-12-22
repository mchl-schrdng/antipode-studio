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


def _validate_clip(info, track):
    _check(isinstance(info, dict) and info.keys() == {"label", "peaks", "sha256", "startBar"})
    label, peaks, start = info["label"], info["peaks"], info["startBar"]
    _check(isinstance(label, str) and label.isprintable() and label.strip() and len(label) <= 64)
    _check(type(start) is int and 0 <= start <= track["loopBars"] - BARS)
    _check(isinstance(peaks, list) and len(peaks) == 96)
    _check(all(type(value) in (float, int) and 0 <= value <= 1 for value in peaks))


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
    _check(isinstance(data, dict) and data.keys() == {"version", "arrangement", "clips"})
    _check(type(data["version"]) is int and data["version"] == 1)
    _check(isinstance(data["arrangement"], str) and re.fullmatch("[0-9a-f]{64}", data["arrangement"]))
    if data["arrangement"] != fingerprint(project):
        return None
    _check(len(project["tracks"]) == 10)
    clips = data["clips"]
    _check(isinstance(clips, dict) and clips.keys() == SLOTS.keys())
    frames = round(BARS * 240 * RATE / project["bpm"])
    remaining = MAX_BANK
    result = {}
    for key, index in SLOTS.items():
        track, info = project["tracks"][index], clips[key]
        _validate_clip(info, track)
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
