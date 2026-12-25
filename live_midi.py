"""Opt-in Launch Control XL 3 support for a local Studio tab.

The HTTP server owns the lease. Only a short-lived, isolated Python process
loads CoreMIDI, so a native failure cannot interrupt playback or the recorder.
The child receives no session token and never logs packets. Only an explicit
DAW connection sends the temporary mode handshake and Focus cues on the paired port.
"""

from collections import deque
import ctypes as C
import json
import os
import platform
import re
import secrets
import select
import subprocess
import sys
from threading import Condition, Thread
from time import monotonic

# XL 3 DAW Mixer, bottom row 2–7. Keep the existing cloudLed/cloudFocus
# handshake for older tabs. The client can only toggle the full set.
_FOCUS_LEDS = (
    (30, 21),  # Morph · green
    (31, 5),   # Rift · red
    (32, 13),  # Gong · yellow
    (33, 49),  # Cloud · violet
    (34, 9),   # Spectre · orange
    (35, 41),  # Warp · blue
)


def _error(code):
    message = {
        "invalid": "Invalid MIDI command.",
        "busy": "Another Studio tab is using the Launch Control.",
        "unavailable": "CoreMIDI is unavailable on this computer.",
        "lost": "Controller disconnected. Keyboard controls are still available.",
        "overflow": "Too many MIDI messages. Reconnect the controller to resume.",
    }
    return {"code": code, "error": message[code]}


def _valid(data):
    if not isinstance(data, dict):
        return False
    action = data.get("action")
    if "daw" in data and data["daw"] is not True:
        return False
    if action == "scan":
        return data.keys() in ({"action"}, {"action", "daw"})
    if action == "connect":
        if "daw" in data and not data.get("navigation"):
            return False
        return (data.keys() - {"daw"} in ({"action", "id"}, {"action", "id", "navigation"})
                and isinstance(data.get("navigation", False), bool)
                and isinstance(data["id"], str)
                and re.fullmatch(r"-?[0-9]{1,10}", data["id"]) is not None)
    if action in ("poll", "disconnect"):
        if "cloudFocus" in data and (action != "poll" or not isinstance(data["cloudFocus"], bool)):
            return False
        return (data.keys() - {"cloudFocus"} == {"action", "token"} and isinstance(data["token"], str)
                and data["token"].isascii() and 0 < len(data["token"]) <= 64)
    return False


