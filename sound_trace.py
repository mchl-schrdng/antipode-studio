"""Read-only, content-bound documentation for rendered sounds in Studio.

Only the catalog index uses file names and metadata. Opening a trace verifies
the audio and any linked source pairs, without synthesizing or changing audio.
"""

from collections import OrderedDict
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
from stat import S_ISREG
import struct
from threading import Lock
import wave

from antipode import engine
from antipode.engine import MAX_RECIPE_BYTES, MAX_WAV_BYTES

MAX_TRACE_BYTES = 1024 * 1024
_DIGEST = re.compile(r"[a-f0-9]{64}")
_KEY = re.compile(r"[A-Za-z0-9._-]{1,64}")
_LOCAL_PATH = re.compile(r"(?:^|[\s=:('\"«])(?:/\S|~/|file:|[a-z]:[\\/]|\\)", re.IGNORECASE)
# Like the Studio mixer, percentage lanes store ratios. A gain may exceed unity.
_RANGES = {"%": (0, 4), "dB": (-240, 60), "pan": (-1, 1), "Hz": (0.001, 96000)}
_INVALID = (OSError, EOFError, ValueError, TypeError, OverflowError, RuntimeError,
            struct.error, wave.Error)
_WAV_CACHE = OrderedDict()
_CACHE_LOCK = Lock()


def _require(condition):
    if not condition:
        raise ValueError("Invalid sidecar file.")


@contextmanager
def _directory(base, parts):
    """Pin each parent while opening the next component, rejecting symlinks."""
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    directory = os.open(base, flags)
    try:
        for component in parts:
            child = os.open(component, flags, dir_fd=directory)
            os.close(directory)
            directory = child
        yield directory
    finally:
        os.close(directory)


@contextmanager
def open_regular(base, relative):
    path = Path(relative)
    _require(path.parts and not path.is_absolute() and ".." not in path.parts)
    with _directory(base, path.parts[:-1]) as directory:
        fd = os.open(path.name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=directory)
        with os.fdopen(fd, "rb") as file:
            _require(S_ISREG(os.fstat(fd).st_mode))
            yield file


