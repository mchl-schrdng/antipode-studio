"""Simulated CoreMIDI packets and private worker pipes. No device discovery."""

from concurrent.futures import ThreadPoolExecutor
import ctypes as C
import itertools
import json
import struct
import subprocess
import sys
from threading import Event
import unittest
from unittest.mock import Mock, call, patch

import live_midi as midi


def packet_list(*messages, arm=midi._ARM):
    data = struct.pack("<I", len(messages))
    for message in messages:
        data += struct.pack("<QH", 0, len(message)) + message
        if arm:
            data += b"\x00" * (-len(data) % 4)
    return C.create_string_buffer(data)


class PacketTest(unittest.TestCase):
    def test_alignment_and_channel_filtering(self):
        for arm in (True, False):
            with self.subTest(arm=arm):
                packets = packet_list(
                    b"\xbf\x05\x00\xbf\x09\x7f",
                    b"\x90\x18\x44\xbf\x34\x7f\xf8",
                    b"\xb0\x05\x40\xbe\x05\x40\xbf\x04\x00\xbf\x35\x00",
                    b"\xbf\x05\xff\xbf\x05",
                    b"\xf0\x01\x02\xbf\x05\x01\xf7",
                    b"\xbf\x25\x41",
                    arm=arm,
                )
                events = list(midi._controls(C.addressof(packets), arm))
                self.assertEqual(events, [[191, 5, 0], [191, 9, 127], [191, 52, 127], [191, 37, 65]])

    def test_burst_overflow_does_not_deliver_partial_messages(self):
        inbox = midi._Inbox()
        packets = packet_list(b"\xbf\x05\x01" * 1200)
        inbox.receive(C.addressof(packets), None, None)
        self.assertEqual(len(inbox.events), 1024)
        self.assertEqual(inbox.poll()["code"], "overflow")

    def test_main_port_names(self):
        for name in ("LCXL3 1 MIDI", "LCXL3 MIDI In", "Novation Launch Control XL 3",
                     "LaunchControlXL MK3", "Launch-Control XL3 MIDI"):
            self.assertTrue(midi._is_main_input(name), name)
        for name in ("LCXL3 DAW In", "MIDIIN2 (LCXL3 1 MIDI)", "LCXL3 DIN 1", "LCXL30",
                     "Launch Control XL Mk2", "Launchpad Pro", "Unrelated MIDI"):
            self.assertFalse(midi._is_main_input(name), name)


class FakeDriver:
    opened = None
    connected = True
    data = b"\xbf\x25\x7f\xbf\x25\x00\xbf\x41\x7f"

    def sources(self):
        yield "-123", "LCXL3 MIDI", 10

    def open(self, source, receive):
        self.opened = source
        packets = packet_list(self.data)
        receive(C.addressof(packets), None, None)

    def online(self, source, uid):
        return source == self.opened and uid == "-123" and self.connected


