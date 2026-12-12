"""The local Studio API and its shared, versioned project store."""

from argparse import ArgumentParser
from contextlib import contextmanager
from errno import EADDRINUSE
import fcntl
from functools import lru_cache
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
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
import wave
import webbrowser

import numpy as np

from antipode.engine import AudioEngine, PRESETS
from antipode.synthesis import fade as _antipode_fade, spectral_filter as _spectral_filter

try:
    from antipode.materials import _BODIES as _MATERIAL_BODIES
    MATERIALS = tuple(_MATERIAL_BODIES)
except ImportError:
    MATERIALS = ()

try:
    import antipode.motion as _antipode_motion  # noqa: F401
    HAS_LAYER_AUTOMATION = True
except ImportError:
    HAS_LAYER_AUTOMATION = False

HAS_GUITAR = hasattr(AudioEngine, "render_guitar_riff")


WEB = Path(__file__).resolve().parent / "web"
STATIC = {
    "/": ("index.html", "text/html"),
    "/index.html": ("index.html", "text/html"),
    "/style.css": ("style.css", "text/css"),
    "/app.js": ("app.js", "text/javascript"),
    "/library.js": ("library.js", "text/javascript"),
    "/recipes.js": ("recipes.js", "text/javascript"),
    "/effects.js": ("effects.js", "text/javascript"),
    "/timeline-curves.js": ("timeline-curves.js", "text/javascript"),
    "/pitch.js": ("pitch.js", "text/javascript"),
    "/texture.js": ("texture.js", "text/javascript"),
    "/grains.js": ("grains.js", "text/javascript"),
    "/assets/mark.svg": ("assets/mark.svg", "image/svg+xml"),
    "/assets/space-grotesk-latin.woff2": ("assets/space-grotesk-latin.woff2", "font/woff2"),
    "/shell.js": ("shell.js", "text/javascript"),
    "/audio.js": ("audio.js", "text/javascript"),
    "/sound-studio.js": ("sound-studio.js", "text/javascript"),
}
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,64}")
MAX_TRACKS = 24
PROJECT_FIELDS = "title bpm bars tracks"
TRACK_FIELDS = "id name source loopBars starts gainDb pan cutoff offset reverse muted"
FX_RANGES = {"pitch": (-12, 12), "delay": (0, 1), "space": (0, 1),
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
MAX_RECIPE_BYTES = 64 * 1024
MAX_WAV_BYTES = 64 * 1024 * 1024
RENDER_SLOTS = BoundedSemaphore(2)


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
           f"{label} doit contenir de 1 à 100 caractères.")


def _fields(value, names, label, optional=""):
    required = set(names.split())
    allowed = required.union(optional.split())
    _check(isinstance(value, dict) and required <= value.keys() <= allowed,
           f"Champs manquants ou inconnus pour {label}. Champs acceptés : {', '.join(sorted(allowed))}.")


def _range(value, minimum, maximum, label, *, integer=False):
    types = (int,) if integer else (int, float)
    _check(type(value) in types and minimum <= value <= maximum,
           f"{label} doit être compris entre {minimum} et {maximum}.")


def _id(value):
    _check(isinstance(value, str) and IDENTIFIER.fullmatch(value), "Identifiant invalide.")
    return value


def _wav_parts(value):
    _check(isinstance(value, str) and 0 < len(value) <= 1024 and
           not any(character in value for character in "\0\\:"), "Chemin WAV invalide.")
    path = PurePosixPath(value)
    _check(not path.is_absolute() and path.as_posix() == value and ".." not in path.parts and
           path.suffix.lower() == ".wav", "Utilise un chemin WAV relatif à la sonothèque Antipode.")
    return path.parts


def _recipe_json(recipe):
    _check(isinstance(recipe, dict) and set(recipe) <= {"duration", "layers", "seed", "peak_db", "effects"},
           "Recette Antipode invalide.")
    _range(recipe.get("duration"), 0.02, 30, "La durée de la recette")
    layers = recipe.get("layers")
    _check(isinstance(layers, list) and 1 <= len(layers) <= 16, "Une recette contient de 1 à 16 couches.")
    try:
        encoded = json.dumps(recipe, sort_keys=True, allow_nan=False, separators=(",", ":"))
    except (ValueError, TypeError, RecursionError) as error:
        raise ValueError("Recette Antipode invalide.") from error
    _check(len(encoded) <= MAX_RECIPE_BYTES, "La recette Antipode dépasse 64 Kio.")
    return encoded


