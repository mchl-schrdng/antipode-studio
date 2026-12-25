"""The local Studio API and its shared, versioned project store."""

from argparse import ArgumentParser
from contextlib import contextmanager
from errno import EADDRINUSE
import fcntl
from functools import lru_cache
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path, PurePosixPath
import re
from shutil import copyfileobj
from stat import S_ISREG
from tempfile import NamedTemporaryFile, TemporaryDirectory
from threading import BoundedSemaphore
from typing import Literal, get_args
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4
import webbrowser

from antipode.engine import AudioEngine, MAX_RECIPE_BYTES, MAX_WAV_BYTES, PRESETS
from antipode.synthesis import FADE_CURVES

import live_bank
import live_midi
import sound_trace
from wiim_stream import WiiMOutput

try:
    from antipode.materials import _BODIES as _MATERIAL_BODIES
    MATERIALS = tuple(_MATERIAL_BODIES)
except ImportError:
    MATERIALS = ()


WEB = Path(__file__).resolve().parent / "web"
STATIC = {
    "/": ("index.html", "text/html"),
    "/index.html": ("index.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    "/live/index.html": ("live/index.html", "text/html"),
    "/live/live.css": ("live/live.css", "text/css"),
    **{f"/live/{name}": (f"live/{name}", "text/javascript") for name in (
        "studio.mjs", "session.mjs", "arrangement.mjs", "surface.mjs", "scenes.mjs", "audio.mjs",
        "take.js", "tap.js", "library.mjs", "midi.mjs", "connection.mjs", "macros.mjs",
        "song.mjs", "song-surface.mjs", "song-audio.mjs", "strip.mjs", "set.mjs", "performance.mjs", "groups.mjs",
    )},
    "/app.js": ("app.js", "text/javascript"),
    "/library.js": ("library.js", "text/javascript"),
    "/recipes.js": ("recipes.js", "text/javascript"),
    "/effects.js": ("effects.js", "text/javascript"),
    "/timeline-curves.js": ("timeline-curves.js", "text/javascript"),
    "/timeline.js": ("timeline.js", "text/javascript"),
    "/curve-graph.js": ("curve-graph.js", "text/javascript"),
    "/track-details.js": ("track-details.js", "text/javascript"),
    "/source-view.js": ("source-view.js", "text/javascript"),
    "/timeline.css": ("timeline.css", "text/css"),
    "/source-view.css": ("source-view.css", "text/css"),
    "/pitch.js": ("pitch.js", "text/javascript"),
    "/texture.js": ("texture.js", "text/javascript"),
    "/spectre.js": ("spectre.js", "text/javascript"),
    "/warp.js": ("warp.js", "text/javascript"),
    "/morph.js": ("morph.js", "text/javascript"),
    "/rift.js": ("rift.js", "text/javascript"),
    "/gong.js": ("gong.js", "text/javascript"),
    "/grains.js": ("grains.js", "text/javascript"),
    "/assets/mark.svg": ("assets/mark.svg", "image/svg+xml"),
    "/assets/space-grotesk-latin.woff2": ("assets/space-grotesk-latin.woff2", "font/woff2"),
    "/shell.js": ("shell.js", "text/javascript"),
    "/audio.js": ("audio.js", "text/javascript"),
    "/wiim.js": ("wiim.js", "text/javascript"),
    "/wiim-tap.js": ("wiim-tap.js", "text/javascript"),
    "/sound-studio.js": ("sound-studio.js", "text/javascript"),
}
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,64}")
MAX_TRACKS = 24
MIN_BPM, MAX_BPM = 40, 200
PROJECT_FIELDS = "title bpm bars tracks"
TRACK_FIELDS = "id name source loopBars starts gainDb pan cutoff offset reverse muted"
FX_RANGES = {"volume": (0, 1), "pitch": (-12, 12), "delay": (0, 1), "space": (0, 1),
             "phaser": (0, 1), "filter": (0, 1), "freeze": (0, 1),
             "cloud": (0, 1), "resonator": (0, 1), "flanger": (0, 1), "dub": (0, 1)}