class DriverTest(unittest.TestCase):
    def test_online_main_input_only_even_when_daw_marker_is_in_short_name(self):
        driver = object.__new__(midi._CoreMIDI)
        driver.midi = Mock()
        driver.midi.MIDIGetNumberOfSources.return_value = 5
        driver.midi.MIDIGetSource.side_effect = [0, 10, 11, 12, 13]
        driver._integer = lambda ref, key: ref == 11 if key == "Offline" else -ref
        devices = {
            10: {"Name": "MIDI In", "DisplayName": "LCXL3 MIDI In"},
            12: {"Name": "DAW In", "DisplayName": "LCXL3"},
            13: {"Name": "Other device"},
        }
        driver._string = lambda ref, key: devices[ref].get(key, "")
        self.assertEqual(list(driver.sources()), [("-10", "LCXL3 MIDI In", 10)])
        self.assertFalse(driver.online(11, "-11"))
        self.assertFalse(driver.online(10, "-11"))
        self.assertTrue(driver.online(10, "-10"))

    def test_native_callback_signature_with_memory_only_packets(self):
        driver = object.__new__(midi._CoreMIDI)
        driver.midi, driver.cf = Mock(), Mock()
        driver.client, driver.port, driver.label = 23, C.c_uint32(7), 120
        driver.midi.MIDIInputPortCreate.return_value = 0
        driver.midi.MIDIPortConnectSource.return_value = 0
        driver.read_proc = C.CFUNCTYPE(None, C.c_void_p, C.c_void_p, C.c_void_p)
        inbox = midi._Inbox()
        driver.open(17, inbox.receive)
        driver.midi.MIDIPortConnectSource.assert_called_once_with(driver.port, 17, None)
        packets = packet_list(b"\xbf\x06\x21")
        driver.callback(C.addressof(packets), None, None)
        self.assertEqual(inbox.poll()["events"], [[191, 6, 33]])
        driver.close()
        driver.midi.MIDIPortDispose.assert_called_once_with(driver.port)

    def test_discovery_and_invalid_selection_open_nothing(self):
        driver = FakeDriver()
        scan = midi._serve(driver, iter(['{"action":"scan"}']))
        self.assertEqual(next(scan), {"devices": [{"id": "-123", "name": "LCXL3 MIDI"}]})
        invalid = midi._serve(driver, iter(['{"action":"connect","id":"11"}']))
        self.assertEqual(next(invalid)["code"], "lost")
        self.assertIsNone(driver.opened)

    def test_selected_input_and_unplug(self):
        driver = FakeDriver()
        commands = iter(['{"action":"connect","id":"-123"}', "poll", "poll"])
        worker = midi._serve(driver, commands)
        self.assertTrue(next(worker)["ok"])
        self.assertEqual(driver.opened, 10)
        with patch.object(midi, "monotonic", side_effect=[1, 1, 2]):
            self.assertEqual(next(worker)["events"], [[191, 37, 127], [191, 37, 0]])
            driver.connected = False
            self.assertEqual(next(worker)["code"], "lost")
        self.assertRaises(StopIteration, next, worker)

    def test_multitrack_mode_forwards_only_five_extra_buttons(self):
        driver = FakeDriver()
        driver.data = b"".join(bytes([191, cc, 127]) for cc in range(128))
        driver.data += b"\xbe\x41\x7f\xbf\x41\x00"
        command = {"action": "connect", "id": "-123", "navigation": True}
        self.assertTrue(midi._valid(command))
        worker = midi._serve(driver, iter([json.dumps(command), "poll"]))
        self.assertTrue(next(worker)["ok"])
        expected = [[191, cc, 127] for cc in (*range(5, 53), 65, 102, 103, 106, 107)]
        self.assertEqual(next(worker)["events"], expected + [[191, 65, 0]])

    def test_worker_timeout_and_cleanup_without_loading_coremidi(self):
        # Replace the entire child with an echo followed by a stalled request.
        script = ("import sys,time; print(sys.stdin.readline().strip()); "
                  "sys.stdin.readline(); time.sleep(3)")
        popen = subprocess.Popen

        def fake_child(_command, **kwargs):
            return popen([sys.executable, "-I", "-B", "-u", "-c", script], **kwargs)

        with patch.object(midi.sys, "platform", "darwin"), patch.object(midi.subprocess, "Popen", fake_child):
            worker = midi._Worker()
            try:
                self.assertEqual(worker.request({"action": "scan"}, 2), {"action": "scan"})
                self.assertRaises(TimeoutError, worker.request, {"action": "poll"}, .02)
            finally:
                worker.close()
            self.assertIsNotNone(worker.process.poll())