def _validate_fx(fx):
    lane_names = " ".join(FX_RANGES)
    _fields(fx, "", "les effets", lane_names +
            " delayBeats feedback resonatorRoot resonatorChord cloudSize cloudDensity cloudSpray cloudJitter automation")
    if "resonatorRoot" in fx:
        _check(fx["resonatorRoot"] in get_args(ResonatorRoot), "Tonique du résonateur inconnue.")
    if "resonatorChord" in fx:
        _check(fx["resonatorChord"] in get_args(ResonatorChord), "Accord du résonateur inconnu.")
    for key, bounds in FX_RANGES.items():
        if key in fx:
            _range(fx[key], *bounds, key)
    if "cloudSize" in fx:
        _range(fx["cloudSize"], 0.015, 0.5, "La taille des grains")
    if "cloudDensity" in fx:
        _range(fx["cloudDensity"], 2, 48, "La densité du nuage")
    if "cloudSpray" in fx:
        _range(fx["cloudSpray"], 0, 1, "La dispersion du nuage")
    if "cloudJitter" in fx:
        _range(fx["cloudJitter"], 0, 12, "Le désaccord du nuage")
    if "feedback" in fx:
        _range(fx["feedback"], 0, 0.85, "Le feedback")
    if "delayBeats" in fx:
        beats = fx["delayBeats"]
        _check(type(beats) in (int, float) and beats in DELAY_BEATS,
               "Le délai doit durer 0,25, 0,5, 0,75, 1, 1,5 ou 2 temps.")
    lanes = fx.get("automation", {})
    _fields(lanes, "", "les courbes d’effets", lane_names)
    for key, points in lanes.items():
        _check(isinstance(points, list) and len(points) <= 128, "Une courbe accepte jusqu’à 128 points.")
        previous = -1
        for point in points:
            _fields(point, "beat value", "le point d’automation")
            _range(point["beat"], 0, MAX_BARS * 4, "La position en temps")
            _range(point["value"], *FX_RANGES[key], key)
            _check(point["beat"] > previous, "Les points doivent être triés par temps et avoir des positions distinctes.")
            previous = point["beat"]


def _validate_project(project):
    _fields(project, PROJECT_FIELDS, "la session")
    _name(project["title"], "Le titre")
    _range(project["bpm"], 40, 200, "Le tempo")
    _range(project["bars"], 1, MAX_BARS, "Le nombre de mesures")
    _check(project["bars"] * 4 % 1 == 0, "La fin du morceau doit tomber sur un temps.")
    tracks = project["tracks"]
    _check(isinstance(tracks, list) and len(tracks) <= MAX_TRACKS, f"Une session contient jusqu’à {MAX_TRACKS} pistes.")
    ids = set()
    for track in tracks:
        _fields(track, TRACK_FIELDS, "la piste", "fx")
        if "fx" in track:
            _validate_fx(track["fx"])
        identifier = _id(track["id"])
        _check(identifier not in ids, "Deux pistes ont le même identifiant.")
        ids.add(identifier)
        _name(track["name"], "Le nom de piste")
        loop = track["loopBars"]
        _range(loop, 1, MAX_BARS, "La longueur du clip en mesures", integer=True)
        starts = track["starts"]
        _check(isinstance(starts, list) and len(starts) <= MAX_BARS, "Placements de boucle invalides.")
        _check(all(type(start) is int and 0 <= start < project["bars"] and start % loop == 0 for start in starts),
               "Les boucles commencent sur la grille et dans la session.")
        _check(len(starts) == len(set(starts)), "Deux boucles occupent le même emplacement.")
        _range(track["gainDb"], -36, 6, "Le gain")
        _range(track["pan"], -1, 1, "Le panoramique")
        _range(track["cutoff"], 80, 20000, "La fréquence de coupure")
        _range(track["offset"], 0, 300, "Le décalage de lecture")
        _check(type(track["reverse"]) is bool and type(track["muted"]) is bool, "Inverse et muet sont des booléens.")
        source = track["source"]
        kind = source.get("kind") if isinstance(source, dict) else None
        if kind == "recipe":
            _fields(source, "kind recipe", "la source")
            _recipe_json(source["recipe"])
        elif kind == "wav":
            _fields(source, "kind path", "la source")
            _wav_parts(source["path"])
        else:
            raise ValueError("Une piste utilise une recette Antipode ou un fichier WAV.")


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
        except (ValueError, FileNotFoundError):
            continue
        summaries.append((modified, project))
    return [project for _, project in sorted(summaries, key=lambda entry: entry[0], reverse=True)]