ResonatorRoot = Literal["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
ResonatorChord = Literal["minor", "major", "sus2", "sus4", "fifth", "minor7", "major7", "dom7", "dim"]
MAX_BARS = 256
DELAY_BEATS = (0.25, 0.5, 0.75, 1, 1.5, 2)
VOID_CURVE_RANGES = {
    "level": (0, 1), "material.pitch": (-24, 24), "filter.cutoff": (40, 18000),
    "filter.resonance": (0.1, 12), "granular.mix": (0, 1), "granular.size": (0.01, 0.5),
    "color.drive": (0, 1), "color.fold": (0, 1), "space.mix": (0, 1), "space.reverb": (0, 1),
}
MAX_PROJECT_BYTES = 1024 * 1024
RENDER_SLOTS = BoundedSemaphore(2)
WIIM = WiiMOutput()


class ProjectConflict(Exception):
    """The supplied revision is no longer current."""


class RequestError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def projects_dir():
    return Path(os.environ.get("ANTIPODE_STUDIO_PROJECTS", "~/.antipode/studio/projects")).expanduser()


def sounds_dir():
    return Path(os.environ.get("ANTIPODE_WORKSPACE", "~/.antipode/audio")).expanduser().resolve()


def _check(condition, message):
    if not condition:
        raise ValueError(message)


def _name(value, label):
    _check(isinstance(value, str) and value.strip() and len(value) <= 100,
           f"{label} must contain 1 to 100 characters.")


def _fields(value, names, label, optional=""):
    required = set(names.split())
    allowed = required.union(optional.split())
    _check(isinstance(value, dict) and required <= value.keys() <= allowed,
           f"Missing or unknown fields for {label}. Allowed fields include {', '.join(sorted(allowed))}.")


def _range(value, minimum, maximum, label, *, integer=False):
    types = (int,) if integer else (int, float)
    _check(type(value) in types and minimum <= value <= maximum,
           f"{label} must be between {minimum} and {maximum}.")


def _id(value):
    _check(isinstance(value, str) and IDENTIFIER.fullmatch(value), "Invalid identifier.")
    return value


def _wav_parts(value):
    _check(isinstance(value, str) and 0 < len(value) <= 1024 and
           not any(character in value for character in "\0\\:"), "Invalid WAV path.")
    path = PurePosixPath(value)
    _check(not path.is_absolute() and path.as_posix() == value and ".." not in path.parts and
           path.suffix.lower() == ".wav", "Use a WAV path relative to the Antipode sound library.")
    return path.parts


def _recipe_json(recipe):
    _check(isinstance(recipe, dict) and set(recipe) <= {"duration", "layers", "seed", "peak_db", "effects"},
           "Invalid Antipode recipe.")
    _range(recipe.get("duration"), 0.02, 30, "Recipe duration")
    layers = recipe.get("layers")
    _check(isinstance(layers, list) and 1 <= len(layers) <= 16, "A recipe requires 1 to 16 layers.")
    try:
        encoded = json.dumps(recipe, sort_keys=True, allow_nan=False, separators=(",", ":"))
    except (ValueError, TypeError, RecursionError) as error:
        raise ValueError("Invalid Antipode recipe.") from error
    _check(len(encoded) <= MAX_RECIPE_BYTES, "The Antipode recipe exceeds 64 KiB.")
    return encoded


def _validate_fx(fx):
    lane_names = " ".join(FX_RANGES)
    _fields(fx, "", "track effects", lane_names +
            " delayBeats feedback resonatorRoot resonatorChord cloudSize cloudDensity cloudSpray cloudJitter automation")
    if "resonatorRoot" in fx:
        _check(fx["resonatorRoot"] in get_args(ResonatorRoot), "Unknown resonator root.")
    if "resonatorChord" in fx:
        _check(fx["resonatorChord"] in get_args(ResonatorChord), "Unknown resonator chord.")
    for key, bounds in FX_RANGES.items():
        if key in fx:
            _range(fx[key], *bounds, key)
    if "cloudSize" in fx:
        _range(fx["cloudSize"], 0.015, 0.5, "Grain size")
    if "cloudDensity" in fx:
        _range(fx["cloudDensity"], 2, 48, "Cloud density")
    if "cloudSpray" in fx:
        _range(fx["cloudSpray"], 0, 1, "Cloud spread")
    if "cloudJitter" in fx:
        _range(fx["cloudJitter"], 0, 12, "Cloud detuning")
    if "feedback" in fx:
        _range(fx["feedback"], 0, 0.85, "Feedback")
    if "delayBeats" in fx:
        beats = fx["delayBeats"]
        _check(type(beats) in (int, float) and beats in DELAY_BEATS,
               "Delay must be 0.25, 0.5, 0.75, 1, 1.5 or 2 beats.")
    lanes = fx.get("automation", {})
    _fields(lanes, "", "effect automation", lane_names)
    for key, points in lanes.items():
        _check(isinstance(points, list) and len(points) <= 128, "Each automation lane supports up to 128 points.")
        previous = -1
        for point in points:
            _fields(point, "beat value", "the automation point")
            _range(point["beat"], 0, MAX_BARS * 4, "Beat position")
            _range(point["value"], *FX_RANGES[key], key)
            _check(point["beat"] > previous, "Automation points must use strictly increasing beat positions.")
            previous = point["beat"]


def _validate_project(project):
    _fields(project, PROJECT_FIELDS, "the project")
    _name(project["title"], "Title")
    _range(project["bpm"], MIN_BPM, MAX_BPM, "Tempo")
    _range(project["bars"], 1, MAX_BARS, "Bar count")
    _check(project["bars"] * 4 % 1 == 0, "The song must end on a whole beat.")
    tracks = project["tracks"]
    _check(isinstance(tracks, list) and len(tracks) <= MAX_TRACKS, f"A project supports up to {MAX_TRACKS} tracks.")
    ids = set()
    for track in tracks:
        _fields(track, TRACK_FIELDS, "the track", "fx")
        if "fx" in track:
            _validate_fx(track["fx"])
        identifier = _id(track["id"])
        _check(identifier not in ids, "Track IDs must be unique.")
        ids.add(identifier)
        _name(track["name"], "Track name")
        loop = track["loopBars"]
        _range(loop, 1, MAX_BARS, "Clip length in bars", integer=True)
        starts = track["starts"]
        _check(isinstance(starts, list) and len(starts) <= MAX_BARS, "Invalid loop positions.")
        _check(all(type(start) is int and 0 <= start < project["bars"] and start % loop == 0 for start in starts),
               "Loops must start on the grid within the project.")
        _check(len(starts) == len(set(starts)), "Two loops share a start position.")
        _range(track["gainDb"], -36, 6, "Gain")
        _range(track["pan"], -1, 1, "Pan")
        _range(track["cutoff"], 80, 20000, "Cutoff frequency")
        _range(track["offset"], 0, 300, "Playback offset")
        _check(type(track["reverse"]) is bool and type(track["muted"]) is bool, "The reverse and muted fields must be booleans.")
        source = track["source"]
        kind = source.get("kind") if isinstance(source, dict) else None
        if kind == "recipe":
            _fields(source, "kind recipe", "the source")
            _recipe_json(source["recipe"])
        elif kind == "wav":
            _fields(source, "kind path", "the source")
            _wav_parts(source["path"])
        else:
            raise ValueError("A track requires an Antipode recipe or a WAV file.")


@lru_cache(maxsize=256)
def _project_summary(path, inode, modified):
    # Atomic saves replace the inode, including saves made by a separate MCP process.
    project = read_project(path.stem)
    return {key: project[key] for key in ("id", "title", "revision")}


def list_projects():
    """List saved project IDs and titles, newest file first."""
    summaries = []
    for path in projects_dir().glob("*.json"):
        try:
            info = path.lstat()
            modified = info.st_mtime_ns
            project = _project_summary(path, info.st_ino, modified)
        except (ValueError, OSError):
            continue
        summaries.append((modified, project))
    return [project for _, project in sorted(summaries, key=lambda entry: entry[0], reverse=True)]


def read_project(identifier):
    path = projects_dir() / f"{_id(identifier)}.json"
    try:
        with sound_trace.open_regular(path.parent.resolve(), path.name) as file:
            raw = file.read(MAX_PROJECT_BYTES + 1)
    except (OSError, ValueError) as error:
        if path.is_symlink() or not path.is_file():
            raise FileNotFoundError("Project not found.") from error
        raise
    _check(len(raw) <= MAX_PROJECT_BYTES, "The project exceeds 1 MiB.")
    try:
        project = json.loads(raw)
    except (ValueError, RecursionError) as error:
        raise ValueError("Invalid project file.") from error
    _fields(project, f"{PROJECT_FIELDS} id revision", "the saved project")
    _check(project["id"] == identifier, "Invalid project file ID.")
    _range(project["revision"], 1, 2**53 - 1, "Revision", integer=True)
    _validate_project({key: project[key] for key in PROJECT_FIELDS.split()})
    return project


@contextmanager
def _store_lock():
    directory = projects_dir()
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / ".lock").open("a") as lock:
        # The web server and the Studio MCP share this lock across processes.
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield directory


