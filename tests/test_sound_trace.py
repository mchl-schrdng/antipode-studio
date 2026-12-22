"""Integration checks with a temporary Studio, synthetic PCM and no network."""

import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlencode, urlsplit
import wave

import sound_trace
import studio


def _write_wav(path, value=0):
    with wave.open(str(path), "wb") as wav:
        wav.setparams((2, 2, 48000, 0, "NONE", ""))
        wav.writeframes(bytes([value, 0]) * 2 * 4800)
    return _hash(path)


def _hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class SoundTraceTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.library = root / "audio"
        self.projects = root / "projects"
        self.enterContext(patch.dict(os.environ, ANTIPODE_WORKSPACE=str(self.library),
                                     ANTIPODE_STUDIO_PROJECTS=str(self.projects)))
        self.wav = self.library / "sample" / "halo 01.wav"
        self.wav.parent.mkdir(parents=True)
        self.relative = self.wav.relative_to(self.library).as_posix()
        name = hashlib.sha256(self.relative.encode("utf-8")).hexdigest() + ".json"
        self.document = self.projects / "provenance" / name
        self.document.parent.mkdir(parents=True)
        self.data = {
            "version": 1, "sha256": _write_wav(self.wav),
            "fixed": [["Frequency", "537 Hz"]], "note": "Intro",
            "lanes": [{"key": "level", "label": "Gain", "unit": "%", "smooth": True,
                       "points": [[0, 0], [0.1, 1.03]]}], "sources": [],
        }

    def write(self, **fields):
        self.document.write_text(json.dumps({**self.data, **fields}))

    def read(self):
        return studio.read_sound_trace(self.relative)

    def test_api_contract_without_rendering_or_audio_scan(self):
        self.assertEqual(self.read(), {"state": "missing"})
        self.assertNotIn("hasTrace", studio.list_sounds()[0])
        self.write()
        handler = studio.StudioHandler.__new__(studio.StudioHandler)
        handler._json = Mock()
        query = urlencode({"path": self.relative})
        with patch.object(studio, "_render", side_effect=AssertionError), \
                patch.object(hashlib, "file_digest", wraps=hashlib.file_digest) as digest:
            catalog = studio.list_sounds()
            self.assertTrue(catalog[0]["hasTrace"])
            digest.assert_not_called()
            handler._get(urlsplit("/api/sound-trace?" + query))
            handler._json.assert_called_once_with(200, {
                "state": "documented", "duration": 0.1, "fixed": self.data["fixed"],
                "note": "Intro", "lanes": self.data["lanes"], "sources": [],
            })
            self.read()
            digest.assert_called_once()
            self.write(note="Updated intro")
            self.assertNotEqual(catalog[0]["traceToken"], studio.list_sounds()[0]["traceToken"])
            self.assertEqual(self.read()["note"], "Updated intro")
        for extra in ("", query + "&path=double.wav", "path=../bad.wav", "path=/abs.wav"):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                handler._get(urlsplit("/api/sound-trace?" + extra))

    def test_replacing_same_size_wav_even_with_preserved_mtime_invalidates_cache(self):
        self.write()
        self.assertEqual(self.read()["state"], "documented")
        source = {"kind": "wav", "path": self.relative}
        self.assertIsNone(studio.analyze_source(source)["peak_dbfs"])
        token = studio.list_sounds()[0]["traceToken"]
        modified = self.wav.stat().st_mtime_ns
        replacement = self.wav.with_suffix(".tmp")
        digest = _write_wav(replacement, 1)
        os.utime(replacement, ns=(modified, modified))
        replacement.replace(self.wav)
        self.assertIsNotNone(studio.analyze_source(source)["peak_dbfs"])
        self.assertNotEqual(studio.list_sounds()[0]["traceToken"], token)
        self.assertEqual(self.read(), {"state": "stale"})
        self.write(sha256=digest)
        self.assertEqual(self.read()["state"], "documented")

    def test_long_stem_is_documented_without_using_the_dsp_duration_limit(self):
        with wave.open(str(self.wav), "wb") as wav:
            wav.setparams((1, 2, 8000, 0, "NONE", ""))
            wav.writeframes(bytes(8000 * 2 * 313))
        self.write(sha256=_hash(self.wav))
        self.assertEqual(self.read()["duration"], 313)

    def test_invalid_trace_never_blocks_the_recording(self):
        for raw in (b"{", b"x" * (sound_trace.MAX_TRACE_BYTES + 1), b"[" * 1500):
            self.document.write_bytes(raw)
            self.assertEqual(self.read(), {"state": "invalid"})
            self.assertEqual(studio.list_sounds()[0]["path"], self.relative)
        handler = studio.StudioHandler.__new__(studio.StudioHandler)
        handler._headers = Mock()
        handler.wfile = BytesIO()
        handler._get(urlsplit("/api/sound?" + urlencode({"path": self.relative})))
        self.assertEqual(handler.wfile.getvalue(), self.wav.read_bytes())
        self.wav.write_bytes(self.wav.read_bytes()[:-2])
        self.write(sha256=_hash(self.wav))
        self.assertEqual(self.read(), {"state": "invalid"})

    def test_schema(self):
        lane = self.data["lanes"][0]
        for fields in ({"version": True}, {"sha256": "short"}, {"note": "/secret/path"},
                       {"fixed": [["a", 3]]}, {"extra": "private"}, {"lanes": [lane, lane]},
                       {"sources": [1] * 17}, {"lanes": None}):
            with self.subTest(fields=fields):
                self.write(**fields)
                self.assertEqual(self.read(), {"state": "invalid"})
        for fields in ({"points": [[0, 1]]}, {"points": [[0, 0], [0, 1]]}, {"points": [[0, 0], [0.1001, 1]]},
                       {"points": [[0, float("nan")], [0.1, 1]]}, {"points": [[False, 1], [0.1, 1]]},
                       {"points": [[-0.1, 1], [0.1, 1]]}, {"points": [[0, True], [0.1, 1]]}, {"smooth": 1},
                       {"unit": "pan"}, {"unit": "unknown"}, {"key": []},
                       {"points": [[n / 48000, 1] for n in range(4097)]}):
            with self.subTest(field=next(iter(fields))):
                self.write(lanes=[{**lane, **fields}])
                self.assertEqual(self.read(), {"state": "invalid"})
        self.write(lanes=[{**lane, "points": [[0, 0], [4801 / 48000, 1]]}])
        self.assertEqual(self.read()["state"], "documented")

    def test_symlinks_are_not_followed(self):
        self.write()
        for path in (self.document, self.document.parent, self.wav, self.wav.parent):
            with self.subTest(path=path):
                target = path.rename(path.with_suffix(".other"))
                path.symlink_to(target)
                self.assertEqual(self.read(), {"state": "invalid"})
                self.assertFalse(any(s.get("hasTrace") for s in studio.list_sounds()))
                path.unlink()
                target.rename(path)

    def test_sources_fail_independently_and_recheck_recipe_bytes(self):
        wav = self.library / "source.wav"
        recipe = {"duration": 0.1, "layers": [{"preset": "tone", "duration": 0.1}]}
        sidecar = wav.with_suffix(".json")
        sidecar.write_text(json.dumps(recipe))
        source = {"name": "Note", "path": wav.name, "sha256": _write_wav(wav),
                  "recipeSha256": _hash(sidecar)}
        expected = {"name": "Note", "path": wav.name, "recipe": recipe}
        self.write(sources=[source])
        with patch.object(studio.AudioEngine, "render_recipe", side_effect=AssertionError):
            result = self.read()
            self.assertNotIn("partial", result)
            self.assertEqual(result["sources"], [expected])
        for bad in (None, {}, {**source, "path": "../source.wav"}, {**source, "path": str(wav)},
                    {**source, "recipeSha256": "0" * 64}, {**source, "sha256": "0" * 64}):
            with self.subTest(bad=bad):
                self.write(sources=[bad, source])
                result = self.read()
                self.assertEqual(result["state"], "documented")
                self.assertTrue(result["partial"])
                self.assertEqual(result["sources"], [expected])
        self.write(sources=[source])
        sidecar.write_text(json.dumps(recipe, indent=2))
        self.assertTrue(self.read()["partial"])
        for bad in ({"layers": ["noise"]}, {"effects": {"driver": "/private/file"}},
                    {"layers": [{"preset": "unknown", "duration": 0.1}]}):
            sidecar.write_text(json.dumps({**recipe, **bad}))
            self.write(sources=[{**source, "recipeSha256": _hash(sidecar)}])
            self.assertEqual(self.read()["sources"], [])
        sidecar.write_text(json.dumps(recipe))
        self.write(sources=[source])
        target = sidecar.rename(sidecar.with_suffix(".other"))
        sidecar.symlink_to(target)
        self.assertTrue(self.read()["partial"])


if __name__ == "__main__":
    unittest.main()
