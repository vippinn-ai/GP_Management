from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from mac_usb import BRIDGE, QUALIFIED_CUT, USB_BACKEND, mac_spool, render, validate_uri
from test_worker import FakeVenue, job
from worker import drain_one, journal, windows_spool

URI = "usb://G-POS%20INDIA/80mm%20Series?serial=TEST001"
TRAILER = b"\n" * 6 + b"\x1bi\n"


class MacTransportTests(unittest.TestCase):
    def test_device_target_is_pinned_to_the_model_and_serial(self):
        validate_uri(URI)
        for invalid in (
            "file:///tmp/test",
            URI.replace("80mm", "other"),
            URI.split("?")[0],
            URI + "&serial=another",
        ):
            with self.assertRaises(ValueError):
                validate_uri(invalid)

    def test_windows_driver_receives_distinct_text_copies(self):
        with patch("worker.sys.platform", "win32"), patch("worker.subprocess.run") as spool:
            for label in ("customer", "venue"):
                windows_spool("Fixture Windows GPOS", {"name": label, "rows": [], "qr": []})
            self.assertEqual(spool.call_count, 2)
            self.assertNotEqual(
                spool.call_args_list[0].kwargs["input"], spool.call_args_list[1].kwargs["input"]
            )

    def test_ambiguous_transport_does_not_repeat_the_copy(self):
        fake = FakeVenue([job()])
        with tempfile.TemporaryDirectory() as tmp:
            db = journal(Path(tmp) / "attempts.db")
            self.addCleanup(db.close)
            with patch("mac_usb.render", return_value=b"one copy"), patch(
                "mac_usb.subprocess.run", side_effect=subprocess.TimeoutExpired(USB_BACKEND, 45)
            ) as usb:
                spool = lambda paper: mac_spool(URI, Path("fixture"), QUALIFIED_CUT, paper)
                drain_one(db, fake, spool)
                drain_one(db, fake, spool)
                self.assertEqual(usb.call_count, 1)
                self.assertEqual(fake.outcomes, [("customer-a1", "uncertain")])


@unittest.skipUnless(sys.platform == "darwin" and shutil.which("swiftc"), "macOS native renderer")
class MacRasterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.folder.cleanup)
        cls.renderer = Path(cls.folder.name) / "mac-raster"
        subprocess.run(
            [
                "swiftc",
                "-O",
                "-module-cache-path",
                str(Path(cls.folder.name) / "cache"),
                str(BRIDGE / "mac-raster.swift"),
                "-o",
                str(cls.renderer),
            ],
            check=True,
            timeout=120,
        )

    def test_text_only_raster_columns_unicode_qr_and_qualified_cut(self):
        qr = ["100", "000", "001"]
        paper = {"rows": [{"text": "नींबू", "right": "Rs 1.00", "style": "normal"}], "qr": qr}
        payload = render(paper, self.renderer)
        self.assertTrue(payload.startswith(b"\x1b@"))
        bands = []
        offset = 2
        while payload[offset : offset + 4] == b"\x1dv0\x00":
            width, height = struct.unpack_from("<HH", payload, offset + 4)
            self.assertEqual(width, 72)
            offset += 8
            bands.append((height, payload[offset : offset + width * height]))
            offset += width * height
        self.assertEqual(payload[offset:], TRAILER)
        self.assertEqual(len(bands), 2)  # one text band + QR; no bitmap header
        self.assertTrue(any(bands[0][1]))
        ink_x = [
            x
            for x in range(576)
            if any((bands[0][1][y * 72 + x // 8] >> (7 - x % 8)) & 1 for y in range(bands[0][0]))
        ]
        self.assertLess(min(ink_x), 20)
        self.assertGreater(max(ink_x), 558)
        self.assertFalse(any(100 < x < 450 for x in ink_x))
        height, raster = bands[-1]
        center = (576 - height) // 2
        bit = lambda x, y: (raster[y * 72 + x // 8] >> (7 - x % 8)) & 1
        for y in range(3):
            for x in range(3):
                self.assertEqual(bit(center + 6 * x + 3, 6 * y + 3), int(qr[y][x]))

    def test_centered_brand_and_contacts_on_the_rendered_slip(self):
        from receipt import receipt

        payload = render(receipt(job()), self.renderer)
        offset = 2  # ESC @
        heights = []
        for _ in range(7):  # copy label, brand, lounge, two address lines and two phones
            self.assertEqual(payload[offset:offset + 4], b"\x1dv0\x00")
            stride, height = struct.unpack_from("<HH", payload, offset + 4)
            offset += 8
            band = payload[offset:offset + stride * height]
            offset += len(band)
            ink = [x for x in range(8 * stride)
                   if any(b & (128 >> (x % 8)) for b in band[x // 8::stride])]
            self.assertTrue(ink)
            self.assertAlmostEqual((min(ink) + max(ink)) / 2, 287.5, delta=3)
            heights.append(height)
        self.assertGreater(heights[1], max(heights[2:]))

    def test_pair_to_fake_usb_preserves_labels_and_cuts_each(self):
        fake = FakeVenue([job(), job("venue")])
        frames = []
        real_run = subprocess.run

        def simulated_run(args, **kwargs):
            if args[0] != USB_BACKEND:
                return real_run(args, **kwargs)
            self.assertEqual(kwargs["env"]["DEVICE_URI"], URI)
            frames.append(Path(args[-1]).read_bytes())
            return subprocess.CompletedProcess(args, 0)

        db = journal(":memory:")
        self.addCleanup(db.close)
        with patch("mac_usb.subprocess.run", side_effect=simulated_run):
            while drain_one(db, fake, lambda paper: mac_spool(URI, self.renderer, QUALIFIED_CUT, paper)):
                pass
        self.assertEqual(len(frames), 2)
        self.assertTrue(all(copy.endswith(TRAILER) for copy in frames))
        self.assertNotEqual(*frames)
        self.assertEqual(fake.outcomes, [("customer-a1", "spooled"), ("venue-a1", "spooled")])


if __name__ == "__main__":
    unittest.main()
