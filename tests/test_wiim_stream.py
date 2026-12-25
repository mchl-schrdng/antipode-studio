"""Loopback only. No command in this test addresses a physical receiver."""
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
import math
from shutil import which
import struct
import subprocess
from threading import Event, Thread
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

import studio
from wiim_stream import WiiMOutput


class Receiver:
    ip = local_ip = "127.0.0.1"
    name = "Test"
    url = None

    def __init__(self):
        self.open = Event()
        self.stopped = Event()

    def play(self, url, title):
        self.url = url
        self.open.set()

    def stop(self, url):
        if self.url == url:
            self.stopped.set()


class StreamTest(unittest.TestCase):
    def setUp(self):
        self.output = WiiMOutput()
        self.device = Receiver()
        mock = patch("wiim_stream.lookup", return_value=self.device)
        mock.start()
        self.addCleanup(mock.stop)
        self.addCleanup(self.close)

    def close(self):
        station = self.output.current
        if station:
            station.finish()
            station.encoder.wait(3)

    def test_api_is_local_and_rejects_bad_packets(self):
        # Exercise the HTTP contract even on machines without FFmpeg.
        with patch.object(studio, "WIIM", self.output), patch("wiim_stream._Station") as station:
            station.return_value.token = "session"
            with ThreadingHTTPServer(("127.0.0.1", 0), studio.StudioHandler) as server:
                thread = Thread(target=server.serve_forever, daemon=True)
                thread.start()
                def post(path, data, **headers):
                    client = HTTPConnection(*server.server_address, timeout=3)
                    try:
                        client.request("POST", "/api/wiim/" + path, data, headers)
                        response = client.getresponse()
                        return response.status, json.loads(response.read())
                    finally:
                        client.close()
                try:
                    headers = {"Content-Type": "application/json"}
                    valid = '{"ip":"192.168.10.43"}'
                    self.assertEqual(post("connect", valid, **headers, Origin="http://example.org")[0], 403)
                    self.assertEqual(post("connect", valid, **headers, Host="192.168.10.43")[0], 403)
                    self.assertEqual(post("connect", valid)[0], 415)
                    self.assertEqual(post("connect", '{"ip":45}', **headers)[0], 400)
                    status, data = post("connect", valid, **headers)
                    self.assertEqual(status, 200)
                    station.assert_called_once_with(self.device)
                    binary = {"Content-Type": "application/octet-stream", "X-Studio-Session": data["session"]}
                    self.assertEqual(post("audio", b"short", **binary)[0], 400)
                    self.assertEqual(post("stop", json.dumps(data), **headers)[0], 400)
                    self.assertEqual(post("stop", json.dumps({"session": data["session"]}), **headers)[0], 200)
                    station.return_value.finish.assert_called_once_with()
                    self.output.close()
                    self.assertIsNone(self.output.current)
                    self.assertFalse(self.device.open.is_set())
                finally:
                    server.shutdown()

    @unittest.skipUnless(which("ffprobe"), "ffprobe is required to verify the MP3 stream")
    def test_radio_only_streams_mp3_to_target_and_stops(self):
        try:
            token = self.output.connect(self.device.ip)["session"]
        except ValueError as error:
            if "FFmpeg" in str(error):
                self.skipTest(str(error))
            raise
        station = self.output.current
        with self.assertRaises(ValueError):
            self.output.connect(self.device.ip)
        chunk = b"".join(struct.pack("<hh", int(1200*math.sin(2*math.pi*i/48)), 0) for i in range(5760))
        with self.assertRaises(ValueError):
            self.output.send("wrong", chunk)
        self.output.stop("wrong")
        self.assertFalse(station.verify_request(None, ("127.0.0.2", 123)))
        self.assertFalse(self.device.open.is_set())
        for _ in range(6):
            self.output.send(token, chunk)
            if self.device.open.wait(.06):
                break
        self.assertTrue(self.device.open.wait(2))
        path = urlsplit(self.device.url).path
        self.assertNotIn(token, path)
        for method, target, status in [("GET", "/api/projects", 404), ("HEAD", path, 200)]:
            client = HTTPConnection(*station.server_address, timeout=2)
            client.request(method, target)
            with client.getresponse() as response:
                self.assertEqual(response.status, status)
                response.read()
            client.close()
        client = HTTPConnection(*station.server_address, timeout=3)
        client.request("GET", path)
        with client.getresponse() as response:
            self.assertEqual(response.getheader("Content-Type"), "audio/mpeg")
            for _ in range(12):
                last = self.output.send(token, chunk)
                time.sleep(.015)
            self.assertTrue(last["receiving"])
            frames = response.read(38400)
        client.close()
        self.output.stop(token)
        self.assertTrue(self.device.stopped.wait(1))
        with self.assertRaises(ValueError):
            self.output.send(token, chunk)
        probe = subprocess.check_output(["ffprobe", "-v", "error", "-f", "mp3", "-show_entries",
            "stream=codec_name,channels,sample_rate,bit_rate", "-of", "json", "-"], input=frames)
        stream = json.loads(probe)["streams"][0]
        self.assertEqual((stream["codec_name"], stream["channels"], stream["sample_rate"], stream["bit_rate"]),
                         ("mp3", 2, "48000", "320000"))
