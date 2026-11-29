"""Render a G-POS copy with the venue logo and dispatch it to one enrolled Mac USB device."""

import json
import logging
import os
from pathlib import Path
import subprocess
import tempfile
import time
from urllib.parse import parse_qs, unquote, urlsplit

from receipt import BRAND_LOGO

USB_BACKEND = "/usr/libexec/cups/backend/usb"
BRIDGE = Path(__file__).resolve().parent
CUT = {
    "esc-i": b"\x1bi",
    "esc-m": b"\x1bm",
    "gs-v-full": b"\x1dV\x00",
    "gs-v-partial": b"\x1dV\x01",
}
QUALIFIED_CUT = "esc-i"


def validate_uri(uri):
    parts = urlsplit(uri)
    serial = parse_qs(parts.query, keep_blank_values=True)
    if (
        parts.scheme != "usb"
        or unquote(parts.netloc) != "G-POS INDIA"
        or unquote(parts.path) != "/80mm Series"
        or parts.fragment
        or set(serial) != {"serial"}
        or len(serial["serial"]) != 1
        or not serial["serial"][0].isalnum()
    ):
        raise ValueError("Select the detected G-POS INDIA 80mm Series USB URI with its serial number")


def render(paper, renderer, cutter=QUALIFIED_CUT):
    raster = subprocess.run(
        [str(renderer), str(BRAND_LOGO)],
        input=json.dumps(paper, ensure_ascii=False).encode("utf-8"),
        stdout=subprocess.PIPE,
        check=True,
        timeout=30,
    ).stdout
    if not raster.startswith(b"\x1dv0\x00"):
        raise ValueError("Renderer produced no receipt raster")
    return b"\x1b@" + raster + b"\n" * 6 + CUT[cutter] + b"\n"


def mac_spool(uri, renderer, cutter, paper):
    validate_uri(uri)
    start = time.monotonic()
    payload = render(paper, renderer, cutter)
    ready = time.monotonic()
    with tempfile.NamedTemporaryFile() as job:
        job.write(payload)
        job.flush()
        subprocess.run(
            [USB_BACKEND, "1", "bp-venue", "Venue receipt", "1", "", job.name],
            env={**os.environ, "DEVICE_URI": uri},
            check=True,
            timeout=45,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    logging.info(
        "USB copy accepted: raster_ms=%.0f usb_ms=%.0f bytes=%d",
        (ready - start) * 1000,
        (time.monotonic() - ready) * 1000,
        len(payload),
    )