class _Worker:
    """One bounded JSON request at a time over private pipes, never a socket."""

    def __init__(self):
        if sys.platform != "darwin":
            raise OSError("CoreMIDI requires macOS")
        self.process = subprocess.Popen(
            [sys.executable, "-I", "-B", "-u", os.path.abspath(__file__), "--core-midi"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )

    def request(self, command, timeout):
        self.process.stdin.write(json.dumps(command).encode() + b"\n")
        self.process.stdin.flush()
        deadline = monotonic() + timeout
        line = bytearray()
        fd = self.process.stdout.fileno()
        while len(line) < 65536:
            remaining = deadline - monotonic()
            if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
                raise TimeoutError
            chunk = os.read(fd, 8192)
            if not chunk:
                raise BrokenPipeError
            line.extend(chunk)
            if line.endswith(b"\n"):
                return json.loads(line)
        raise ValueError("Invalid CoreMIDI response")

    def close(self):
        try:
            self.process.stdin.close()  # EOF releases the input port in the child.
        except BrokenPipeError:
            pass
        try:
            self.process.wait(timeout=.5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        finally:
            self.process.stdout.close()


class MidiBridge:
    """Serialize access per Studio server, release the port even on tab crashes."""

    def __init__(self, factory=_Worker, ttl=10):
        self._factory = factory
        self._ttl = ttl
        self._lock = Condition()
        self._token = self._worker = None
        self._daw = False
        self._deadline = 0

    def _release(self):
        worker, self._worker = self._worker, None
        self._token = None
        self._daw = False
        self._lock.notify_all()
        if worker:
            worker.close()

    def close(self):
        with self._lock:
            self._release()

    def _watch(self, token):
        with self._lock:
            while self._token == token:
                remaining = self._deadline - monotonic()
                if remaining <= 0:
                    self._release()
                    return
                self._lock.wait(remaining)

    def handle(self, data):
        if not _valid(data):
            return _error("invalid")
        action = data["action"]
        with self._lock:
            if self._token and self._deadline <= monotonic():
                self._release()
            try:
                if action in ("connect", "scan"):
                    if self._token:
                        return _error("busy")
                    self._worker = self._factory()
                    reply = self._worker.request(data, timeout=3)
                    if action == "scan" or "error" in reply:
                        self._release()
                        return reply
                    self._token = secrets.token_urlsafe(24)
                    self._daw = data.get("daw", False)
                    self._deadline = monotonic() + self._ttl
                    Thread(target=self._watch, args=(self._token,), daemon=True).start()
                    result = {"token": self._token}
                    if self._daw:
                        result["cloudLed"] = True
                    return result

                if not self._token or not secrets.compare_digest(self._token, data["token"]):
                    return _error("lost")
                if action == "disconnect":
                    self._release()
                    return {"ok": True}
                command = {"action": "poll"}
                if "cloudFocus" in data:
                    if not self._daw:
                        return _error("invalid")
                    command["cloudFocus"] = data["cloudFocus"]
                reply = self._worker.request(command, timeout=1)
                if "error" in reply:
                    self._release()
                else:
                    self._deadline = monotonic() + self._ttl
                return reply
            except (OSError, ValueError, RuntimeError):
                self._release()
                return _error("lost" if action == "poll" else "unavailable")


_bridge = MidiBridge()
handle = _bridge.handle
close = _bridge.close


# This section runs in the isolated process. MIDIServices.h packs the list
# header on four bytes. MIDIPacketNext aligns only on ARM. CoreMIDI expands
# running status and delivers complete messages except for SysEx packets.
_CONTROLS = re.compile(rb"[\xb0\xb6\xbf][\x00-\x7f]{2}")
_NAVIGATION = (65, 102, 103, 106, 107)  # Solo/Arm, Track and Page in standalone mode 16.
_ARM = platform.machine().lower().startswith(("arm", "aarch"))


def _controls(address, arm=_ARM, *, navigation=False, daw=False):
    count = C.c_uint32.from_address(address).value
    packet = address + 4
    for _ in range(count):
        size = C.c_uint16.from_address(packet + 8).value
        data = C.string_at(packet + 10, size)
        if data and data[0] >= 0x80 and data[0] != 0xF0:
            for match in _CONTROLS.finditer(data):
                status, cc, value = match[0]
                if daw and status == 0xb6 and cc == 30:
                    yield [status, cc, value]
                    continue
                # DAW buttons use channel 1, continuous controls still use 16.
                # Normalize only the allowed controls for the existing mapper.
                expected = 0xb0 if daw and cc >= 37 else 0xbf
                if status == expected and (5 <= cc <= 52 or (navigation and cc in _NAVIGATION)):
                    yield [0xbf, cc, value]
        packet += 10 + size
        if arm:
            packet = (packet + 3) & ~3


class _Inbox:
    """Never replay a partial burst, which could lose a button release."""

    def __init__(self, *, navigation=False, daw=False):
        self.navigation = navigation
        self.daw = daw
        self.mode = None
        self.ready = Condition()
        self.events = deque(maxlen=1024)
        self.overflow = False

    def receive(self, packets, _port, _source):
        with self.ready:
            if self.overflow:
                return
            try:
                for event in _controls(packets, navigation=self.navigation, daw=self.daw):
                    if event[0] == 0xb6:
                        self.mode = event[2]
                        self.ready.notify()
                        continue
                    if len(self.events) == self.events.maxlen:
                        self.overflow = True
                        break
                    self.events.append(event)
            except Exception:
                # Exceptions must never unwind through the native callback.
                self.overflow = True
            if self.events or self.overflow:
                self.ready.notify()

    def mixer_ready(self):
        with self.ready:
            return self.ready.wait_for(lambda: self.mode == 1, timeout=1)

    def poll(self):
        with self.ready:
            self.ready.wait_for(lambda: self.events or self.overflow, timeout=.2)
            if self.daw and self.mode != 1:
                return _error("lost")
            if self.overflow:
                return _error("overflow")
            events = list(self.events)
            self.events.clear()
            return {"events": events}


def _is_main_input(name):
    model = r"(?:launch[ _-]*control|lc)[ _-]*xl[ _-]*(?:mk[ _-]*)?3(?![0-9])"
    return (re.search(model, name, re.I) is not None
            and re.search(r"daw|din|midiin[ _-]*2", name, re.I) is None)


def _framework(name):
    return C.CDLL(f"/System/Library/Frameworks/{name}.framework/{name}")


def _signature(function, result, *args):
    function.restype = result
    function.argtypes = args


class _CoreMIDI:
    """MIDI 1.0 callback ABI. No arbitrary output or SysEx support."""

    output = None
    _focused = None

    def __init__(self):
        midi = self.midi = _framework("CoreMIDI")
        cf = self.cf = _framework("CoreFoundation")
        ref, pointer, status = C.c_uint32, C.c_void_p, C.c_int32
        self.read_proc = C.CFUNCTYPE(None, pointer, pointer, pointer)
        _signature(cf.CFStringCreateWithCString, pointer, pointer, C.c_char_p, ref)
        _signature(cf.CFStringGetCString, C.c_ubyte, pointer, C.c_char_p, C.c_long, ref)
        _signature(cf.CFRelease, None, pointer)
        _signature(midi.MIDIClientCreate, status, pointer, pointer, pointer, C.POINTER(ref))
        _signature(midi.MIDIGetNumberOfSources, C.c_ulong)
        _signature(midi.MIDIGetSource, ref, C.c_ulong)
        _signature(midi.MIDIGetNumberOfDestinations, C.c_ulong)
        _signature(midi.MIDIGetDestination, ref, C.c_ulong)
        _signature(midi.MIDIEndpointGetEntity, status, ref, C.POINTER(ref))
        _signature(midi.MIDIOutputPortCreate, status, ref, pointer, C.POINTER(ref))
        _signature(midi.MIDISend, status, ref, ref, pointer)
        _signature(midi.MIDIPacketListInit, pointer, pointer)
        _signature(midi.MIDIPacketListAdd, pointer, pointer, C.c_ulong, pointer,
                   C.c_uint64, C.c_ulong, C.c_char_p)
        _signature(midi.MIDIObjectGetIntegerProperty, status, ref, pointer, C.POINTER(C.c_int32))
        _signature(midi.MIDIObjectGetStringProperty, status, ref, pointer, C.POINTER(pointer))
        _signature(midi.MIDIInputPortCreate, status, ref, pointer, self.read_proc, pointer, C.POINTER(ref))
        _signature(midi.MIDIPortConnectSource, status, ref, ref, pointer)
        _signature(midi.MIDIPortDispose, status, ref)
        self.properties = {key: pointer.in_dll(midi, "kMIDIProperty" + key)
                           for key in ("UniqueID", "Offline", "DisplayName", "Name", "Model")}
        self.client, self.port = ref(), ref()
        self.utf8 = 0x08000100
        self.label = cf.CFStringCreateWithCString(None, b"Antipode Live", self.utf8)
        if not self.label or midi.MIDIClientCreate(self.label, None, None, C.byref(self.client)):
            raise OSError

    def _integer(self, source, key):
        value = C.c_int32()
        if not self.midi.MIDIObjectGetIntegerProperty(source, self.properties[key], C.byref(value)):
            return value.value
        return None

    def _string(self, source, key):
        value = C.c_void_p()
        if self.midi.MIDIObjectGetStringProperty(source, self.properties[key], C.byref(value)) or not value:
            return ""
        try:
            buf = C.create_string_buffer(512)
            if self.cf.CFStringGetCString(value, buf, len(buf), self.utf8):
                return buf.value.decode("utf-8")
            return ""
        finally:
            self.cf.CFRelease(value)

    def sources(self):
        for index in range(self.midi.MIDIGetNumberOfSources()):
            source = self.midi.MIDIGetSource(index)
            if not source or self._integer(source, "Offline"):
                continue
            uid = self._integer(source, "UniqueID")
            display = self._string(source, "DisplayName")
            name = self._string(source, "Name")
            model = self._string(source, "Model")
            if uid is not None and _is_main_input(f"{display} {name} {model}"):
                yield str(uid), display or f"{model} {name}".strip(), source

    def _daw_entity(self, endpoint):
        """A DAW endpoint on a Launch Control XL 3, never a DIN or main port."""
        if not endpoint or self._integer(endpoint, "Offline"):
            return None
        model = self._string(endpoint, "Model")
        name = self._string(endpoint, "Name")
        if not _is_main_input(model) or not re.fullmatch(r"DAW (?:In|Out)", name, re.I):
            return None
        entity = C.c_uint32()
        if not self.midi.MIDIEndpointGetEntity(endpoint, C.byref(entity)) and entity.value:
            return entity.value
        return None

    def daw_ports(self):
        # Pair by CoreMIDI entity rather than a label shared by several devices.
        outputs = {}
        for i in range(self.midi.MIDIGetNumberOfDestinations()):
            dest = self.midi.MIDIGetDestination(i)
            entity = self._daw_entity(dest)
            if entity:
                outputs[entity] = dest
        for i in range(self.midi.MIDIGetNumberOfSources()):
            source = self.midi.MIDIGetSource(i)
            dest = outputs.get(self._daw_entity(source))
            if dest:
                uid = self._integer(source, "UniqueID")
                if uid is not None:
                    yield str(uid), self._string(source, "DisplayName"), source, dest

    def _send_daw(self, message):
        packet = C.create_string_buffer(512)
        head = self.midi.MIDIPacketListInit(packet)
        if not self.midi.MIDIPacketListAdd(packet, len(packet), head, 0, len(message), message):
            raise OSError("Could not build a DAW command.")
        if self.midi.MIDISend(self.output, self.destination, packet):
            raise OSError("Could not send a DAW command.")

    def enter_daw(self, destination):
        # Novation XL 3 programmer's DAW mode, USB DAW interface only.
        # These are mode commands, never a write to a Custom Mode slot.
        port = C.c_uint32()
        if self.midi.MIDIOutputPortCreate(self.client, self.label, C.byref(port)):
            raise OSError("Could not open the controller mode port.")
        self.output, self.destination = port, destination
        self._send_daw(bytes((159, 12, 127)))  # Enable DAW.
        self._send_daw(bytes((182, 30, 1)))    # Select DAW Mixer.

    def focus_leds(self, focused):
        if not self.output or self._focused is focused:
            return
        self._focused = focused
        for cc, colour in _FOCUS_LEDS:
            try:
                self._send_daw(bytes((176, cc, colour if focused else 0)))
            except OSError:
                pass  # An LED failure must not block the others or stop input.

    def open(self, source, callback):
        # Keep a strong reference through MIDIPortDispose.
        self.callback = self.read_proc(callback)
        if self.midi.MIDIInputPortCreate(self.client, self.label, self.callback, None, C.byref(self.port)):
            raise OSError
        if self.midi.MIDIPortConnectSource(self.port, source, None):
            raise OSError

    def online(self, source, uid):
        return not self._integer(source, "Offline") and self._integer(source, "UniqueID") == int(uid)

    def close(self):
        if self.output:
            if self._focused:
                self.focus_leds(False)
            try:
                self._send_daw(bytes((159, 12, 0)))  # Return to standalone on EOF or lease expiry.
            except OSError:
                pass  # The device may already be unplugged.
            self.midi.MIDIPortDispose(self.output)
            self.output = None
        if self.port:
            self.midi.MIDIPortDispose(self.port)
        self.cf.CFRelease(self.label)
        # CoreMIDI reclaims its last MIDIClient at process exit.


def _serve(midi, requests):
    command = json.loads(next(requests))
    daw = command.get("daw", False)
    if command["action"] == "scan":
        devices = [{"id": uid, "name": label} for uid, label, _ in midi.sources()]
        if daw:
            devices.extend({"id": uid, "name": label + " · Hold to lock", "daw": True}
                           for uid, label, _, _ in midi.daw_ports())
        yield {"devices": devices}
        return
    uid = command["id"]
    if daw:
        source, destination = next(((src, dst) for key, _, src, dst in midi.daw_ports()
                                    if key == uid), (None, None))
    else:
        source = next((ref for key, _, ref in midi.sources() if key == uid), None)
    if not source:
        yield _error("lost")
        return
    inbox = _Inbox(navigation=command.get("navigation", False), daw=daw)
    midi.open(source, inbox.receive)
    if daw:
        midi.enter_daw(destination)
        if not inbox.mixer_ready():
            yield _error("lost")
            return
        midi.focus_leds(False)  # Only after the Mixer acknowledgement.
    yield {"ok": True}
    check_at = 0
    for request in requests:
        if monotonic() >= check_at:
            if not midi.online(source, uid):
                yield _error("lost")
                return
            check_at = monotonic() + .25
        if daw and inbox.mode == 1:
            # Keep the existing boolean wire format for open Studio tabs.
            focused = json.loads(request).get("cloudFocus")
            if isinstance(focused, bool):
                midi.focus_leds(focused)
        yield inbox.poll()


if __name__ == "__main__" and sys.argv[1:] == ["--core-midi"]:
    driver = _CoreMIDI()
    try:
        for response in _serve(driver, sys.stdin.buffer):
            print(json.dumps(response, separators=(",", ":")), flush=True)
    finally:
        driver.close()