def _write_project(directory, project, *, create=False):
    payload = json.dumps(project, allow_nan=False, separators=(",", ":")) + "\n"
    _check(len(payload) <= MAX_PROJECT_BYTES, "The project exceeds 1 MiB.")
    target = directory / f"{project['id']}.json"
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(payload)
            file.flush()
            os.fsync(file.fileno())
            if create:
                os.link(temporary, target)
            else:
                os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
    return project


def _recipes(project):
    return {_recipe_json(track["source"]["recipe"]) for track in project["tracks"]
            if track["source"]["kind"] == "recipe"}


def create_project(project):
    _validate_project(project)
    for recipe in _recipes(project):
        _render(recipe)
    with _store_lock() as directory:
        return _write_project(directory, {**project, "id": uuid4().hex, "revision": 1}, create=True)


def update_project(identifier, project):
    _id(identifier)
    _check(isinstance(project, dict), "A project must be a JSON object.")
    project = project.copy()
    _check(project.pop("id", identifier) == identifier, "The project ID cannot change.")
    supplied_revision = project.pop("revision", None)
    _range(supplied_revision, 1, 2**53 - 2, "Revision", integer=True)
    _validate_project(project)
    current = read_project(identifier)
    if current["revision"] != supplied_revision:
        raise ProjectConflict("This project has changed. Reopen it to load the latest version.")
    # The engine also rejects inaudible filter settings during synthesis.
    for recipe in _recipes(project) - _recipes(current):
        _render(recipe)
    with _store_lock() as directory:
        current = read_project(identifier)
        if current["revision"] != supplied_revision:
            raise ProjectConflict("This project has changed. Reopen it to load the latest version.")
        updated = {**project, "id": identifier, "revision": supplied_revision}
        if updated == current:
            return current
        # A rename via MCP can turn 120 into 120.0 and invalidate a prepared Live bank.
        for field in ("bpm", "bars", "tracks"):
            if updated[field] == current[field]:
                updated[field] = current[field]
        updated["revision"] += 1
        return _write_project(directory, updated)