class DawTest(unittest.TestCase):
    def test_explicit_opt_in_and_no_output_payloads(self):
        self.assertTrue(midi._valid({"action": "scan", "daw": True}))
        command = {"action": "connect", "id": "123", "daw": True}
        self.assertFalse(midi._valid(command))
        command["navigation"] = True
        self.assertTrue(midi._valid(command))
        for extra in ({"destination": 4}, {"midi": [1, 2, 3]}, {"daw": 1}, {"navigation": False}):
            self.assertFalse(midi._valid({**command, **extra}))

    def test_daw_channels_require_mixer_ack_and_preserve_both_button_edges(self):
        driver = FakeDriver()
        driver.daw_ports = lambda: iter([("91", "LCXL3 DAW Out", 11, 12)])
        driver.online = lambda src, uid: src == 11 and uid == "91"
        driver.enter_daw = Mock()
        driver.focus_leds = Mock()
        driver.data = bytes((182, 30, 1, 176, 38, 127, 176, 38, 0,
                             191, 6, 48, 191, 38, 127, 176, 6, 0, 176, 46, 127, 176, 46, 0))
        scan = midi._serve(driver, iter(['{"action":"scan","daw":true}']))
        self.assertTrue(next(scan)["devices"][1]["daw"])
        driver.enter_daw.assert_not_called()
        command = {"action":"connect", "id":"91", "navigation":True, "daw":True}
        wrong_port = midi._serve(driver, iter([json.dumps({**command, "id":"-123"})]))
        self.assertEqual(next(wrong_port)["code"], "lost")
        driver.enter_daw.assert_not_called()
        driver.focus_leds.assert_not_called()
        worker = midi._serve(driver, iter([json.dumps(command), '{"action":"poll","cloudFocus":true}']))
        self.assertTrue(next(worker)["ok"])
        driver.focus_leds.assert_called_once_with(False)
        self.assertEqual(driver.opened,11)
        driver.enter_daw.assert_called_once_with(12)
        self.assertEqual(next(worker)["events"], [[191,38,127], [191,38,0], [191,6,48], [191,46,127], [191,46,0]])
        self.assertEqual(driver.focus_leds.call_args_list, [call(False), call(True)])

    def test_focus_leds_are_fixed_deduplicated_and_cleared_on_close(self):
        driver = object.__new__(midi._CoreMIDI)
        driver.midi, driver.cf = Mock(), Mock()
        driver.output, driver.destination, driver.port, driver.label = 8, 31, None, 120
        driver.midi.MIDISend.return_value = 0
        for focused in (False, False, True, True, False, True):
            driver.focus_leds(focused)
        driver.close()
        sent = driver.midi.MIDIPacketListAdd.call_args_list
        off = [(176, cc, 0) for cc in range(30, 36)]
        on = [(176, 30, 21), (176, 31, 5), (176, 32, 13),
              (176, 33, 49), (176, 34, 9), (176, 35, 41)]
        self.assertEqual([tuple(c.args[-1]) for c in sent], off + on + off + on + off + [(159, 12, 0)])
        self.assertTrue(all(c.args[1] == 31 for c in driver.midi.MIDISend.call_args_list))

    def test_failed_led_does_not_flood_the_port_or_prevent_standalone(self):
        driver = object.__new__(midi._CoreMIDI)
        driver.midi, driver.cf = Mock(), Mock()
        driver.output, driver.port, driver.label = 8, None, 120
        driver._send_daw = Mock(side_effect=([OSError()] + [None] * 5) * 2 + [None])
        driver.focus_leds(True)
        driver.focus_leds(True)
        driver.close()
        self.assertEqual(driver._send_daw.call_args_list, [
            call(bytes((176, 30, 21))), call(bytes((176, 31, 5))), call(bytes((176, 32, 13))),
            call(bytes((176, 33, 49))), call(bytes((176, 34, 9))), call(bytes((176, 35, 41))),
            *(call(bytes((176, cc, 0))) for cc in range(30, 36)),
            call(bytes((159, 12, 0))),
        ])

    def test_mode_change_cannot_leave_latched_controls(self):
        inbox = midi._Inbox(daw=True)
        for mode in (1, 29):
            packet = packet_list(bytes([182,30,mode,176,38,127]))
            inbox.receive(C.addressof(packet),None,None)
            if mode == 1:
                self.assertTrue(inbox.mixer_ready())
                self.assertEqual(inbox.poll()["events"],[[191,38,127]])
            else:
                self.assertEqual(inbox.poll()["code"], "lost")

    def test_ports_are_paired_by_device_entity_and_handshake_is_fixed(self):
        driver = object.__new__(midi._CoreMIDI)
        driver.midi, driver.cf = Mock(), Mock()
        driver.client, driver.port, driver.label = 23, C.c_uint32(7), 120
        driver.midi.MIDIGetNumberOfDestinations.return_value = 3
        driver.midi.MIDIGetNumberOfSources.return_value = 3
        driver.midi.MIDIGetSource.side_effect = [10, 11, 12]
        driver.midi.MIDIGetDestination.side_effect = [30, 31, 32]
        driver._integer = lambda ref, key: False if key == "Offline" else ref
        driver._string = lambda ref, key: {"Name":"DAW Out" if ref < 20 else "DAW In",
                                           "DisplayName":"DAW", "Model":"Other" if ref == 12 else "LCXL3 1"}[key]

        def entity(ref, pointer):
            pointer._obj.value = {10:100, 11:101, 12:102, 30:102, 31:100, 32:333}[ref]
            return 0

        driver.midi.MIDIEndpointGetEntity.side_effect = entity
        self.assertEqual(list(driver.daw_ports()), [("10","DAW",10,31)])

        def open_output(_client, _name, pointer):
            pointer._obj.value = 8
            return 0

        driver.midi.MIDIOutputPortCreate.side_effect = open_output
        driver.midi.MIDISend.return_value = 0
        driver.enter_daw(31)
        driver.close()
        sent = driver.midi.MIDIPacketListAdd.call_args_list
        self.assertEqual([tuple(call.args[-1]) for call in sent],[(159,12,127),(182,30,1),(159,12,0)])
        self.assertEqual([call.args[1] for call in driver.midi.MIDISend.call_args_list],[31,31,31])


