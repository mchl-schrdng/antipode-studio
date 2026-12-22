"""Small, local-only WiiM AVTransport client. No subscriptions or volume control."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPException
from ipaddress import IPv4Address, IPv4Network
import re
import socket
import time
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

_LANS = tuple(map(IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
_TARGET = "urn:schemas-upnp-org:device:MediaRenderer:1"
_AV = "urn:schemas-upnp-org:service:AVTransport:"
_SEARCH = (f'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\n'
           f'MX: 1\r\nST: {_TARGET}\r\n\r\n').encode("ascii")
_MAX_XML = 128 * 1024
_advertised_ports = {}


def _lan(ip):
    try:
        if isinstance(ip, str):
            address = IPv4Address(ip)
            if any(address in net for net in _LANS):
                return ip
    except ValueError:
        pass
    raise ValueError("Enter the local IPv4 address of your WiiM without a port or path.")


def _xml(ip, port, path, body=None, headers=None):
    # Numeric, private address only. HTTPConnection does not follow redirects or use proxies.
    conn = HTTPConnection(_lan(ip), port, timeout=1.8)
    try:
        conn.request("POST" if body else "GET", path, body, headers or {})
        response = conn.getresponse()
        data = response.read(_MAX_XML + 1)
        if response.status != 200:
            raise ValueError(f"The player rejected the request (HTTP {response.status}).")
        if len(data) > _MAX_XML or b"<!DOCTYPE" in data or b"\x00" in data:
            raise ValueError("Invalid DLNA response.")
        return ET.fromstring(data)
    except (HTTPException, OSError, ET.ParseError, LookupError) as error:
        raise ValueError("The DLNA player is not responding. Check the WiiM network connection.") from error
    finally:
        conn.close()


@dataclass(frozen=True)
class Renderer:
    name: str
    ip: str
    local_ip: str
    port: int
    control: str
    service: str

    def _action(self, action, **args):
        fields = "".join(f"<{key}>{escape(value)}</{key}>" for key, value in args.items())
        data = ('<?xml version="1.0" encoding="utf-8"?>'
                '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
                's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
                f'<s:Body><u:{action} xmlns:u="{self.service}">'
                f'<InstanceID>0</InstanceID>{fields}</u:{action}></s:Body></s:Envelope>')
        result = _xml(self.ip, self.port, self.control, data.encode("utf-8"), {
            "Content-Type": 'text/xml; charset="utf-8"',
            "SOAPACTION": f'"{self.service}#{action}"',
        })
        if result.find(f".//{{*}}{action}Response") is None:
            raise ValueError("The WiiM did not confirm the DLNA command.")
        return result

    def play(self, url, title="Antipode Studio"):
        match = re.fullmatch(rf"http://{re.escape(self.local_ip)}:([0-9]{{1,5}})/[\w-]+\.mp3", url, re.ASCII)
        if not match or not 1 <= int(match[1]) <= 65535:
            raise ValueError("Invalid audio stream URL.")
        metadata = ('<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" '
                    'xmlns:dc="http://purl.org/dc/elements/1.1/" '
                    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
                    '<item id="1" parentID="0" restricted="1">'
                    f'<dc:title>{escape(title)}</dc:title>'
                    '<upnp:class>object.item.audioItem.audioBroadcast</upnp:class>'
                    f'<res protocolInfo="http-get:*:audio/mpeg:*">{url}</res></item></DIDL-Lite>')
        self._action("SetAVTransportURI", CurrentURI=url, CurrentURIMetaData=metadata)
        self._action("Play", Speed="1")

    def transport_state(self):
        state = self._action("GetTransportInfo").findtext(".//{*}CurrentTransportState")
        if not state:
            raise ValueError("WiiM playback status is unavailable.")
        return state.strip()

    def stop(self, url):
        # If the user has since changed the source, leave the new music alone.
        current = self._action("GetMediaInfo").findtext(".//{*}CurrentURI")
        if current and current == url:
            self._action("Stop")


def _describe(ip, port):
    _lan(ip)
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as route:
            # This UDP connect selects the interface without transmitting any packets.
            route.setsockopt(socket.SOL_SOCKET, socket.SO_DONTROUTE, 1)
            route.connect((ip, port))
            local_ip = _lan(route.getsockname()[0])
    except OSError as error:
        raise ValueError("The WiiM and the Mac must share a local network.") from error
    if local_ip == ip:
        raise ValueError("Enter the IP address of your WiiM.")
    root = _xml(ip, port, "/description.xml")
    device = root.find("{*}device")
    if device is None or device.findtext("{*}deviceType") != _TARGET:
        raise ValueError("No DLNA player found at this address.")
    model = device.findtext("{*}modelName", "")
    maker = device.findtext("{*}manufacturer", "")
    if not any(brand in (model + " " + maker).lower() for brand in ("wiim", "linkplay")):
        raise ValueError("Select a WiiM player.")
    name = device.findtext("{*}friendlyName", "").strip() or model or "WiiM"
    for item in device.findall("{*}serviceList/{*}service"):
        service = item.findtext("{*}serviceType", "")
        if service not in (_AV + "1", _AV + "2", _AV + "3"):
            continue
        base = f"http://{ip}:{port}/"
        control = urljoin(base, item.findtext("{*}controlURL", ""))
        path = urlsplit(control).path
        if control == base + path[1:] and re.fullmatch(r"/[a-zA-Z0-9_/-]+", path):
            return Renderer(name[:100], ip, local_ip, port, path, service)
    raise ValueError("This WiiM does not support DLNA playback control.")


def lookup(ip):
    # Revalidate identity and endpoint even if this IP was found during discovery.
    return _describe(ip, _advertised_ports.get(_lan(ip), 49152))


def _advertisement(packet, ip):
    lines = packet.decode("latin-1").split("\r\n")
    if not lines[0].startswith("HTTP/1.1 200 "):
        return None
    headers = {}
    for line in lines[1:]:
        key, _, value = line.partition(":")
        headers[key.strip().lower()] = value.strip()
    if headers.get("st") != _TARGET:
        return None
    # Never fetch an arbitrary LOCATION. WiiM advertises this path on an ephemeral UPnP port.
    match = re.fullmatch(rf"http://{re.escape(ip)}:([0-9]{{5}})/description\.xml", headers.get("location", ""))
    if match and 49152 <= int(match[1]) <= 65535:
        return ip, int(match[1])
    return None


def discover():
    """Only ask for MediaRenderers on this LAN, then read the advertised descriptors."""
    global _advertised_ports
    found = {}
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 1)
            for _ in range(2):
                sock.sendto(_SEARCH, ("239.255.255.250", 1900))
            deadline = time.monotonic() + 1.5
            while len(found) < 12 and (remaining := deadline - time.monotonic()) > 0:
                sock.settimeout(remaining)
                try:
                    packet, (ip, _) = sock.recvfrom(8192)
                except socket.timeout:
                    break
                candidate = _advertisement(packet, ip)
                if candidate:
                    found[ip] = candidate
    except OSError as error:
        raise ValueError("Discovery blocked. Check local network access or enter the IP address of your WiiM.") from error

    def probe(candidate):
        try:
            return _describe(*candidate)
        except ValueError:
            return None

    with ThreadPoolExecutor(max_workers=6) as pool:
        devices = sorted(filter(None, pool.map(probe, found.values())), key=lambda r: r.name.casefold())
    _advertised_ports = {d.ip: d.port for d in devices}
    return devices
