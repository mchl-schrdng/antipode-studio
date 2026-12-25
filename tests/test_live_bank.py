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


class BankFixture(unittest.TestCase):
    def setup_project(self, count):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.folder = self.root / "live" / "sample"
        self.folder.mkdir(parents=True)
        self.manifest = self.folder / "manifest.json"
        tracks = [dict(id=str(n), name=f"Track {n}", source={"kind": "wav", "path": f"{n}.wav"},
                       loopBars=8, starts=[0], gainDb=-n, pan=0, cutoff=20000, offset=0,
                       reverse=False, muted=False) for n in range(count)]
        self.project = dict(id="sample", revision=2, title="Project", bpm=120, bars=8, tracks=tracks)

    def write(self):
        self.manifest.write_text(json.dumps(self.bank))

    def read(self, **fields):
        return live_bank.read(self.root, {**self.project, **fields})

    def handler(self):
        import studio

        self.enterContext(patch.dict(os.environ, ANTIPODE_STUDIO_PROJECTS=str(self.root)))
        (self.root / "sample.json").write_text(json.dumps(self.project))
        handler = studio.StudioHandler.__new__(studio.StudioHandler)
        handler._json = Mock()
        handler._send = Mock()
        return handler


class LiveBankTest(BankFixture):
    def setUp(self):
        self.setup_project(10)
        self.bank = dict(version=1, arrangement=live_bank.fingerprint(self.project), clips={})
        for key in live_bank.SLOTS:
            self.clip(key, stream_info() + key.encode())
        self.write()

    def clip(self, key, audio):
        (self.folder / f"{key}.flac").write_bytes(audio)
        self.bank["clips"][key] = dict(label=key, startBar=0, peaks=[0.1] * 96,
                                      sha256=hashlib.sha256(audio).hexdigest())

    def test_api_round_trip(self):
        handler = self.handler()
        handler._get(urlsplit("/api/live-bank?project=sample"))
        handler._json.assert_called_once_with(200, self.read())
        for query in ("", "project=../sample", "project=sample&project=other"):
            with self.subTest(query=query), self.assertRaises(ValueError):
                handler._get(urlsplit("/api/live-bank?" + query))
        with self.assertRaises(ValueError):
            live_bank.read_clip(self.root, self.project, "neb01", self.bank["clips"]["neb01"]["sha256"])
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


