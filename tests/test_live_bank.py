"""Private Live sets, using only temporary synthetic project and clip fixtures."""

import base64
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

import live_bank


def stream_info(rate=48000, channels=2, bits=16, frames=768000):
    """Only STREAMINFO is read by Studio. The browser decodes the audio."""
    packed = rate << 44 | (channels - 1) << 41 | (bits - 1) << 36 | frames
    return b"fLaC\x80\x00\x00\x22" + bytes(10) + packed.to_bytes(8, "big") + bytes(16)


class LiveBankTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.folder = self.root / "live" / "sample"
        self.folder.mkdir(parents=True)
        self.manifest = self.folder / "manifest.json"
        tracks = [dict(id=str(n), name=f"Track {n}", source={"kind": "wav", "path": f"{n}.wav"},
                       loopBars=8, starts=[0], gainDb=-n, pan=0, cutoff=20000, offset=0,
                       reverse=False, muted=False) for n in range(10)]
        self.project = dict(id="sample", revision=2, title="Project", bpm=120, bars=8, tracks=tracks)
        self.bank = dict(version=1, arrangement=live_bank.fingerprint(self.project), clips={})
        for key in live_bank.SLOTS:
            self.clip(key, stream_info() + key.encode())
        self.write()

    def clip(self, key, audio):
        (self.folder / f"{key}.flac").write_bytes(audio)
        self.bank["clips"][key] = dict(label=key, startBar=0, peaks=[0.1] * 96,
                                      sha256=hashlib.sha256(audio).hexdigest())

    def write(self):
        self.manifest.write_text(json.dumps(self.bank))

    def read(self, **fields):
        return live_bank.read(self.root, {**self.project, **fields})

    def test_api_round_trip(self):
        import studio

        (self.root / "sample.json").write_text(json.dumps(self.project))
        handler = studio.StudioHandler.__new__(studio.StudioHandler)
        handler._json = Mock()
        with patch.dict(os.environ, ANTIPODE_STUDIO_PROJECTS=str(self.root)):
            handler._get(urlsplit("/api/live-bank?project=sample"))
            handler._json.assert_called_once_with(200, self.read())
            for query in ("", "project=../sample", "project=sample&project=other"):
                with self.subTest(query=query), self.assertRaises(ValueError):
                    handler._get(urlsplit("/api/live-bank?" + query))
            self.manifest.unlink()
            handler._json.reset_mock()
            handler._get(urlsplit("/api/live-bank?project=sample"))
            handler._json.assert_called_once_with(200, None)

    def test_bound_to_project_and_current_mix_but_not_title(self):
        bank = self.read(title="Another title", revision=3)
        self.assertEqual(bank["title"], "Another title")
        self.assertEqual(bank["projectId"], "sample")
        self.assertEqual(bank["revision"], 3)
        self.assertEqual(bank["bpm"], 120)
        self.assertEqual(len(bank["clips"]), 13)
        for key in ("neb01", "neb03b", "neb10"):
            clip = bank["clips"][key]
            self.assertEqual(set(clip), {"peaks", "label", "gainDb", "bars", "startBar", "duration", "audio"})
            self.assertEqual(base64.b64decode(clip["audio"]), (self.folder / f"{key}.flac").read_bytes())
            self.assertEqual(clip["bars"], 8)
            self.assertEqual(clip["duration"], 16)
        self.assertEqual(bank["clips"]["neb03b"]["gainDb"], -2)
        self.assertEqual(bank["clips"]["neb10"]["gainDb"], -9)
        self.assertIsNone(self.read(bpm=121))
        self.assertIsNone(self.read(bars=9))
        self.assertIsNone(self.read(tracks=self.project["tracks"][::-1]))
        self.project["tracks"][0]["gainDb"] = -12
        self.assertIsNone(self.read())

    def test_no_paths_from_manifest_or_identifiers(self):
        for identifier in ("a/b", "..", "/abs", "a.json", None):
            with self.subTest(identifier=identifier), self.assertRaises(ValueError):
                self.read(id=identifier)
        self.bank["clips"]["neb01"]["file"] = "../secret"
        self.write()
        with self.assertRaises(ValueError):
            self.read()

    def test_missing_oversized_or_corrupt_clip_fails_the_whole_set(self):
        path = self.folder / "neb10.flac"
        path.unlink()
        with self.assertRaises(ValueError):
            self.read()
        path.write_bytes(stream_info() + b"neb11")
        with self.assertRaises(ValueError):
            self.read()
        path.write_bytes(stream_info() + b"neb10")
        for limit, size in (("MAX_BANK", 12 * path.stat().st_size), ("MAX_CLIP", path.stat().st_size - 1)):
            with self.subTest(limit=limit), patch.object(live_bank, limit, size), self.assertRaises(ValueError):
                self.read()

    def test_reject_bad_flac_even_with_matching_digest(self):
        for audio in (b"other", stream_info(frames=1), stream_info(rate=44100),
                      stream_info(channels=1), stream_info(bits=24)):
            self.clip("neb01", audio + b"payload")
            self.write()
            with self.subTest(audio=audio), self.assertRaises(ValueError):
                self.read()

    def test_metadata_bounds(self):
        key = "neb01"
        info = self.bank["clips"][key]
        for edit in (dict(peaks=[0.1]), dict(peaks=[float("nan")] * 96),
                     dict(peaks=[True] * 96), dict(peaks=[1.01] * 96), dict(label=""),
                     dict(startBar=-1), dict(startBar=True), dict(sha256=None)):
            self.bank["clips"][key] = {**info, **edit}
            self.write()
            with self.subTest(field=next(iter(edit))), self.assertRaises(ValueError):
                self.read()
        del self.bank["clips"][key]
        self.write()
        with self.assertRaises(ValueError):
            self.read()
        for raw in (b"null", b"{", b" " * live_bank.MAX_MANIFEST + b"{}", b"[" * 1500):
            self.manifest.write_bytes(raw)
            with self.assertRaises(ValueError):
                self.read()

    def test_never_follow_links(self):
        for path in (self.manifest, self.folder / "neb01.flac", self.folder, self.folder.parent):
            with self.subTest(path=path):
                target = path.rename(path.with_suffix(".other"))
                path.symlink_to(target)
                with self.assertRaises(ValueError):
                    self.read()
                path.unlink()
                target.rename(path)


if __name__ == "__main__":
    unittest.main()