def update_track_effects(identifier, revision, track_id, fx):
    _id(track_id)
    _range(revision, 1, 2**53 - 2, "Revision", integer=True)
    _validate_fx(fx)
    _check(any(key != "automation" for key in fx) or fx.get("automation"),
           "Specify at least one setting or automation lane to update.")
    project = read_project(identifier)
    if project["revision"] != revision:
        raise ProjectConflict("This project has changed. Reopen it before editing effects.")
    track = next((item for item in project["tracks"] if item["id"] == track_id), None)
    _check(track is not None, "Track not found in this project.")
    current = track.get("fx", {})
    track["fx"] = {**current, **fx}
    if "automation" in fx:
        track["fx"]["automation"] = {**current.get("automation", {}), **fx["automation"]}
    return update_project(identifier, project)


def list_sounds():
    root = sounds_dir()
    traces = sound_trace.index(projects_dir())
    sounds = []
    for directory, _, filenames in os.walk(root):
        adjacent_files = set(filenames)
        for filename in filenames:
            path = Path(directory) / filename
            if path.suffix.lower() != ".wav" or path.is_symlink():
                continue
            relative = path.relative_to(root).as_posix()
            try:
                _wav_parts(relative)
                info = path.stat()
            except (ValueError, FileNotFoundError):
                continue
            if S_ISREG(info.st_mode) and 44 <= info.st_size <= MAX_WAV_BYTES:
                sound = {"path": relative, "name": path.stem, "hasRecipe": _recipe_path(root, path) is not None}
                if traces:
                    sound.update(sound_trace.flags(traces, relative, info))
                curves = path.with_suffix(".void-curves.json")
                if curves.name in adjacent_files:
                    try:
                        sound["voidCurves"] = _void_curves(root, curves)
                    except (OSError, ValueError, RecursionError):
                        pass  # The recording remains usable if its optional curve metadata is unavailable.
                sounds.append((info.st_mtime_ns, sound))
    return [sound for _, sound in sorted(sounds, key=lambda entry: entry[0], reverse=True)]


