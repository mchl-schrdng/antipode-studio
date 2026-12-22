"""Offline checks for discovery, identity, AVTransport and safe disconnect."""

import socket
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

import wiim_dlna as dlna

PLAYER = "192.168.3.8"
LOCAL = "192.168.3.20"
URL = f"http://{LOCAL}:53147/wiiM_test-signal.mp3"
CONTROL = "/upnp/control/rendertransport1"
DESCRIPTION = b"""<root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<friendlyName>Living Room</friendlyName><manufacturer>Linkplay Technology Inc.</manufacturer>
<modelName>WiiM Ultra Receiver</modelName><serviceList><service>
<serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
<controlURL>/upnp/control/rendertransport1</controlURL>
</service></serviceList></device></root>"""


def reply(action, fields=""):
    return (f'<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>'
            f'<u:{action}Response xmlns:u="{dlna._AV}1">{fields}</u:{action}Response>'
            '</s:Body></s:Envelope>').encode()


class WiiMTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(dlna, "_advertised_ports", {}))
        self.udp = self.enterContext(patch("wiim_dlna.socket.socket")).return_value.__enter__.return_value
        self.udp.getsockname.return_value = (LOCAL, 38100)
        self.http = self.enterContext(patch("wiim_dlna.HTTPConnection"))
        self.connection = self.http.return_value
        self.response = self.connection.getresponse.return_value
        self.response.status = 200
        self.response.read.return_value = DESCRIPTION

    def test_discover_and_revalidate(self):
        packet = (f"HTTP/1.1 200 OK\r\nST: {dlna._TARGET}\r\n"
                  f"Location: http://{PLAYER}:49153/description.xml\r\n\r\n").encode()
        answer = packet, (PLAYER, 1900)
        self.udp.recvfrom.side_effect = [answer, answer, (packet, ("192.168.3.44", 1900)), socket.timeout()]
        self.assertEqual([("Living Room", PLAYER, LOCAL)], [(r.name, r.ip, r.local_ip) for r in dlna.discover()])
        self.assertIn(b"ST: urn:schemas-upnp-org:device:MediaRenderer:1", self.udp.sendto.call_args.args[0])
        self.assertEqual(self.udp.sendto.call_args.args[1], ("239.255.255.250", 1900))
        self.http.assert_called_once_with(PLAYER, 49153, timeout=1.8)
        self.assertEqual(dlna.lookup(PLAYER).port, 49153)
        self.assertEqual(self.http.call_count, 2)

    def test_only_local_numeric_addresses(self):
        for addr in [None, 42, [], "127.0.0.1", "::1", "localhost", LOCAL, "100.64.1.1", "1.1.1.1",
                     "10.10.3.4:49152", "169.254.2.1", "192.168.3.9/path", "255.255.255.255"]:
            with self.subTest(addr=addr), self.assertRaises(ValueError):
                dlna.lookup(addr)
        self.http.assert_not_called()

    def test_refuse_unrelated_device_untrusted_endpoint_and_redirect(self):
        for data in (DESCRIPTION.replace(b"Linkplay", b"Generic").replace(b"WiiM", b"Speaker"),
                     DESCRIPTION.replace(CONTROL.encode(), b"http://192.168.3.25:49152/control"),
                     DESCRIPTION.replace(CONTROL.encode(), b"http://192.168.3.8:80/control"),
                     DESCRIPTION.replace(CONTROL.encode(), b"//example.com/misleading"),
                     DESCRIPTION.replace(b"AVTransport", b"RenderingControl"),
                     b"<!DOCTYPE root>" + DESCRIPTION, b"<broken>", b"x" * (dlna._MAX_XML + 1)):
            self.response.read.return_value = data
            with self.assertRaises(ValueError):
                dlna.lookup(PLAYER)
        self.response.status = 302
        self.response.read.return_value = DESCRIPTION
        with self.assertRaises(ValueError):
            dlna.lookup(PLAYER)
        self.assertTrue(all(call.args[:2] == ("GET", "/description.xml")
                            for call in self.connection.request.call_args_list))

    def test_set_url_then_play_only(self):
        player = dlna.lookup(PLAYER)
        self.response.read.side_effect = [reply("SetAVTransportURI"), reply("Play")]
        player.play(URL, "Test & <radio>")
        set_uri, play = self.connection.request.call_args_list[1:]
        self.assertEqual(set_uri.args[:2], ("POST", CONTROL))
        self.assertEqual(set_uri.args[3]["SOAPACTION"], f'"{dlna._AV}1#SetAVTransportURI"')
        message = ET.fromstring(set_uri.args[2])
        self.assertEqual(message.findtext(".//CurrentURI"), URL)
        item = ET.fromstring(message.findtext(".//CurrentURIMetaData"))
        self.assertEqual(item.findtext(".//{*}title"), "Test & <radio>")
        self.assertEqual(item.findtext(".//{*}res"), URL)
        self.assertEqual(item.find(".//{*}res").get("protocolInfo"), "http-get:*:audio/mpeg:*")
        self.assertEqual(ET.fromstring(play.args[2]).findtext(".//Speed"), "1")
        self.assertEqual(play.args[3]["SOAPACTION"], f'"{dlna._AV}1#Play"')

    def test_invalid_stream_or_failed_soap_never_plays(self):
        player = dlna.lookup(PLAYER)
        for url in [URL.replace(LOCAL, PLAYER), URL.replace("53147", "99999"), URL + "?abc", "file:///test.mp3"]:
            with self.assertRaises(ValueError):
                player.play(url)
        self.connection.request.assert_called_once()
        self.response.read.return_value = reply("Fault")
        with self.assertRaises(ValueError):
            player.play(URL)
        self.assertEqual(self.connection.request.call_count, 2)

    def test_status_and_stop_only_our_stream(self):
        player = dlna.lookup(PLAYER)
        self.response.read.side_effect = [
            reply("GetTransportInfo", "<CurrentTransportState>PLAYING</CurrentTransportState>"),
            reply("GetMediaInfo", f"<CurrentURI>{URL}.other</CurrentURI>"),
            reply("GetMediaInfo"), reply("GetMediaInfo", f"<CurrentURI>{URL}</CurrentURI>"), reply("Stop")]
        self.assertEqual(player.transport_state(), "PLAYING")
        player.stop(URL)
        player.stop(URL)
        self.assertEqual(self.connection.request.call_count, 4)
        player.stop(URL)
        self.assertEqual(self.connection.request.call_args.args[3]["SOAPACTION"], f'"{dlna._AV}1#Stop"')
        self.assertEqual(self.connection.request.call_count, 6)