def read_project(identifier):
    path = projects_dir() / f"{_id(identifier)}.json"
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError("Session introuvable.")
    with path.open("rb") as file:
        raw = file.read(MAX_PROJECT_BYTES + 1)
    _check(len(raw) <= MAX_PROJECT_BYTES, "La session dépasse 1 Mio.")
    try:
        project = json.loads(raw)
    except (ValueError, RecursionError) as error:
        raise ValueError("Fichier de session invalide.") from error
    _fields(project, f"{PROJECT_FIELDS} id revision", "la session enregistrée")
    _check(project["id"] == identifier, "L’identifiant du fichier de session est invalide.")
    _range(project["revision"], 1, 2**53 - 1, "La révision", integer=True)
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
    _check(len(payload) <= MAX_PROJECT_BYTES, "La session dépasse 1 Mio.")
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
    _check(isinstance(project, dict), "Une session doit être un objet JSON.")
    project = project.copy()
    _check(project.pop("id", identifier) == identifier, "L’identifiant de session ne peut pas être modifié.")
    supplied_revision = project.pop("revision", None)
    _range(supplied_revision, 1, 2**53 - 2, "La révision", integer=True)
    _validate_project(project)
    current = read_project(identifier)
    if current["revision"] != supplied_revision:
        raise ProjectConflict("La session a changé. Rouvre-la pour retrouver la dernière version.")
    # The engine also rejects inaudible filter settings during synthesis.
    for recipe in _recipes(project) - _recipes(current):
        _render(recipe)
    with _store_lock() as directory:
        current = read_project(identifier)
        if current["revision"] != supplied_revision:
            raise ProjectConflict("La session a changé. Rouvre-la pour retrouver la dernière version.")
        updated = {**project, "id": identifier, "revision": supplied_revision}
        if updated == current:
            return current
        updated["revision"] += 1
        return _write_project(directory, updated)


def update_track_effects(identifier, revision, track_id, fx):
    _id(track_id)
    _range(revision, 1, 2**53 - 2, "La révision", integer=True)
    _validate_fx(fx)
    _check(any(key != "automation" for key in fx) or fx.get("automation"),
           "Indique au moins un réglage ou une courbe à modifier.")
    project = read_project(identifier)
    if project["revision"] != revision:
        raise ProjectConflict("La session a changé. Rouvre-la avant de modifier ses effets.")
    track = next((item for item in project["tracks"] if item["id"] == track_id), None)
    _check(track is not None, "Piste introuvable dans cette session.")
    current = track.get("fx", {})
    track["fx"] = {**current, **fx}
    if "automation" in fx:
        track["fx"]["automation"] = {**current.get("automation", {}), **fx["automation"]}
    return update_project(identifier, project)