def _sound_path(relative):
    path = sounds_dir()
    for part in _wav_parts(relative):
        path /= part
        if path.is_symlink():
            raise FileNotFoundError("Sound not found.")
    if not path.is_file():
        raise FileNotFoundError("Sound not found.")
    return path


def _recipe_path(root, wav):
    candidates = [wav.with_suffix(".json")]
    if wav.parent == root and root == (Path.home() / ".antipode" / "audio").resolve():
        candidates.append(root.parent / wav.with_suffix(".json").name)
    for path in candidates:
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        if S_ISREG(info.st_mode) and 0 < info.st_size <= MAX_RECIPE_BYTES:
            return path
    return None


def _read_sidecar(base, path):
    raw = sound_trace.read_bytes(base, path.relative_to(base), MAX_RECIPE_BYTES)
    try:
        return json.loads(raw)
    except (ValueError, RecursionError) as error:
        raise ValueError("Invalid sidecar file.") from error


def _void_curves(root, path):
    data = _read_sidecar(root, path)
    _fields(data, "duration lanes", "source automation")
    _range(data["duration"], .01, 300, "Source duration")
    lanes = data["lanes"]
    _check(isinstance(lanes, dict) and lanes and lanes.keys() <= VOID_CURVE_RANGES.keys(),
           "Invalid source parameters.")
    for name, points in lanes.items():
        _check(isinstance(points, list) and 1 <= len(points) <= 128, "Invalid source automation points.")
        previous = -1
        for point in points:
            _fields(point, "at value", "the source point")
            _range(point["at"], 0, data["duration"], "Source position")
            _range(point["value"], *VOID_CURVE_RANGES[name], name)
            _check(point["at"] > previous, "Source automation points must have increasing positions.")
            previous = point["at"]
    return data


def read_sound_trace(relative):
    _wav_parts(relative)
    return sound_trace.read(projects_dir(), sounds_dir(), relative,
                            wav_parts=_wav_parts, recipe_json=_recipe_json)


def read_sound_recipe(relative):
    wav = _sound_path(relative)
    root = sounds_dir()
    path = _recipe_path(root, wav)
    if path is None:
        raise FileNotFoundError("Recipe sidecar not found.")
    recipe = _read_sidecar(root if path.is_relative_to(root) else root.parent, path)
    _render(_recipe_json(recipe))
    return recipe


# A stretched stereo recipe can reach 55 MiB. Keep only the last few renders.
@lru_cache(maxsize=4)
def _render(recipe_json):
    with RENDER_SLOTS, TemporaryDirectory(prefix="antipode-studio-") as directory:
        analysis = AudioEngine(directory).render_recipe(json.loads(recipe_json), "loop.wav")
        return Path(analysis.pop("path")).read_bytes(), analysis


@lru_cache(maxsize=64)
def _cached_wav_analysis(root, relative, version):
    with RENDER_SLOTS:
        return AudioEngine(root).analyze_audio(relative)


@contextmanager
def _open_wav(relative):
    root = sounds_dir()
    with sound_trace.open_regular(root, _sound_path(relative).relative_to(root)) as file:
        size = os.fstat(file.fileno()).st_size
        _check(44 <= size <= MAX_WAV_BYTES, "The WAV file must be between 44 bytes and 64 MiB.")
        yield file, size


def _slugify_stem(name):
    if not isinstance(name, str):
        name = ""
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", name.strip()).strip(".-_")
    if cleaned.lower().endswith(".wav"):
        cleaned = cleaned[:-4].strip(".-_")
    return cleaned[:64] or "antipode-sound"