class FakeWorker:
    reply = {"events": [[191, 5, 31]]}

    def __init__(self):
        self.closed = Event()
        self.requests = []

    def request(self, data, timeout):
        self.requests.append(data)
        if data["action"] == "scan":
            return {"devices": []}
        if data["action"] == "connect":
            return {"ok": True}
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply

    def close(self):
        self.closed.set()


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.workers = []

        def launch():
            worker = FakeWorker()
            self.workers.append(worker)
            return worker

        self.bridge = midi.MidiBridge(launch)
        self.addCleanup(self.bridge.close)
        self.connect = {"action": "connect", "id": "-123"}

    def test_invalid_requests_cannot_start_a_child(self):
        for data in (None, {}, [], {"action": []}, {"action": "scan", "token": "x"},
                     {"action": "connect", "id": "not a source"},
                     {"action": "connect", "id": "1", "navigation": 1},
                     {"action": "connect", "id": "1", "navigation": True, "extra": False},
                     {"action": "poll", "token": "é"}, {"action": "disconnect", "token": None}):
            self.assertEqual(self.bridge.handle(data)["code"], "invalid")
        self.assertEqual(self.workers, [])

    def test_scan_releases_worker(self):
        self.assertEqual(self.bridge.handle({"action": "scan"}), {"devices": []})
        self.assertTrue(self.workers[0].closed.is_set())

    def test_cloud_focus_requires_a_boolean_and_the_active_daw_lease(self):
        connection = self.bridge.handle({**self.connect, "navigation": True, "daw": True})
        self.assertIs(connection["cloudLed"], True)
        worker = self.workers[0]
        poll = {"action": "poll", "token": connection["token"]}
        for value in (0, 1, None, "true", [176, 33, 49], {"cc": 33}):
            self.assertEqual(self.bridge.handle({**poll, "cloudFocus": value})["code"], "invalid")
        for extra in ({"action": "disconnect"}, {"midi": [176, 33, 49]}, {"destination": 4}):
            self.assertEqual(self.bridge.handle({**poll, **extra, "cloudFocus": True})["code"], "invalid")
        self.assertEqual(self.bridge.handle({**poll, "token": "wrong", "cloudFocus": True})["code"], "lost")
        self.assertEqual(len(worker.requests), 1)
        for extra in ({}, {"cloudFocus": True}, {"cloudFocus": False}):
            self.assertEqual(self.bridge.handle({**poll, **extra}), worker.reply)
            self.assertEqual(worker.requests[-1], {"action": "poll", **extra})
        self.assertEqual(self.bridge.handle({**poll, "action": "disconnect"}), {"ok": True})

        main = self.bridge.handle(self.connect)
        self.assertNotIn("cloudLed", main)
        poll = {"action": "poll", "token": main["token"]}
        for focused in (True, False):
            self.assertEqual(self.bridge.handle({**poll, "cloudFocus": focused})["code"], "invalid")
        self.assertEqual(self.workers[-1].requests, [self.connect])
        self.assertEqual(self.bridge.handle(poll), self.workers[-1].reply)

    def test_concurrent_claim_and_private_token(self):
        with ThreadPoolExecutor(4) as threads:
            results = list(threads.map(self.bridge.handle, itertools.repeat(self.connect, 4)))
        tokens = [result["token"] for result in results if "token" in result]
        self.assertEqual(len(tokens), 1)
        self.assertEqual(sum(r.get("code") == "busy" for r in results), 3)
        self.assertEqual(len(self.workers), 1)
        worker = self.workers[0]
        for action in ("poll", "disconnect"):
            self.assertEqual(self.bridge.handle({"action": action, "token": "wrong"})["code"], "lost")
        self.assertFalse(worker.closed.is_set())
        self.assertEqual(self.bridge.handle({"action": "poll", "token": tokens[0]}), worker.reply)
        self.assertNotIn(tokens[0], json.dumps(worker.requests))
        self.assertEqual(self.bridge.handle({"action": "disconnect", "token": tokens[0]}), {"ok": True})
        self.assertTrue(worker.closed.is_set())
        new = self.bridge.handle(self.connect)["token"]
        self.assertNotEqual(tokens[0], new)
        self.assertEqual(self.bridge.handle({"action": "poll", "token": tokens[0]})["code"], "lost")

    def test_timeout_unplug_or_overflow_releases_lease(self):
        for reply, code in ((TimeoutError(), "lost"), (midi._error("lost"), "lost"),
                            (midi._error("overflow"), "overflow")):
            token = self.bridge.handle(self.connect)["token"]
            worker = self.workers[-1]
            worker.reply = reply
            self.assertEqual(self.bridge.handle({"action": "poll", "token": token})["code"], code)
            self.assertTrue(worker.closed.is_set())

    def test_idle_lease_closes_without_another_request(self):
        self.bridge._ttl = .04
        token = self.bridge.handle(self.connect)["token"]
        self.assertTrue(self.workers[0].closed.wait(1))
        self.assertEqual(self.bridge.handle({"action": "poll", "token": token})["code"], "lost")

    def test_unsupported_platform(self):
        with patch.object(midi.sys, "platform", "linux"):
            self.assertEqual(midi.MidiBridge().handle({"action": "scan"})["code"], "unavailable")


if __name__ == "__main__":
    unittest.main()