class MatrixBankTest(BankFixture):
    def setUp(self):
        self.setup_project(8)
        scenes, clips = [], {}
        for index in range(5):
            slots = [100 + index * 8 + i for i in range(8)]
            slots[6] = 106
            scenes.append(dict(name=f"Scene {index + 1}", slots=slots))
            for slot in slots:
                key = f"neb{slot}"
                clips[key] = dict(label=key, gainDb=-3.5, peaks=[0.1] * 96,
                                  sha256=hashlib.sha256(stream_info() + key.encode()).hexdigest())
        self.bank = dict(version=2, arrangement=live_bank.fingerprint(self.project),
                         scenes=scenes, clips=clips, locked=[i == 6 for i in range(8)],
                         macros="highpass grain gesture flanger q freeze cloud gesture".split())
        self.write()
        # A manifest can load before any clip. Only this one is available on disk.
        self.path = self.folder / "neb106.flac"
        self.raw = stream_info() + b"neb106"
        self.path.write_bytes(self.raw)
        self.digest = clips["neb106"]["sha256"]

    def test_api_serves_metadata_and_one_shared_clip_separately(self):
        handler = self.handler()
        handler._get(urlsplit("/api/live-bank?project=sample"))
        status, bank = handler._json.call_args.args
        self.assertEqual(status, 200)
        for field in ("version", "scenes", "locked", "macros"):
            self.assertEqual(bank[field], self.bank[field])
        self.assertEqual(len(bank["clips"]), 36)
        for key, clip in bank["clips"].items():
            self.assertEqual(clip, dict(self.bank["clips"][key], bars=8, duration=16))
        handler._get(urlsplit("/api/live-clip?project=sample&clip=neb106&sha256=" + self.digest))
        handler._send.assert_called_once_with(200, self.raw, "audio/flac")
        with self.assertRaises(ValueError):
            live_bank.read_clip(self.root, self.project, "neb100", bank["clips"]["neb100"]["sha256"])

    def test_api_rejects_ambiguous_queries_and_unknown_or_stale_clips(self):
        handler = self.handler()
        query = "project=sample&clip=neb106&sha256=" + self.digest
        for bad in ("", "project=sample&clip=neb106", query + "&clip=neb106", query + "&project=",
                    query + "&sha256=other", query + "&path=other", query.replace("sample", "../sample"),
                    query.replace("neb106", "neb114"), query.replace("neb106", "../neb106"),
                    query.replace(self.digest, "0" * 64)):
            with self.subTest(query=bad), self.assertRaises(ValueError):
                handler._get(urlsplit("/api/live-clip?" + bad))
        # A file with the old hash is still there after the arrangement has changed.
        self.project["tracks"][0]["muted"] = True
        (self.root / "sample.json").write_text(json.dumps(self.project))
        self.assertIsNone(self.read())
        with self.assertRaises(ValueError):
            handler._get(urlsplit("/api/live-clip?" + query))
        handler._send.assert_not_called()

    def test_matrix_requires_stable_columns_and_exactly_the_referenced_clips(self):
        first, *rest = self.bank["scenes"]
        slots = first["slots"]
        for bad in (slots[:-1], [101, 100, *slots[2:]], [100.0, *slots[1:]], [140, *slots[1:]]):
            with self.subTest(slots=bad), self.assertRaises(ValueError):
                self.bank["scenes"] = [dict(first, slots=bad), *rest]
                self.write()
                self.read()
        self.bank["scenes"] = [first, *rest]
        clips = self.bank["clips"]
        extra = dict(clips, neb114=clips["neb106"])
        missing = {key: info for key, info in clips.items() if key != "neb139"}
        for bad in (extra, missing):
            with self.subTest(count=len(bad)), self.assertRaises(ValueError):
                self.bank["clips"] = bad
                self.write()
                self.read()

    def test_matrix_bounds(self):
        scenes, clips = self.bank["scenes"], self.bank["clips"]
        for edit in (dict(scenes=[]), dict(scenes=scenes * 2), dict(locked=[False] * 7),
                     dict(locked=[0] * 8), dict(macros=["q"] * 9), dict(macros=["?"] * 8),
                     dict(version=True), dict(path="other")):
            with self.subTest(field=next(iter(edit))), self.assertRaises(ValueError):
                self.manifest.write_text(json.dumps({**self.bank, **edit}))
                self.read()
        info = clips["neb106"]
        for edit in (dict(gainDb=True), dict(gainDb=7), dict(gainDb=-61), dict(gainDb=float("nan")),
                     dict(peaks=[]), dict(sha256="wrong"), dict(file="other.flac")):
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                clips["neb106"] = {**info, **edit}
                self.write()
                self.read()
        clips["neb106"] = info
        for edit in (dict(bpm=95), dict(tracks=self.project["tracks"][:-1])):
            with self.subTest(field=next(iter(edit))), self.assertRaises(ValueError):
                self.bank["arrangement"] = live_bank.fingerprint({**self.project, **edit})
                self.write()
                self.read(**edit)

    def test_individual_clip_rechecks_file_integrity_format_size_and_links(self):
        def read_clip():
            return live_bank.read_clip(self.root, self.project, "neb106", self.digest)

        self.path.write_bytes(self.raw + b"changed")
        with self.assertRaises(ValueError):
            read_clip()
        self.path.write_bytes(self.raw)
        with patch.object(live_bank, "MAX_CLIP", len(self.raw) - 1), self.assertRaises(ValueError):
            read_clip()
        target = self.path.rename(self.folder / "other.flac")
        self.path.symlink_to(target)
        with self.assertRaises(ValueError):
            read_clip()
        self.path.unlink()
        wrong_frames = stream_info(frames=1) + b"neb106"
        self.path.write_bytes(wrong_frames)
        self.digest = hashlib.sha256(wrong_frames).hexdigest()
        self.bank["clips"]["neb106"]["sha256"] = self.digest
        self.write()
        with self.assertRaises(ValueError):
            read_clip()


if __name__ == "__main__":
    unittest.main()