def _unique_audio_name(stem):
    root = sounds_dir()
    root.mkdir(parents=True, exist_ok=True)
    base = _slugify_stem(stem)
    for index in range(1, 10000):
        candidate = f"{base}.wav" if index == 1 else f"{base}-{index}.wav"
        wav_path = root / candidate
        json_path = wav_path.with_suffix(".json")
        if not wav_path.exists() and not json_path.exists():
            return candidate
    raise ValueError("No available filename in the sound library.")


def analyze_source(payload):
    _check(isinstance(payload, dict), "Invalid analysis request.")
    kind = payload.get("kind")
    if kind == "recipe":
        _, analysis = _render(_recipe_json(payload.get("recipe")))
        return analysis
    if kind == "wav":
        relative = payload.get("path")
        wav_path = _sound_path(relative)
        return _cached_wav_analysis(sounds_dir(), relative, sound_trace.file_version(wav_path.stat()))
    raise ValueError("The analysis source must be a WAV file or recipe.")


def _validate_process_params(payload):
    _fields(payload, "source", "audio processing",
            "gain_db fade_in fade_out fade_curve reverse normalize_db highpass_hz lowpass_hz "
            "spectral_tilt_db stretch stretch_window seed name")
    source = payload["source"]
    _wav_parts(source)
    gain_db = payload.get("gain_db", 0.0)
    fade_in = payload.get("fade_in", 0.0)
    fade_out = payload.get("fade_out", 0.0)
    fade_curve = payload.get("fade_curve", "linear")
    reverse = payload.get("reverse", False)
    normalize_db = payload.get("normalize_db", None)
    highpass_hz = payload.get("highpass_hz", 0.0)
    lowpass_hz = payload.get("lowpass_hz", 20000.0)
    spectral_tilt_db = payload.get("spectral_tilt_db", 0.0)
    stretch = payload.get("stretch", 1.0)
    stretch_window = payload.get("stretch_window", 0.25)
    seed = payload.get("seed", 0)
    _range(gain_db, -60, 24, "Gain")
    _range(fade_in, 0, 300, "Fade-in duration")
    _range(fade_out, 0, 300, "Fade-out duration")
    _check(isinstance(fade_curve, str) and fade_curve in FADE_CURVES,
           "The fade curve must be linear, cosine or exponential.")
    _check(type(reverse) is bool, "The reverse field must be a boolean.")
    _range(highpass_hz, 0, 10000, "High-pass cutoff")
    _range(lowpass_hz, 20, 20000, "Low-pass cutoff")
    _check(highpass_hz < lowpass_hz, "The high-pass cutoff must be below the low-pass cutoff.")
    _range(spectral_tilt_db, -18, 18, "Spectral tilt")
    _range(stretch, 1, 32, "Paulstretch factor")
    _range(stretch_window, 0.05, 2.0, "Paulstretch window")
    _range(seed, 0, 2**32 - 1, "Paulstretch seed", integer=True)
    if normalize_db is not None:
        _range(normalize_db, -60, -1, "Normalization target")
    return source, {key: value for key, value in payload.items() if key not in ("source", "name")}


def process_wav_preview(payload):
    source, params = _validate_process_params(payload)
    with RENDER_SLOTS, TemporaryDirectory(prefix="antipode-process-") as directory:
        root = Path(directory)
        with _open_wav(source) as (original, _), (root / "input.wav").open("wb") as copy:
            copyfileobj(original, copy)
        AudioEngine(root).process_audio("input.wav", "preview.wav", **params)
        return (root / "preview.wav").read_bytes()


def process_wav_save(payload):
    source, params = _validate_process_params(payload)
    stretch = params.get("stretch", 1)
    suffix = f"-ps{stretch:g}x" if stretch > 1 else "-processed"
    output = _unique_audio_name(payload.get("name") or f"{Path(source).stem}{suffix}")
    with RENDER_SLOTS:
        analysis = AudioEngine(sounds_dir()).process_audio(source, output, **params)
    return {"path": output, "name": Path(output).stem, "hasRecipe": False, "analysis": analysis}