def list_sounds():
    root = sounds_dir()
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
                score_path = path.with_suffix(".score.json")
                if HAS_GUITAR and score_path.name in adjacent_files:
                    try:
                        score_info = score_path.lstat()
                        if S_ISREG(score_info.st_mode) and 0 < score_info.st_size <= MAX_RECIPE_BYTES:
                            sound["hasGuitarScore"] = True
                    except FileNotFoundError:
                        pass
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
            raise FileNotFoundError("Son introuvable.")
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
    # Pin each directory while opening its child, including the final regular file.
    directory = os.open(base, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for component in path.relative_to(base).parts[:-1]:
            child = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(path.name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=directory)
        with os.fdopen(fd, "rb") as file:
            _check(S_ISREG(os.fstat(fd).st_mode), "Document associé invalide.")
            raw = file.read(MAX_RECIPE_BYTES + 1)
    finally:
        os.close(directory)
    _check(len(raw) <= MAX_RECIPE_BYTES, "Le document associé dépasse 64 Kio.")
    try:
        return json.loads(raw)
    except (ValueError, RecursionError) as error:
        raise ValueError("Document associé invalide.") from error


def _void_curves(root, path):
    data = _read_sidecar(root, path)
    _fields(data, "duration lanes", "les courbes VOID")
    _range(data["duration"], .01, 300, "La durée de la source VOID")
    lanes = data["lanes"]
    _check(isinstance(lanes, dict) and lanes and lanes.keys() <= VOID_CURVE_RANGES.keys(),
           "Paramètres de source VOID invalides.")
    for name, points in lanes.items():
        _check(isinstance(points, list) and 1 <= len(points) <= 128, "Points de courbe VOID invalides.")
        previous = -1
        for point in points:
            _fields(point, "at value", "le point de source VOID")
            _range(point["at"], 0, data["duration"], "La position dans la source")
            _range(point["value"], *VOID_CURVE_RANGES[name], name)
            _check(point["at"] > previous, "Les points VOID doivent être ordonnés.")
            previous = point["at"]
    return data


def read_sound_recipe(relative):
    wav = _sound_path(relative)
    if not wav.is_file():
        raise FileNotFoundError("Son introuvable.")
    root = sounds_dir()
    path = _recipe_path(root, wav)
    if path is None:
        raise FileNotFoundError("Recette associée introuvable.")
    recipe = _read_sidecar(root if path.is_relative_to(root) else root.parent, path)
    _render(_recipe_json(recipe))
    return recipe


@lru_cache(maxsize=48)
def _render(recipe_json):
    with RENDER_SLOTS, TemporaryDirectory(prefix="antipode-studio-") as directory:
        engine = AudioEngine(directory)
        wav = engine.render_recipe(json.loads(recipe_json), "loop.wav")
        return Path(wav["path"]).read_bytes()


def _db(value):
    return round(20 * math.log10(value), 3) if value > 0 else None


def _read_pcm16_wav(path):
    info = path.stat()
    _check(S_ISREG(info.st_mode) and 44 <= info.st_size <= MAX_WAV_BYTES,
           "Le fichier WAV doit être un fichier régulier de 64 Mio au maximum.")
    try:
        with path.open("rb") as file, wave.open(file, "rb") as wav:
            channels, width, rate, frames, compression, _ = wav.getparams()
            _check(channels in (1, 2) and width == 2 and compression == "NONE",
                   "Seuls les WAV PCM 16 bits mono ou stéréo sont pris en charge.")
            _check(8000 <= rate <= 48000 and 1 <= frames <= rate * 300,
                   "Le WAV doit durer au plus 300 s entre 8 et 48 kHz.")
            raw = wav.readframes(frames)
            _check(len(raw) == frames * channels * width, "Données WAV tronquées.")
    except (wave.Error, EOFError, RuntimeError) as error:
        raise ValueError(f"Fichier WAV invalide : {error}") from error
    return np.frombuffer(raw, dtype="<i2").reshape(-1, channels).astype(np.float64) / 32768.0, rate


def _measure_samples(samples, rate, path_str=""):
    peak = float(np.max(np.abs(samples)))
    if len(samples) <= 524_288:
        power = np.sum(np.abs(np.fft.rfft(samples, axis=0)) ** 2, axis=1)
        frequencies = np.fft.rfftfreq(len(samples), 1 / rate)
    else:
        # Chunked Welch-style spectrum keeps 3-minute stereo stems instant (< 40 ms).
        block = 16_384
        trimmed = len(samples) - (len(samples) % block)
        framed = samples[:trimmed].reshape(-1, block, samples.shape[1])
        power = np.sum(np.abs(np.fft.rfft(framed, axis=1)) ** 2, axis=(0, 2))
        frequencies = np.fft.rfftfreq(block, 1 / rate)
    power[0] = 0
    total_power = float(np.sum(power))
    channel_rms = np.sqrt(np.mean(samples ** 2, axis=0))
    rms_sum = float(np.sum(channel_rms))
    return {
        "path": path_str,
        "duration_seconds": round(len(samples) / rate, 4),
        "sample_rate": rate,
        "channels": int(samples.shape[1]),
        "frames": int(len(samples)),
        "peak_dbfs": _db(peak),
        "rms_dbfs": _db(float(np.sqrt(np.mean(samples ** 2)))),
        "peak_time_seconds": round(int(np.argmax(np.max(np.abs(samples), axis=1))) / rate, 4) if peak else None,
        "spectral_centroid_hz": round(float(np.sum(frequencies * power) / total_power), 1) if total_power else None,
        "stereo_balance": (
            round(float((channel_rms[1] - channel_rms[0]) / rms_sum), 3)
            if samples.shape[1] == 2 and rms_sum
            else (0.0 if peak else None)
        ),
        "full_scale_samples": int(np.count_nonzero((samples <= -1.0) | (samples >= 32767 / 32768))),
    }


@lru_cache(maxsize=64)
def _cached_wav_analysis(resolved_path, mtime_ns, size, relative):
    wav_path = Path(resolved_path)
    if size <= 8 * 1024 * 1024:
        try:
            return AudioEngine(sounds_dir()).analyze_audio(relative)
        except ValueError:
            pass
    samples, rate = _read_pcm16_wav(wav_path)
    return _measure_samples(samples, rate, str(wav_path))


def _write_pcm16_wav(target, samples, rate):
    _check(np.isfinite(samples).all() and float(np.max(np.abs(samples))) <= 1.0,
           "Le résultat sature (clipping). Réduis le gain ou active la normalisation à -1 dBFS ou moins.")
    pcm = np.clip(np.rint(samples * 32768.0), -32768, 32767).astype("<i2")
    target.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=target.parent, suffix=".tmp", delete=False) as file:
        temporary = Path(file.name)
        try:
            with wave.open(file, "wb") as wav:
                wav.setparams((samples.shape[1], 2, rate, len(samples), "NONE", "not compressed"))
                wav.writeframes(pcm.tobytes())
            os.link(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)