def file_version(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _filename(relative):
    return hashlib.sha256(relative.encode("utf-8")).hexdigest() + ".json"


def index(projects):
    """A missing or unreadable documentation directory must not break browsing."""
    found = {}
    try:
        with _directory(projects, ("provenance",)) as directory, os.scandir(directory) as entries:
            for entry in entries:
                if not entry.name.endswith(".json") or not _DIGEST.fullmatch(entry.name[:-5]):
                    continue
                try:
                    info = entry.stat(follow_symlinks=False)
                except OSError:
                    continue
                if S_ISREG(info.st_mode):
                    found[entry.name] = file_version(info)
    except OSError:
        pass
    return found


def flags(traces, relative, info):
    try:
        document = traces.get(_filename(relative))
    except UnicodeError:
        return {}
    if document is None:
        return {}
    token = hashlib.sha256(repr((file_version(info), document)).encode("ascii")).hexdigest()[:20]
    return {"hasTrace": True, "traceToken": token}


def read_bytes(root, path, limit):
    with open_regular(root, path) as file:
        raw = file.read(limit + 1)
    _require(0 < len(raw) <= limit)
    return raw


def _wav_identity(root, relative):
    """Keep immutable results only. The lock never spans a file read."""
    with open_regular(root, relative) as file:
        info = os.fstat(file.fileno())
        _require(44 <= info.st_size <= MAX_WAV_BYTES)
        key = file_version(info)
        with _CACHE_LOCK:
            if key in _WAV_CACHE:
                _WAV_CACHE.move_to_end(key)
                return _WAV_CACHE[key]
        with wave.open(file, "rb") as wav:
            channels, width, rate, frames, compression, _ = wav.getparams()
            _require(channels in (1, 2) and width == 2 and compression == "NONE")
            # Studio plays stems longer than Antipode's 300 s DSP limit. The
            # byte cap and the last-frame check bound plain WAV reads instead.
            _require(8000 <= rate <= 48000 and 1 <= frames <= info.st_size // (channels * width))
            wav.setpos(frames - 1)
            _require(len(wav.readframes(1)) == channels * width)
        file.seek(0)
        digest = hashlib.file_digest(file, "sha256").hexdigest()
        _require(key == file_version(os.fstat(file.fileno())))
    result = digest, frames, rate
    with _CACHE_LOCK:
        _WAV_CACHE[key] = result
        if len(_WAV_CACHE) > 256:
            _WAV_CACHE.popitem(last=False)
    return result


def _number(value, low, high):
    _require(type(value) in (float, int) and low <= value <= high)


def _text(value, limit, *, optional=False):
    _require(isinstance(value, str) and len(value) <= limit and (optional or value.strip()))
    _require(all(c.isprintable() or c in "\n\t\u00a0\u202f" for c in value))
    _require(not _LOCAL_PATH.search(value))


def _validate_document(data):
    _require(isinstance(data, dict) and data.keys() ==
             {"version", "sha256", "fixed", "note", "lanes", "sources"})
    _require(type(data["version"]) is int and data["version"] == 1)
    _require(_DIGEST.fullmatch(data["sha256"]))
    _text(data["note"], 2048, optional=True)
    for field, limit in (("fixed", 64), ("lanes", 16), ("sources", 16)):
        _require(isinstance(data[field], list) and len(data[field]) <= limit)
    for pair in data["fixed"]:
        _require(isinstance(pair, list) and len(pair) == 2)
        _text(pair[0], 128)
        _text(pair[1], 512)


def _validate_lanes(lanes, end):
    keys = set()
    for lane in lanes:
        _require(isinstance(lane, dict) and lane.keys() - {"smooth"} ==
                 {"key", "label", "unit", "points"})
        key = lane["key"]
        _require(_KEY.fullmatch(key) and key not in keys)
        keys.add(key)
        _text(lane["label"], 128)
        _require(type(lane.get("smooth", False)) is bool and lane["unit"] in _RANGES)
        bounds = _RANGES[lane["unit"]]
        points = lane["points"]
        _require(isinstance(points, list) and 2 <= len(points) <= 4096)
        previous = -1
        for point in points:
            _require(isinstance(point, list) and len(point) == 2)
            _number(point[0], 0, end)
            _require(previous < point[0])
            _number(point[1], *bounds)
            previous = point[0]


def _validate_recipe(recipe, recipe_json):
    # Reuse Studio's envelope check and Antipode's non-rendering layer parser.
    # An engine lacking the parser can still display the trace without this source.
    recipe_json(recipe)
    prepare = getattr(engine, "_prepare_layer", None)
    _require(callable(prepare))
    seed = recipe.get("seed", 0)
    _require(type(seed) is int and 0 <= seed < 2**32)
    _number(recipe.get("peak_db", -3), -60, -1)
    for index, layer in enumerate(recipe["layers"]):
        prepare(layer, index, recipe["duration"], seed)
    _validate_effects(recipe.get("effects", {}), recipe["duration"])


def _validate_effects(effects, duration):
    # These are the current render_recipe bounds. There is no standalone
    # validation API for effects, and reading provenance must never render.
    bounds = {
        "highpass_hz": (0, 10000), "lowpass_hz": (20, 20000), "spectral_tilt_db": (-18, 18),
        "drive": (1, 12), "delay_seconds": (0.01, 2), "delay_feedback": (0, 0.85),
        "delay_mix": (0, 1), "reverb_seconds": (0.1, 5), "reverb_mix": (0, 1),
        "stretch": (1, 32), "stretch_window": (0.05, 2), "fade_in": (0, 300), "fade_out": (0, 300),
    }
    _require(isinstance(effects, dict) and effects.keys() - {"fade_curve"} <= bounds.keys())
    _require(effects.get("fade_curve", "linear") in ("linear", "cosine", "exponential"))
    for name in bounds.keys() & effects.keys():
        _number(effects[name], *bounds[name])
    _require(effects.get("highpass_hz", 0) < effects.get("lowpass_hz", 20000))
    frames = round(round(duration * engine.SAMPLE_RATE) * effects.get("stretch", 1))
    _require(frames <= 300 * engine.SAMPLE_RATE)
    quarter = frames / (4 * engine.SAMPLE_RATE)
    fade_in = effects.get("fade_in", min(0.005, quarter))
    fade_out = effects.get("fade_out", min(0.08, quarter))
    _require(round(fade_in * engine.SAMPLE_RATE) + round(fade_out * engine.SAMPLE_RATE) <= frames)


def _source(library, source, wav_parts, recipe_json):
    _require(isinstance(source, dict) and source.keys() == {"name", "path", "sha256", "recipeSha256"})
    _text(source["name"], 128)
    _require(_DIGEST.fullmatch(source["sha256"]) and _DIGEST.fullmatch(source["recipeSha256"]))
    path = Path(*wav_parts(source["path"]))
    raw = read_bytes(library, path.with_suffix(".json"), MAX_RECIPE_BYTES)
    _require(hashlib.sha256(raw).hexdigest() == source["recipeSha256"])
    recipe = json.loads(raw)
    _validate_recipe(recipe, recipe_json)
    _require(_wav_identity(library, path)[0] == source["sha256"])
    return {"name": source["name"], "path": source["path"], "recipe": recipe}


def read(projects, library, relative, *, wav_parts, recipe_json):
    try:
        path = Path("provenance") / _filename(relative)
        data = json.loads(read_bytes(projects, path, MAX_TRACE_BYTES))
        _validate_document(data)
        digest, frames, rate = _wav_identity(library, relative)
        if digest != data["sha256"]:
            return {"state": "stale"}
        _validate_lanes(data["lanes"], (frames + 1) / rate)
    except FileNotFoundError:
        return {"state": "missing"}
    except _INVALID:
        return {"state": "invalid"}

    result = {"state": "documented", "duration": frames / rate, "fixed": data["fixed"],
              "note": data["note"], "lanes": data["lanes"], "sources": []}
    for source in data["sources"]:
        try:
            result["sources"].append(_source(library, source, wav_parts, recipe_json))
        except _INVALID:
            result["partial"] = True
    return result
