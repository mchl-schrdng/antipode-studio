"""Smoke-test the stdio companion and the store shared with the web app."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Barrier, Thread
import unittest
from unittest.mock import patch

from mcp import Client
from mcp.client.stdio import StdioServerParameters

from live_bank import fingerprint
from studio import (
    MAX_BARS, MAX_RECIPE_BYTES, MAX_TRACKS, MAX_WAV_BYTES, STATIC, WEB,
    ProjectConflict, StudioHandler, _engine_capabilities, _validate_fx, _validate_project,
    analyze_source, create_project, list_projects, list_sounds, process_wav_preview, process_wav_save,
    read_project, read_sound_recipe, render_recipe_save, update_project,
)


def studio_client(folder):
    launcher = Path(__file__).resolve().parents[1] / "Launch Antipode Studio.command"
    return Client(StdioServerParameters(
        command=str(launcher), args=["--mcp"],
        env={"ANTIPODE_STUDIO_PROJECTS": folder, "ANTIPODE_ENGINE_PYTHON": sys.executable,
             "ANTIPODE_WORKSPACE": str(Path(folder) / "audio")},
    ))


class StudioTest(unittest.IsolatedAsyncioTestCase):
    def test_studio_serves_all_web_modules_and_styles(self):
        expected = {path.relative_to(WEB).as_posix() for path in WEB.rglob("*")
                    if path.suffix in (".html", ".js", ".mjs", ".css", ".svg", ".woff2")}
        self.assertEqual(set(STATIC), {"/", *("/" + path for path in expected)})
        self.assertEqual(STATIC["/"], STATIC["/index.html"])
        for route, (name, _) in STATIC.items():
            if route != "/":
                self.assertEqual(route, "/" + name)

    def test_failed_save_preserves_the_previous_revision(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, ANTIPODE_STUDIO_PROJECTS=folder):
            saved = create_project({"title": "Sample", "bpm": 120, "bars": 8, "tracks": []})
            previous_files = set(Path(folder).iterdir())
            with patch("studio.os.replace", side_effect=OSError), self.assertRaises(OSError):
                update_project(saved["id"], {**saved, "title": "New version"})
            self.assertEqual(read_project(saved["id"]), saved)
            self.assertEqual(set(Path(folder).iterdir()), previous_files)

    def test_only_one_writer_can_commit_a_revision(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, ANTIPODE_STUDIO_PROJECTS=folder):
            base = create_project({"title": "Original", "bpm": 120, "bars": 8, "tracks": []})
            start = Barrier(2, timeout=5)

            def save(title):
                start.wait()
                try:
                    return update_project(base["id"], {**base, "title": title})
                except ProjectConflict:
                    return None

            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(save, ["Studio edit", "Agent edit"]))
            self.assertEqual(results.count(None), 1)
            current = read_project(base["id"])
            self.assertIn(current, results)
            self.assertEqual(current["revision"], base["revision"] + 1)

    def test_bad_effects(self):
        for fx in (
            None, {"unknown": 1}, {"volume": -0.1}, {"volume": 1.1}, {"volume": True},
            {"automation": {"volume": [{"beat": 0, "value": 1.2}]}},
            {"pitch": True}, {"pitch": float("nan")}, {"pitch": -12.1},
            {"delayBeats": True}, {"delayBeats": 1.25}, {"feedback": 0.9}, {"space": -0.1},
            {"phaser": 1.1}, {"filter": -0.1}, {"freeze": True},
            {"resonatorRoot": "H"}, {"resonatorChord": []}, {"dub": 1.1}, {"flanger": False},
            {"cloud": -0.01}, {"cloud": True}, {"cloudSize": 0.01}, {"cloudSize": 0.6},
            {"cloudDensity": 1}, {"cloudDensity": 50}, {"cloudSpray": 1.1}, {"cloudJitter": -1}, {"cloudJitter": 13},
            {"automation": {"cloudSize": []}}, {"automation": {"cloud": [{"beat": 0, "value": 1.2}]}},
            {"automation": {"resonatorChord": []}}, {"automation": {"resonator": [{"beat": 0, "value": -1}]}},
            {"automation": {"freeze": [{"beat": 8, "value": 1.01}]}},
            {"automation": {"pan": []}}, {"automation": {"delay": [{"beat": 4, "value": 2}]}},
            {"automation": {"pitch": [{"beat": 1025, "value": 0}]}},
            {"automation": {"pitch": [{"beat": 2, "value": 0}, {"beat": 2, "value": 0}]}},
            {"automation": {"pitch": [{"beat": 2, "value": 0}, {"beat": 1, "value": 0}]}},
            {"automation": {"pitch": [{"beat": i, "value": 0} for i in range(129)]}},
        ):
            with self.subTest(fx=fx), self.assertRaises(ValueError):
                _validate_fx(fx)

    def test_song_can_end_on_a_beat_in_its_final_bar(self):
        song = {"title": "555", "bpm": 82, "bars": 102.5, "tracks": []}
        _validate_project(song)
        for bars in (102.45, 257, True):
            with self.subTest(bars=bars), self.assertRaises(ValueError):
                _validate_project({**song, "bars": bars})

    def test_source_curves_are_optional_metadata_for_their_recording(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, {"ANTIPODE_WORKSPACE": folder}):
            wav = Path(folder) / "bell.wav"
            wav.write_bytes(bytes(44))
            sidecar = wav.with_suffix(".void-curves.json")
            expected = {"path": "bell.wav", "name": "bell", "hasRecipe": False}
            curve = {"duration": 300, "lanes": {"filter.cutoff": [{"at": 0, "value": 1500}, {"at": 300, "value": 900}]}}
            sidecar.write_text(json.dumps(curve))
            self.assertEqual(list_sounds(), [{**expected, "voidCurves": curve}])
            for invalid in ({"lanes": {}}, {"duration": 300, "lanes": {"level": [{"at": 301, "value": .5}]}},
                            {"duration": 300, "lanes": {"level": [{"at": 10, "value": 0}, {"at": 0, "value": 1}]}},
                            {"duration": 300, "lanes": {"unknown": []}}):
                sidecar.write_text(json.dumps(invalid))
                self.assertEqual(list_sounds(), [expected])
            sidecar.unlink()
            another = Path(folder) / "outside.json"
            another.write_text(json.dumps(curve))
            sidecar.symlink_to(another)
            self.assertEqual(list_sounds(), [expected])

    def test_sidecar_paths(self):
        recipe = {"layers": [{"preset": "tone", "duration": 0.05}], "duration": 0.05}
        with TemporaryDirectory() as folder, patch.dict(os.environ, {"HOME": folder}):
            root = Path(folder) / ".antipode" / "audio"
            root.mkdir(parents=True)
            with patch.dict(os.environ, {"ANTIPODE_WORKSPACE": str(root)}):
                (root / "old.wav").write_bytes(bytes(44))
                outside = root.parent / "old.json"
                outside.write_text(json.dumps(recipe))
                self.assertEqual(read_sound_recipe("old.wav"), recipe)
                mine = root / "nested"
                mine.mkdir()
                (mine / "old.wav").write_bytes(bytes(44))
                self.assertFalse(next(s for s in list_sounds() if s["path"] == "nested/old.wav")["hasRecipe"])
                sidecar = mine / "old.json"
                sidecar.symlink_to(outside)
                with self.assertRaises(FileNotFoundError):
                    read_sound_recipe("nested/old.wav")
                sidecar.unlink()
                sidecar.write_bytes(b"x" * (MAX_RECIPE_BYTES + 1))
                with self.assertRaises(FileNotFoundError):
                    read_sound_recipe("nested/old.wav")
                sidecar.write_text(json.dumps(recipe))
                self.assertEqual(read_sound_recipe("nested/old.wav"), recipe)
                with patch.dict(os.environ, {"ANTIPODE_WORKSPACE": str(mine)}):
                    sidecar.unlink()
                    (root / "old.json").write_text(json.dumps(recipe))
                    with self.assertRaises(FileNotFoundError):
                        read_sound_recipe("old.wav")

    async def test_agent_rejects_number_coercion_and_keeps_bank_on_rename(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, ANTIPODE_STUDIO_PROJECTS=folder):
            track = dict(id="pad", name="Pad", source={"kind": "wav", "path": "pad.wav"},
                         loopBars=8, starts=[0], gainDb=-3, pan=0, cutoff=12000, offset=0,
                         reverse=False, muted=False, fx={"automation": {"volume": [{"beat": 4, "value": 1}]}})
            draft = dict(title="Intro", bpm=120, bars=8, tracks=[track])
            saved = create_project(draft)
            rename = {**draft, "project_id": saved["id"], "revision": 1, "title": "Coda"}
            async with asyncio.timeout(15), studio_client(folder) as client:
                self.assertIn(f"at most {MAX_TRACKS} tracks", client.instructions)
                self.assertIn(f"1–{MAX_BARS} bars", client.instructions)
                for tool in (await client.list_tools()).tools:
                    if tool.name in ("create_studio_project", "update_studio_project"):
                        fields = tool.input_schema["properties"]
                        self.assertEqual(fields["tracks"]["maxItems"], MAX_TRACKS)
                        self.assertEqual(fields["bars"]["maximum"], MAX_BARS)
                        self.assertEqual(fields["bars"]["multipleOf"], 0.25)
                for field in ({"bpm": "120"}, {"bars": True}):
                    result = await client.call_tool("create_studio_project", {**draft, **field})
                    self.assertTrue(result.is_error)
                self.assertEqual(len(list_projects()), 1)
                for revision in (True, "1", 1.0):
                    result = await client.call_tool("update_studio_project", {**rename, "revision": revision})
                    self.assertTrue(result.is_error)
                    result = await client.call_tool("update_studio_track_effects", {
                        "project_id": saved["id"], "track_id": "pad", "revision": revision, "fx": {"pitch": 2}})
                    self.assertTrue(result.is_error)
                self.assertEqual(read_project(saved["id"]), saved)
                result = await client.call_tool("update_studio_project", rename)
                self.assertFalse(result.is_error, result.content)
                updated = read_project(saved["id"])
                self.assertEqual(updated, {**saved, "title": "Coda", "revision": 2})
                self.assertEqual(fingerprint(updated), fingerprint(saved))

    async def test_agent_project_and_revision(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, {"ANTIPODE_STUDIO_PROJECTS": folder}):
            library = Path(folder) / "audio"
            recipe = {"duration": 0.05, "layers": [{"duration": 0.05, "preset": "tone"}]}
            engine = StdioServerParameters(
                command=sys.executable, args=["-m", "antipode.mcp_server", "--workspace", str(library)])
            async with asyncio.timeout(15), Client(engine) as audio:
                voices = await audio.call_tool("list_presets", {})
                self.assertIn("tone", voices.structured_content)
                rendered = await audio.call_tool("render_recipe", {
                    "recipe": recipe, "output": "note.wav", "save_recipe": True})
                self.assertFalse(rendered.is_error, rendered.content)
            async with asyncio.timeout(15), studio_client(folder) as client:
                catalog = await client.list_tools()
                self.assertEqual({t.name for t in catalog.tools}, {"list_studio_projects", "list_studio_sounds",
                    "read_studio_sound_recipe", "read_studio_project", "create_studio_project", "update_studio_project",
                    "update_studio_track_effects"})
                sounds = await client.call_tool("list_studio_sounds", {})
                self.assertEqual(sounds.structured_content["sounds"], [
                    {"path": "note.wav", "name": "note", "hasRecipe": True}])
                sidecar = await client.call_tool("read_studio_sound_recipe", {"path": "note.wav"})
                self.assertEqual(sidecar.structured_content, recipe)
                draft = {
                    "title": "Agent study", "bpm": 96, "bars": 8,
                    "tracks": [{
                        "id": "pad", "name": "Pad",
                        "source": {"kind": "recipe", "recipe": {
                            "duration": 2.5,
                            "layers": [{"preset": "pad", "note": "D3", "duration": 2.5}],
                        }},
                        "loopBars": 1, "starts": [0, 2, 4], "gainDb": -6,
                        "pan": 0, "cutoff": 3500, "offset": 0, "muted": False, "reverse": False,
                    }],
                }
                created = await client.call_tool("create_studio_project", draft)
                self.assertFalse(created.is_error, created.content)
                project_id = created.structured_content["id"]
                saved = read_project(project_id)
                self.assertEqual(saved["tracks"], draft["tracks"])
                with patch("studio._render", side_effect=AssertionError("Unexpected synthesis")):
                    updated = update_project(project_id, {**saved, "title": "Manual edit"})
                self.assertEqual(list_projects()[0]["revision"], updated["revision"])
                bad = {**draft["tracks"][0], "source": {"kind": "recipe", "recipe": {
                    "duration": 0.1, "layers": [{"preset": "broken", "duration": 0.1}]}}}
                invalid = await client.call_tool("create_studio_project", {**draft, "tracks": [bad]})
                self.assertTrue(invalid.is_error)
                invalid = await client.call_tool("update_studio_project", {
                    **draft, "project_id": project_id, "revision": updated["revision"], "tracks": [bad]})
                self.assertTrue(invalid.is_error)
                stale = await client.call_tool("update_studio_project", {
                    "project_id": project_id, "revision": saved["revision"], **draft,
                })
                self.assertTrue(stale.is_error)
                opened = await client.call_tool("read_studio_project", {"project_id": project_id})
                self.assertEqual(opened.structured_content, updated)

                pad = draft["tracks"][0]
                bed = {**pad, "id": "bed", "source": {"kind": "wav", "path": "note.wav"},
                       "fx": {"space": 0.2, "automation": {"delay": [{"beat": 6.5, "value": 0.3}]}}}
                bed.update(loopBars=103, starts=[0])
                created = await client.call_tool("create_studio_project", {**draft, "bars": 102.5, "tracks": [pad, bed]})
                self.assertFalse(created.is_error, created.content)
                target = {"project_id": created.structured_content["id"], "track_id": "bed"}
                curve = [{"beat": 0, "value": 0}, {"beat": 3.5, "value": 7}, {"beat": 32, "value": -2}]
                texture_curve = [{"beat": 3.5, "value": 0}, {"beat": 4, "value": 1}]
                fx = {"volume": 0.9, "pitch": 1, "delayBeats": 0.75, "feedback": 0.35, "phaser": 0.3, "filter": 1, "freeze": 0,
                      "cloud": 0.5, "cloudSize": 0.28, "cloudDensity": 32, "cloudSpray": 0.4, "cloudJitter": 0.5,
                      "resonator": .4, "flanger": .25, "dub": .3, "resonatorRoot": "F#", "resonatorChord": "minor7",
                      "automation": {"volume": [{"beat": 0, "value": 0}, {"beat": 16, "value": 1}, {"beat": 400, "value": 0}],
                                     "pitch": curve, "phaser": texture_curve,
                                     "filter": texture_curve, "freeze": texture_curve, "cloud": texture_curve,
                                     "dub": texture_curve, "flanger": texture_curve,
                                     "resonator": [{"beat": 410, "value": .75}]}}
                result = await client.call_tool("update_studio_track_effects", {**target, "revision": 1, "fx": fx})
                self.assertFalse(result.is_error, result.content)
                expected = {**bed["fx"], **fx, "automation": {**bed["fx"]["automation"], **fx["automation"]}}
                saved = read_project(target["project_id"])
                self.assertEqual(saved["bars"], 102.5)
                self.assertEqual(saved["revision"], 2)
                self.assertEqual(saved["tracks"], [pad, {**bed, "fx": expected}])
                for revision, patch_fx in ((1, {"delay": 0}), (2, {"automation": {"pan": []}}),
                                           (2, {"pitch": False}), (2, {"pitch": 15})):
                    failed = await client.call_tool("update_studio_track_effects", {**target, "revision": revision, "fx": patch_fx})
                    self.assertTrue(failed.is_error, failed.content)
                cleared = await client.call_tool("update_studio_track_effects", {
                    **target, "revision": 2, "fx": {"automation": {"freeze": []}}})
                self.assertFalse(cleared.is_error, cleared.content)
                expected["automation"]["freeze"] = []
                self.assertEqual(cleared.structured_content["tracks"][1]["fx"], expected)
                self.assertEqual(read_project(target["project_id"])["tracks"], [pad, {**bed, "fx": expected}])
                retuned = await client.call_tool("update_studio_track_effects", {
                    **target, "revision": 3, "fx": {"resonatorChord": "sus4"}})
                self.assertEqual(retuned.structured_content["tracks"][1]["fx"], {**expected, "resonatorChord": "sus4"})
                current = retuned.structured_content
                repeated = await client.call_tool("update_studio_track_effects", {
                    **target, "revision": current["revision"], "fx": {"resonatorChord": "sus4"}})
                self.assertEqual(repeated.structured_content, current)

                track = current["tracks"][1].copy()
                track["fxs"] = track.pop("fx")
                for malformed in (track, {**bed, "source": {**bed["source"], "gain": .5}}, {**bed, "muted": "false"}):
                    result = await client.call_tool("update_studio_project", {
                        "project_id": current["id"], "revision": current["revision"], "title": current["title"],
                        "bpm": current["bpm"], "bars": current["bars"], "tracks": [pad, malformed]})
                    self.assertTrue(result.is_error, result.content)
                self.assertEqual(read_project(current["id"]), current)
                manual = update_project(current["id"], {**current, "title": "Manual mix"})
                self.assertEqual(manual["revision"], current["revision"] + 1)

    def test_failed_recipe_save_does_not_leave_an_orphan_wav(self):
        points = [[index / 64, 0] for index in range(64)]
        layer = {"preset": "tone", "duration": 1, "automation": {"pan": points, "level_db": points}}
        recipe = {"duration": 1, "layers": [layer] * 16}
        self.assertLess(len(json.dumps(recipe)), MAX_RECIPE_BYTES)
        self.assertGreater(len(json.dumps(recipe, indent=2)), MAX_RECIPE_BYTES)
        with TemporaryDirectory() as folder, patch.dict(os.environ, ANTIPODE_WORKSPACE=folder):
            with self.assertRaises(ValueError):
                render_recipe_save({"recipe": recipe, "name": "large"})
            self.assertEqual(list(Path(folder).iterdir()), [])

    def test_preview_checks_the_wav_limit_before_copying(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, ANTIPODE_WORKSPACE=folder):
            with (Path(folder) / "limit.wav").open("wb") as stream:
                stream.truncate(MAX_WAV_BYTES + 1)
            with patch.object(Path, "read_bytes", side_effect=AssertionError("Unbounded read")), \
                    patch("studio.copyfileobj", side_effect=AssertionError("Oversized copy")), \
                    self.assertRaises(ValueError):
                process_wav_preview({"source": "limit.wav"})

    def test_analyze_process_and_render_save(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, {"ANTIPODE_WORKSPACE": folder}):
            recipe = {
                "duration": 0.4,
                "seed": 11,
                "peak_db": -6,
                "layers": [
                    {"preset": "pad", "note": "D3", "note_end": "A3", "duration": 0.4, "pan": -0.5, "pan_end": 0.5,
                     "fade_in": 0.02, "fade_out": 0.05, "highpass_hz": 80, "lowpass_hz": 8000, "level_db": -6},
                ],
                "effects": {"drive": 1.5, "reverb_mix": 0.15, "reverb_seconds": 0.4},
            }
            saved = render_recipe_save({"recipe": recipe, "name": "My Pad"})
            self.assertEqual(saved["path"], "My-Pad.wav")
            self.assertTrue(saved["hasRecipe"])
            self.assertTrue((Path(folder) / "My-Pad.wav").is_file())
            self.assertEqual(read_sound_recipe("My-Pad.wav"), recipe)
            # Saving again never overwrites
            saved2 = render_recipe_save({"recipe": recipe, "name": "My Pad"})
            self.assertEqual(saved2["path"], "My-Pad-2.wav")

            # Analyze recipe & WAV
            a_recipe = analyze_source({"kind": "recipe", "recipe": recipe})
            a_wav = analyze_source({"kind": "wav", "path": "My-Pad.wav"})
            self.assertAlmostEqual(a_recipe["duration_seconds"], 0.4, places=2)
            self.assertAlmostEqual(a_wav["peak_dbfs"], -6.0, delta=0.5)
            self.assertIsNotNone(a_wav["spectral_centroid_hz"])

            # Preview & Save process_audio with full parameter set
            preview_bytes = process_wav_preview({
                "source": "My-Pad.wav", "highpass_hz": 120, "lowpass_hz": 4000,
                "gain_db": -2, "fade_in": 0.05, "fade_out": 0.05, "reverse": True, "normalize_db": -3,
            })
            self.assertTrue(preview_bytes.startswith(b"RIFF"))
            applied = process_wav_save({
                "source": "My-Pad.wav", "highpass_hz": 120, "lowpass_hz": 4000,
                "gain_db": 0, "fade_in": 0.05, "fade_out": 0.05, "reverse": True, "normalize_db": -4,
                "name": "pad-clean",
            })
            self.assertEqual(applied["path"], "pad-clean.wav")
            self.assertAlmostEqual(applied["analysis"]["peak_dbfs"], -4.0, delta=0.5)

            # Paulstretch + spectral tilt + slow exponential attack via Studio API
            settings = {
                "source": "My-Pad.wav", "stretch": 4, "stretch_window": 0.2, "seed": 7,
                "spectral_tilt_db": -3, "highpass_hz": 60, "lowpass_hz": 6000,
                "fade_in": 0.3, "fade_out": 0.4, "fade_curve": "exponential", "normalize_db": -3,
            }
            stretched = process_wav_save(settings)
            self.assertEqual(process_wav_preview(settings), (Path(folder) / stretched["path"]).read_bytes())
            self.assertEqual(stretched["path"], "My-Pad-ps4x.wav")
            self.assertAlmostEqual(stretched["analysis"]["duration_seconds"], 1.6, delta=0.05)
            self.assertAlmostEqual(stretched["analysis"]["peak_dbfs"], -3.0, delta=0.5)
            ps_preview = process_wav_preview({
                "source": "My-Pad.wav", "stretch": 2, "stretch_window": 0.15, "fade_curve": "cosine",
            })
            self.assertTrue(ps_preview.startswith(b"RIFF"))

            # Invalid filter / stretch bounds rejected
            for bad_proc in (
                {"source": "My-Pad.wav", "highpass_hz": 5000, "lowpass_hz": 1000},
                {"source": "My-Pad.wav", "stretch": 0.5},
                {"source": "My-Pad.wav", "stretch": 33},
                {"source": "My-Pad.wav", "spectral_tilt_db": 25},
                {"source": "My-Pad.wav", "fade_curve": "cubic"},
            ):
                with self.subTest(bad_proc=bad_proc), self.assertRaises(ValueError):
                    process_wav_preview(bad_proc)

            caps = _engine_capabilities()
            self.assertEqual(caps["maxTracks"], MAX_TRACKS)
            self.assertGreaterEqual(caps["maxTracks"], 24)
            self.assertTrue(caps["paulstretch"])

    def test_read_project_rejects_symlinks_and_directories(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, ANTIPODE_STUDIO_PROJECTS=folder):
            root = Path(folder)
            (root / "folder.json").mkdir()
            (root / "target.txt").write_text("{}", encoding="utf-8")
            (root / "linked.json").symlink_to(root / "target.txt")
            for name in ("folder", "linked", "missing"):
                with self.subTest(name=name), self.assertRaises(FileNotFoundError):
                    read_project(name)

    def test_list_projects_ignores_unreadable_and_corrupt_entries(self):
        with TemporaryDirectory() as folder, patch.dict(os.environ, {"ANTIPODE_STUDIO_PROJECTS": folder}):
            root = Path(folder)
            saved = create_project({"title": "Clean", "bpm": 96, "bars": 8, "tracks": []})
            (root / "corrupt.json").write_text("{not valid json", encoding="utf-8")
            (root / "folder.json").mkdir()
            (root / "denied.json").write_text("{}", encoding="utf-8")
            original_read = read_project

            def flaky_read(identifier):
                if identifier == "denied":
                    raise PermissionError("denied")
                return original_read(identifier)

            with patch("studio.read_project", side_effect=flaky_read):
                projects = list_projects()
            self.assertEqual([p["id"] for p in projects], [saved["id"]])

    def test_http_api_and_security_headers(self):
        with TemporaryDirectory() as folder:
            projects = Path(folder) / "projects"
            audio = Path(folder) / "audio"
            projects.mkdir()
            audio.mkdir()
            env = {"ANTIPODE_STUDIO_PROJECTS": str(projects), "ANTIPODE_WORKSPACE": str(audio)}
            with patch.dict(os.environ, env), patch.object(StudioHandler, "log_message"), \
                    ThreadingHTTPServer(("127.0.0.1", 0), StudioHandler) as server:
                Thread(target=server.serve_forever, daemon=True).start()

                def request(method, path, body=None, headers=None):
                    client = HTTPConnection(*server.server_address, timeout=10)
                    try:
                        client.request(method, path, body, headers or {})
                        response = client.getresponse()
                        return response.status, dict(response.getheaders()), response.read()
                    finally:
                        client.close()

                try:
                    status, headers, body = request("GET", "/")
                    self.assertEqual(status, 200)
                    self.assertIn("text/html", headers["Content-Type"])
                    self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
                    self.assertEqual(headers["Cross-Origin-Resource-Policy"], "same-origin")
                    self.assertEqual(headers["Cache-Control"], "no-store")
                    self.assertIn("default-src 'self'", headers["Content-Security-Policy"])
                    self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
                    self.assertIn(b"Antipode Studio", body)

                    status, _, body = request("GET", "/api/bootstrap")
                    self.assertEqual(status, 200)
                    bootstrap = json.loads(body)
                    self.assertIn("presets", bootstrap)
                    self.assertIn("capabilities", bootstrap)
                    self.assertEqual(bootstrap["projects"], [])

                    recipe = {"duration": 0.25, "seed": 5, "peak_db": -6,
                              "layers": [{"preset": "tone", "note": "D3", "duration": 0.25}]}
                    draft = {
                        "title": "HTTP Smoke", "bpm": 120, "bars": 4,
                        "tracks": [{
                            "id": "lead", "name": "Lead", "source": {"kind": "recipe", "recipe": recipe},
                            "loopBars": 1, "starts": [0, 2], "gainDb": -6, "pan": 0, "cutoff": 12000,
                            "offset": 0, "reverse": False, "muted": False,
                        }],
                    }
                    json_headers = {"Content-Type": "application/json"}
                    status, _, body = request("POST", "/api/projects", json.dumps(draft), json_headers)
                    self.assertEqual(status, 201)
                    created = json.loads(body)
                    self.assertEqual(created["revision"], 1)

                    updated_payload = {
                        **created,
                        "tracks": [{
                            **created["tracks"][0],
                            "fx": {"volume": 0.85, "automation": {"volume": [{"beat": 0, "value": 0}, {"beat": 8, "value": 1}]}},
                        }],
                    }
                    status, _, body = request("PUT", f"/api/projects/{created['id']}",
                                              json.dumps(updated_payload), json_headers)
                    self.assertEqual(status, 200)
                    updated = json.loads(body)
                    self.assertEqual(updated["revision"], 2)
                    self.assertEqual(updated["tracks"][0]["fx"]["automation"]["volume"][1]["value"], 1)

                    status, headers, wav = request("POST", "/api/render", json.dumps(recipe), json_headers)
                    self.assertEqual(status, 200)
                    self.assertEqual(headers["Content-Type"], "audio/wav")
                    self.assertTrue(wav.startswith(b"RIFF"))

                    status, _, body = request("POST", "/api/render-save",
                                              json.dumps({"recipe": recipe, "name": "smoke"}), json_headers)
                    self.assertEqual(status, 201)
                    saved_sound = json.loads(body)
                    self.assertEqual(saved_sound["path"], "smoke.wav")

                    preview_req = {
                        "source": saved_sound["path"], "stretch": 2, "stretch_window": 0.15,
                        "spectral_tilt_db": -3, "fade_in": 0.05, "fade_out": 0.05, "fade_curve": "exponential",
                    }
                    status, headers, preview = request("POST", "/api/process-preview",
                                                       json.dumps(preview_req), json_headers)
                    self.assertEqual(status, 200)
                    self.assertEqual(headers["Content-Type"], "audio/wav")
                    self.assertTrue(preview.startswith(b"RIFF"))

                    # Security boundaries: bad Host, cross-origin Origin, bad Content-Type, oversized payload
                    self.assertEqual(request("GET", "/api/bootstrap", headers={"Host": "evil.example:4318"})[0], 403)
                    self.assertEqual(request("POST", "/api/projects", json.dumps(draft),
                                             {**json_headers, "Origin": "http://evil.example"})[0], 403)
                    self.assertEqual(request("POST", "/api/projects", json.dumps(draft),
                                             {"Content-Type": "text/plain"})[0], 415)
                    self.assertEqual(request("POST", "/api/render", b" " * (MAX_RECIPE_BYTES + 1),
                                             json_headers)[0], 413)
                finally:
                    server.shutdown()


if __name__ == "__main__":
    unittest.main()