def _slugify_stem(name, fallback="antipode-son"):
    if not isinstance(name, str):
        name = ""
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", name.strip()).strip(".-_")
    if cleaned.lower().endswith(".wav"):
        cleaned = cleaned[:-4].strip(".-_")
    return (cleaned[:64] or fallback)


def _unique_audio_name(stem, suffix=".wav"):
    root = sounds_dir()
    root.mkdir(parents=True, exist_ok=True)
    base = _slugify_stem(stem)
    for index in range(1, 10000):
        candidate = f"{base}{suffix}" if index == 1 else f"{base}-{index}{suffix}"
        wav_path = root / candidate
        json_path = wav_path.with_suffix(".json")
        score_path = wav_path.with_suffix(".score.json")
        if not wav_path.exists() and not json_path.exists() and not score_path.exists():
            return candidate
    raise ValueError("Impossible de trouver un nom de fichier libre dans la sonothèque.")


def _write_sidecar_json(target, payload):
    encoded = json.dumps(payload, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    _check(len(encoded.encode("utf-8")) <= MAX_RECIPE_BYTES, "Le document JSON dépasse 64 Kio.")
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent, suffix=".tmp", delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(encoded)
            file.flush()
            os.fsync(file.fileno())
            os.link(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)


def analyze_source(payload):
    _check(isinstance(payload, dict), "Demande d’analyse invalide.")
    kind = payload.get("kind")
    if kind == "recipe":
        raw_wav = _render(_recipe_json(payload.get("recipe")))
        with TemporaryDirectory(prefix="antipode-analyze-") as directory:
            target = Path(directory) / "render.wav"
            target.write_bytes(raw_wav)
            return AudioEngine(directory).analyze_audio("render.wav")
    if kind == "wav":
        relative = payload.get("path")
        wav_path = _sound_path(relative)
        if not wav_path.is_file():
            raise FileNotFoundError("Son introuvable.")
        info = wav_path.stat()
        return _cached_wav_analysis(str(wav_path), info.st_mtime_ns, info.st_size, relative)
    raise ValueError("Source d’analyse invalide (wav ou recipe attendu).")


def _validate_process_params(payload):
    _fields(payload, "source", "le traitement audio",
            "gain_db fade_in fade_out reverse normalize_db highpass_hz lowpass_hz name")
    source = payload["source"]
    _wav_parts(source)
    gain_db = payload.get("gain_db", 0.0)
    fade_in = payload.get("fade_in", 0.0)
    fade_out = payload.get("fade_out", 0.0)
    reverse = payload.get("reverse", False)
    normalize_db = payload.get("normalize_db", None)
    highpass_hz = payload.get("highpass_hz", 0.0)
    lowpass_hz = payload.get("lowpass_hz", 20000.0)
    _range(gain_db, -60, 24, "Le gain")
    _range(fade_in, 0, 300, "Le fondu d’entrée")
    _range(fade_out, 0, 300, "Le fondu de sortie")
    _check(type(reverse) is bool, "Inverser doit être un booléen.")
    _range(highpass_hz, 0, 10000, "Le coupe-bas")
    _range(lowpass_hz, 20, 20000, "Le coupe-haut")
    _check(highpass_hz < lowpass_hz, "Le coupe-bas doit être inférieur au coupe-haut.")
    if normalize_db is not None:
        _range(normalize_db, -60, -1, "La normalisation")
    return {
        "source": source, "gain_db": gain_db, "fade_in": fade_in, "fade_out": fade_out,
        "reverse": reverse, "normalize_db": normalize_db,
        "highpass_hz": highpass_hz, "lowpass_hz": lowpass_hz,
    }


def _apply_process_samples(samples, rate, params):
    if round(params["fade_in"] * rate) + round(params["fade_out"] * rate) > len(samples):
        raise ValueError("La somme des fondus dépasse la durée du fichier audio.")
    if params["reverse"]:
        samples = samples[::-1].copy()
    if params["highpass_hz"] or params["lowpass_hz"] != 20000:
        samples = _spectral_filter(samples, params["highpass_hz"], params["lowpass_hz"], rate)
    samples = samples * (10 ** (params["gain_db"] / 20))
    _antipode_fade(samples, rate, params["fade_in"], params["fade_out"])
    peak = float(np.max(np.abs(samples)))
    if params["normalize_db"] is not None and peak > 0:
        samples = samples * (10 ** (params["normalize_db"] / 20) / peak)
    return samples


def process_wav_preview(payload):
    params = _validate_process_params(payload)
    wav_path = _sound_path(params["source"])
    if not wav_path.is_file():
        raise FileNotFoundError("Son introuvable.")
    with RENDER_SLOTS, TemporaryDirectory(prefix="antipode-process-") as directory:
        target = Path(directory) / "preview.wav"
        if wav_path.stat().st_size <= 8 * 1024 * 1024:
            try:
                engine = AudioEngine(directory)
                # Copy source into temp workspace so AudioEngine never writes to the real audio dir.
                src_copy = Path(directory) / "input.wav"
                src_copy.write_bytes(wav_path.read_bytes())
                engine.process_audio(
                    "input.wav", "preview.wav",
                    gain_db=params["gain_db"], fade_in=params["fade_in"], fade_out=params["fade_out"],
                    reverse=params["reverse"], normalize_db=params["normalize_db"],
                    highpass_hz=params["highpass_hz"], lowpass_hz=params["lowpass_hz"],
                )
                return target.read_bytes()
            except ValueError as error:
                if "30 seconds" not in str(error) and "8 MiB" not in str(error):
                    raise
        samples, rate = _read_pcm16_wav(wav_path)
        processed = _apply_process_samples(samples, rate, params)
        _write_pcm16_wav(target, processed, rate)
        return target.read_bytes()


def process_wav_save(payload):
    params = _validate_process_params(payload)
    wav_path = _sound_path(params["source"])
    if not wav_path.is_file():
        raise FileNotFoundError("Son introuvable.")
    stem = payload.get("name") or f"{wav_path.stem}-traite"
    output_name = _unique_audio_name(stem)
    root = sounds_dir()
    with RENDER_SLOTS:
        if wav_path.stat().st_size <= 8 * 1024 * 1024:
            try:
                analysis = AudioEngine(root).process_audio(
                    params["source"], output_name,
                    gain_db=params["gain_db"], fade_in=params["fade_in"], fade_out=params["fade_out"],
                    reverse=params["reverse"], normalize_db=params["normalize_db"],
                    highpass_hz=params["highpass_hz"], lowpass_hz=params["lowpass_hz"],
                )
                return {"path": output_name, "name": Path(output_name).stem, "hasRecipe": False, "analysis": analysis}
            except ValueError as error:
                if "30 seconds" not in str(error) and "8 MiB" not in str(error):
                    raise
        samples, rate = _read_pcm16_wav(wav_path)
        processed = _apply_process_samples(samples, rate, params)
        target = root / output_name
        _write_pcm16_wav(target, processed, rate)
        analysis = _measure_samples(processed, rate, str(target))
        return {"path": output_name, "name": target.stem, "hasRecipe": False, "analysis": analysis}


def render_recipe_save(payload):
    _fields(payload, "recipe", "la sauvegarde de recette", "name")
    recipe = payload["recipe"]
    _recipe_json(recipe)
    output_name = _unique_audio_name(payload.get("name") or "synthese")
    root = sounds_dir()
    with RENDER_SLOTS:
        analysis = AudioEngine(root).render_recipe(recipe, output_name)
    sidecar = (root / output_name).with_suffix(".json")
    _write_sidecar_json(sidecar, recipe)
    return {"path": output_name, "name": Path(output_name).stem, "hasRecipe": True, "analysis": analysis}


def read_sound_score(relative):
    _check(HAS_GUITAR, "Le moteur guitare n’est pas activé dans cet environnement Antipode.")
    wav = _sound_path(relative)
    if not wav.is_file():
        raise FileNotFoundError("Son introuvable.")
    root = sounds_dir()
    score_path = wav.with_suffix(".score.json")
    if not score_path.is_file() or score_path.is_symlink():
        raise FileNotFoundError("Partition guitare associée introuvable.")
    return _read_sidecar(root, score_path)


def render_guitar_preview(payload):
    _check(HAS_GUITAR, "Le moteur guitare n’est pas activé dans cet environnement Antipode.")
    _fields(payload, "score", "la partition guitare")
    score = payload["score"]
    _check(isinstance(score, dict), "La partition guitare doit être un objet JSON.")
    with RENDER_SLOTS, TemporaryDirectory(prefix="antipode-guitar-") as directory:
        engine = AudioEngine(directory)
        wav = engine.render_guitar_riff(score, "riff.wav")
        return Path(wav["path"]).read_bytes()


def render_guitar_save(payload):
    _check(HAS_GUITAR, "Le moteur guitare n’est pas activé dans cet environnement Antipode.")
    _fields(payload, "score", "la sauvegarde guitare", "name")
    score = payload["score"]
    _check(isinstance(score, dict), "La partition guitare doit être un objet JSON.")
    output_name = _unique_audio_name(payload.get("name") or "riff-guitare")
    root = sounds_dir()
    with RENDER_SLOTS:
        analysis = AudioEngine(root).render_guitar_riff(score, output_name)
    sidecar = (root / output_name).with_suffix(".score.json")
    _write_sidecar_json(sidecar, score)
    return {"path": output_name, "name": Path(output_name).stem, "hasRecipe": False, "hasGuitarScore": True, "analysis": analysis}


def _engine_capabilities():
    return {
        "materials": list(MATERIALS),
        "layerAutomation": HAS_LAYER_AUTOMATION,
        "guitar": HAS_GUITAR,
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
            raise RequestError(415, "Envoie un document application/json.")
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError as error:
            raise RequestError(411, "La taille du document est requise.") from error
        if not 0 < length <= limit:
            raise RequestError(413, "La taille du document est invalide.")
        raw = self.rfile.read(length)
        _check(len(raw) == length, "Document JSON incomplet.")
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, RecursionError) as error:
            raise ValueError("Document JSON invalide.") from error

    def _handle(self, endpoint):
        try:
            host = self.headers.get("Host", "").lower()
            port = self.server.server_port
            allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
            if port == 80:
                allowed.update(("127.0.0.1", "localhost"))
            origin = self.headers.get("Origin")
            if host not in allowed or (origin is not None and origin != f"http://{host}"):
                raise RequestError(403, "Cette interface est accessible depuis son adresse locale.")
            target = urlsplit(self.path)
            if target.scheme or target.netloc:
                raise RequestError(400, "Adresse de requête invalide.")
            endpoint(target)
        except RequestError as error:
            self._json(error.status, {"error": str(error)})
        except ProjectConflict as error:
            self._json(409, {"error": str(error)})
        except FileNotFoundError:
            self._json(404, {"error": "Fichier ou session introuvable."})
        except ValueError as error:
            self._json(400, {"error": str(error)})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            return
        except OSError as error:
            self.log_error("Operation failed: %s", error)
            self._json(500, {"error": "Impossible de lire ou d’écrire les données locales."})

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
        elif path == "/api/projects":
            self._json(200, {"projects": list_projects()})
        elif path.startswith("/api/projects/"):
            self._json(200, read_project(path.removeprefix("/api/projects/")))
        elif path in ("/api/sound", "/api/sound-recipe", "/api/sound-score"):
            query = parse_qs(target.query).get("path", [])
            _check(len(query) == 1, "Un chemin WAV est requis.")
            if path == "/api/sound-recipe":
                self._json(200, read_sound_recipe(query[0]))
                return
            if path == "/api/sound-score":
                self._json(200, read_sound_score(query[0]))
                return
            sound = _sound_path(query[0])
            if not sound.is_file():
                raise FileNotFoundError
            with sound.open("rb") as file:
                info = os.fstat(file.fileno())
                _check(S_ISREG(info.st_mode) and 44 <= info.st_size <= MAX_WAV_BYTES,
                       "Le fichier WAV doit faire au plus 64 Mio.")
                self._headers(200, "audio/wav", info.st_size)
                copyfileobj(file, self.wfile)
        else:
            raise RequestError(404, "Adresse introuvable.")

    def do_POST(self):
        self._handle(self._post)

    def _post(self, target):
        if target.path == "/api/projects":
            self._json(201, create_project(self._read_json(MAX_PROJECT_BYTES)))
        elif target.path == "/api/render":
            recipe = self._read_json(MAX_RECIPE_BYTES)
            self._send(200, _render(_recipe_json(recipe)), "audio/wav")
        elif target.path == "/api/render-save":
            self._json(201, render_recipe_save(self._read_json(MAX_RECIPE_BYTES)))
        elif target.path == "/api/analyze":
            self._json(200, analyze_source(self._read_json(MAX_RECIPE_BYTES)))
        elif target.path == "/api/process-preview":
            self._send(200, process_wav_preview(self._read_json(MAX_RECIPE_BYTES)), "audio/wav")
        elif target.path == "/api/process-apply":
            self._json(201, process_wav_save(self._read_json(MAX_RECIPE_BYTES)))
        elif target.path == "/api/guitar-preview":
            self._send(200, render_guitar_preview(self._read_json(MAX_RECIPE_BYTES)), "audio/wav")
        elif target.path == "/api/guitar-save":
            self._json(201, render_guitar_save(self._read_json(MAX_RECIPE_BYTES)))
        else:
            raise RequestError(404, "Adresse introuvable.")

    def do_PUT(self):
        self._handle(self._put)

    def _put(self, target):
        if not target.path.startswith("/api/projects/"):
            raise RequestError(404, "Adresse introuvable.")
        identifier = target.path.removeprefix("/api/projects/")
        self._json(200, update_project(identifier, self._read_json(MAX_PROJECT_BYTES)))


def main():
    parser = ArgumentParser(description="Lancer Antipode Studio en local.")
    parser.add_argument("--port", type=int, default=4318)
    parser.add_argument("--open", action="store_true", help="Ouvrir l’interface dans le navigateur.")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("Le port doit être compris entre 0 et 65535.")
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), StudioHandler)
    except OSError as error:
        if error.errno == EADDRINUSE and args.open and _studio_running(args.port):
            webbrowser.open(f"http://127.0.0.1:{args.port}")
            return
        parser.exit(1, f"Impossible de démarrer Antipode Studio sur le port {args.port} : {error.strerror}.\n")
    with server:
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"Antipode Studio · {url}", flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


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
