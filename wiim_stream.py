"""Short-lived, single-receiver radio output. The Studio API stays on loopback."""

from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from secrets import token_urlsafe
from shutil import which
import subprocess
from threading import Condition, Event, Lock, Thread
from time import monotonic

from wiim_dlna import discover, lookup


def _encoder():
    # Finder launches .command files with a different PATH from interactive shells.
    binary = which("ffmpeg") or next((p for p in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg")
                                     if Path(p).is_file()), None)
    if not binary:
        raise ValueError("Streaming to a WiiM requires FFmpeg.")
    return subprocess.Popen([
        binary, "-nostdin", "-v", "error", "-f", "s16le", "-ar", "48000", "-ac", "2",
        "-probesize", "32", "-analyzeduration", "0", "-i", "pipe:0",
        "-c:a", "libmp3lame", "-b:a", "320k", "-reservoir", "0", "-write_xing", "0",
        "-id3v2_version", "0", "-flush_packets", "1", "-f", "mp3", "pipe:1",
    ], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)


class _Radio(BaseHTTPRequestHandler):
    """No file handler, CORS or Studio endpoints on the LAN listener."""
    timeout = 4

    def log_message(self, *args):
        pass  # The path contains an ephemeral capability.

    def do_HEAD(self):
        if self.path != self.server.stream_path or self.server.closed.is_set():
            self.send_error(404)
            return False
        self.send_response(200)
        self.send_header("Content-Type", "audio/mpeg")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.send_header("Accept-Ranges", "none")
        self.send_header("icy-name", "Antipode Studio")
        self.send_header("icy-br", "320")
        self.send_header("transferMode.dlna.org", "Streaming")
        self.send_header("contentFeatures.dlna.org", "DLNA.ORG_PN=MP3;DLNA.ORG_OP=00;DLNA.ORG_CI=0")
        self.end_headers()
        return True

    def do_GET(self):
        radio = self.server
        try:
            if not self.do_HEAD():
                return
            # The renderer may probe and reconnect. Start close to the live edge.
            with radio.ready:
                cursor = max(0, radio.counter - 2)
            while not radio.closed.is_set():
                with radio.ready:
                    radio.ready.wait_for(lambda: radio.counter > cursor or radio.closed.is_set())
                    if radio.closed.is_set():
                        return
                    count = min(radio.counter - cursor, len(radio.frames))
                    data = b"".join(list(radio.frames)[-count:])
                    cursor = radio.counter
                self.wfile.write(data)
                radio.last_sent = monotonic()
        except OSError:
            return


class _Station(ThreadingHTTPServer):
    def __init__(self, device):
        self.device = device
        self.token = token_urlsafe(24)
        self.stream_path = "/" + token_urlsafe(24) + ".mp3"
        self.ready = Condition()
        self.closed = Event()
        self.played = Event()
        self.started = self.last_input = monotonic()
        self.last_sent = None
        self.error = None
        self.writer = Lock()
        self.frames = deque(maxlen=32)
        self.counter = 0
        super().__init__((device.local_ip, 0), _Radio)
        self.url = f"http://{device.local_ip}:{self.server_port}{self.stream_path}"
        try:
            self.encoder = _encoder()
        except Exception:
            self.server_close()
            raise
        self.timeout = .25
        Thread(target=self._listen, daemon=True).start()
        Thread(target=self._pump, daemon=True).start()

    def verify_request(self, request, client_address):
        return client_address[0] == self.device.ip

    def finish(self, error=None):
        with self.ready:
            if not self.closed.is_set():
                self.error = error
                self.closed.set()
                self.ready.notify_all()

    def _listen(self):
        try:
            while not self.closed.is_set():
                self.handle_request()
                now = monotonic()
                if now - self.last_input > 8:
                    self.finish("Studio stopped sending audio.")
                elif now - (self.last_sent or self.started) > (6 if self.last_sent else 15):
                    self.finish("The WiiM is not receiving audio. Check the local network and Mac firewall.")
        finally:
            self.finish()
            self.server_close()
            if self.encoder.poll() is None:
                self.encoder.terminate()
            try:
                self.encoder.wait(timeout=1)
            except subprocess.TimeoutExpired:
                self.encoder.kill()
                self.encoder.wait()
            self.encoder.stdin.close()
            self.encoder.stdout.close()

    def _pump(self):
        try:
            while not self.closed.is_set():
                data = self.encoder.stdout.read(4096)
                if not data:
                    break
                with self.ready:
                    self.frames.append(data)
                    self.counter += 1
                    self.ready.notify_all()
                if self.counter == 1:
                    Thread(target=self._control, daemon=True).start()
        except (OSError, ValueError):
            pass
        finally:
            self.finish("The WiiM audio encoder stopped.")

    def _control(self):
        # Await actual PCM before replacing any existing playback on the receiver.
        if self.closed.is_set():
            return
        try:
            self.device.play(self.url, "Antipode Studio")
            self.played.set()
            self.closed.wait()
        except (OSError, ValueError) as error:
            self.finish(str(error) if isinstance(error, ValueError) else "The WiiM is not responding.")
        finally:
            try:
                self.device.stop(self.url)  # checks current URI before sending Stop
            except (OSError, ValueError):
                pass

    def push(self, data):
        with self.writer:
            if not self.closed.is_set():
                self.last_input = monotonic()
                try:
                    view = memoryview(data)
                    while view:
                        written = self.encoder.stdin.write(view)
                        if not written:
                            raise OSError()
                        view = view[written:]
                except (OSError, ValueError):
                    self.finish("Lost the audio connection to the WiiM.")
            if self.closed.is_set():
                raise ValueError(self.error or "Streaming ended.")
            return {"receiving": self.played.is_set() and self.last_sent is not None}


class WiiMOutput:
    """One route at a time. Never let a tab stop or feed another tab’s stream."""
    def __init__(self):
        self.lock = Lock()
        self.current = None

    def devices(self):
        return {"devices": [{"ip": d.ip, "name": d.name} for d in discover()]}

    def connect(self, ip):
        device = lookup(ip)
        with self.lock:
            if self.current and not self.current.closed.is_set():
                raise ValueError("Another tab is already streaming to the WiiM.")
            self.current = station = _Station(device)
            return {"session": station.token, "name": device.name, "ip": device.ip}

    def send(self, token, data):
        station = self.current
        if not station or station.token != token:
            raise ValueError("The WiiM connection has expired.")
        return station.push(data)

    def stop(self, token):
        station = self.current
        if station and station.token == token:
            station.finish()
        return {"stopped": True}

    def close(self):
        with self.lock:
            station, self.current = self.current, None
        if station:
            station.finish()