def render_recipe_save(payload):
    _fields(payload, "recipe", "the recipe save request", "name")
    recipe = payload["recipe"]
    _recipe_json(recipe)
    output_name = _unique_audio_name(payload.get("name") or "synthesis")
    with RENDER_SLOTS:
        analysis = AudioEngine(sounds_dir()).render_recipe(recipe, output_name, save_recipe=True)
    return {"path": output_name, "name": Path(output_name).stem, "hasRecipe": True, "analysis": analysis}


def _engine_capabilities():
    return {
        "materials": list(MATERIALS),
        "layerAutomation": True,
        "paulstretch": True,
        "maxTracks": MAX_TRACKS,
        "maxBars": MAX_BARS,
    }


class StudioHandler(BaseHTTPRequestHandler):
    server_version = "Antipode-Studio/0.1"
    timeout = 15

    def _headers(self, status, content_type, size):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                         "img-src 'self' data:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()

    def _send(self, status, contents, content_type):
        self._headers(status, content_type, len(contents))
        self.wfile.write(contents)

    def _json(self, status, value):
        self._send(status, json.dumps(value, allow_nan=False).encode(), "application/json; charset=utf-8")

    def _read_json(self, limit):
        if self.headers.get_content_type() != "application/json":
            raise RequestError(415, "The request must use application/json.")
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError as error:
            raise RequestError(411, "The request requires a Content-Length header.") from error
        if not 0 < length <= limit:
            raise RequestError(413, "Invalid request size.")
        raw = self.rfile.read(length)
        _check(len(raw) == length, "Incomplete JSON document.")
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, RecursionError) as error:
            raise ValueError("Invalid JSON document.") from error

    def _handle(self, endpoint):
        try:
            host = self.headers.get("Host", "").lower()
            port = self.server.server_port
            allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
            if port == 80:
                allowed.update(("127.0.0.1", "localhost"))
            origin = self.headers.get("Origin")
            if host not in allowed or (origin is not None and origin != f"http://{host}"):
                raise RequestError(403, "Use the local Studio address to access this interface.")
            target = urlsplit(self.path)
            if target.scheme or target.netloc:
                raise RequestError(400, "Invalid request URL.")
            endpoint(target)
        except RequestError as error:
            self._json(error.status, {"error": str(error)})
        except ProjectConflict as error:
            self._json(409, {"error": str(error)})
        except FileNotFoundError:
            self._json(404, {"error": "File or project not found."})
        except ValueError as error:
            self._json(400, {"error": str(error)})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            return
        except OSError as error:
            self.log_error("Operation failed: %s", error)
            self._json(500, {"error": "Unable to read or write local data."})

    def do_GET(self):
        self._handle(self._get)

    def _get(self, target):
        path = target.path
        if path in STATIC:
            filename, content_type = STATIC[path]
            self._send(200, (WEB / filename).read_bytes(), content_type + ("; charset=utf-8" if content_type.startswith("text/") else ""))
        elif path in ("/api/bootstrap", "/api/library"):
            data = {"projects": list_projects(), "sounds": list_sounds()}
            if path == "/api/bootstrap":
                data["presets"] = list(PRESETS)
                data["presetDetails"] = dict(PRESETS)
                data["capabilities"] = _engine_capabilities()
            self._json(200, data)
        elif path == "/api/live-bank":
            query = parse_qs(target.query).get("project", [])
            _check(len(query) == 1, "Specify exactly one project.")
            self._json(200, live_bank.read(projects_dir(), read_project(query[0])))
        elif path == "/api/live-clip":
            query = parse_qs(target.query, keep_blank_values=True)
            _check(query.keys() == {"project", "clip", "sha256"} and all(len(v) == 1 for v in query.values()),
                   "Specify exactly one Live clip.")
            project = read_project(query["project"][0])
            audio = live_bank.read_clip(projects_dir(), project, query["clip"][0], query["sha256"][0])
            self._send(200, audio, "audio/flac")
        elif path == "/api/projects":
            self._json(200, {"projects": list_projects()})
        elif path.startswith("/api/projects/"):
            self._json(200, read_project(path.removeprefix("/api/projects/")))
        elif path in ("/api/sound", "/api/sound-recipe", "/api/sound-trace"):
            query = parse_qs(target.query).get("path", [])
            _check(len(query) == 1, "A WAV path is required.")
            if path == "/api/sound-trace":
                self._json(200, read_sound_trace(query[0]))
                return
            if path == "/api/sound-recipe":
                self._json(200, read_sound_recipe(query[0]))
                return
            with _open_wav(query[0]) as (file, size):
                self._headers(200, "audio/wav", size)
                copyfileobj(file, self.wfile)
        else:
            raise RequestError(404, "Endpoint not found.")

    def do_POST(self):
        self._handle(self._post)

    def _wiim(self, path):
        if path == "/api/wiim/audio":
            # Keep the per-tab credential out of URLs and access logs.
            if self.headers.get_content_type() != "application/octet-stream":
                raise RequestError(415, "A binary audio stream is required.")
            if self.headers.get("Content-Length") != "23040":
                raise RequestError(400, "Invalid audio block.")
            data = self.rfile.read(23040)
            _check(len(data) == 23040, "Incomplete audio block.")
            return WIIM.send(self.headers.get("X-Studio-Session"), data)
        body = self._read_json(512)
        if path == "/api/wiim/devices":
            _fields(body, "", "WiiM discovery")
            return WIIM.devices()
        if path == "/api/wiim/connect":
            _fields(body, "ip", "the WiiM player")
            _check(isinstance(body["ip"], str), "Invalid WiiM address.")
            return WIIM.connect(body["ip"])
        if path == "/api/wiim/stop":
            _fields(body, "session", "WiiM output")
            return WIIM.stop(body["session"])
        raise RequestError(404, "Endpoint not found.")

    def _post(self, target):
        if target.path == "/api/live/midi":
            self._json(200, live_midi.handle(self._read_json(1024)))
        elif target.path.startswith("/api/wiim/"):
            self._json(200, self._wiim(target.path))
        elif target.path == "/api/projects":
            self._json(201, create_project(self._read_json(MAX_PROJECT_BYTES)))
        elif target.path == "/api/render":
            recipe = self._read_json(MAX_RECIPE_BYTES)
            wav, _ = _render(_recipe_json(recipe))
            self._send(200, wav, "audio/wav")
        elif target.path == "/api/render-save":
            self._json(201, render_recipe_save(self._read_json(MAX_RECIPE_BYTES)))
        elif target.path == "/api/analyze":
            self._json(200, analyze_source(self._read_json(MAX_RECIPE_BYTES)))
        elif target.path == "/api/process-preview":
            self._send(200, process_wav_preview(self._read_json(MAX_RECIPE_BYTES)), "audio/wav")
        elif target.path == "/api/process-apply":
            self._json(201, process_wav_save(self._read_json(MAX_RECIPE_BYTES)))
        else:
            raise RequestError(404, "Endpoint not found.")

    def log_request(self, code="-", size="-"):
        if getattr(self, "path", "") not in ("/api/wiim/audio", "/api/live/midi") or code != 200:
            super().log_request(code, size)

    def do_PUT(self):
        self._handle(self._put)

    def _put(self, target):
        if not target.path.startswith("/api/projects/"):
            raise RequestError(404, "Endpoint not found.")
        identifier = target.path.removeprefix("/api/projects/")
        self._json(200, update_project(identifier, self._read_json(MAX_PROJECT_BYTES)))


def main():
    parser = ArgumentParser(description="Run Antipode Studio locally.")
    parser.add_argument("--port", type=int, default=4318)
    parser.add_argument("--open", action="store_true", help="Open Studio in the browser.")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("The port must be between 0 and 65535.")
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), StudioHandler)
    except OSError as error:
        if error.errno == EADDRINUSE and args.open and _studio_running(args.port):
            webbrowser.open(f"http://127.0.0.1:{args.port}")
            return
        parser.exit(1, f"Could not start Antipode Studio on port {args.port}. {error.strerror}.\n")
    with server:
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"Antipode Studio · {url}", flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            live_midi.close()
            WIIM.close()


def _studio_running(port):
    connection = HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        connection.request("GET", "/api/bootstrap")
        response = connection.getresponse()
        return response.status == 200 and response.getheader("Server", "").startswith("Antipode-Studio/")
    except (OSError, HTTPException):
        return False
    finally:
        connection.close()


if __name__ == "__main__":
    main()
