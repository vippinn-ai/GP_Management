import tempfile
import unittest
from pathlib import Path
from pilot_queue import connect, next_copy, outcome, submit, missing_copy

class PilotQueueTest(unittest.TestCase):
    def test_restart_and_two_processes(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "till.db"
            a = connect(path)
            b = connect(path)
            submit(a, "first", "1", "usb", "bill")
            submit(b, "first", "1", "usb", "bill")
            with self.assertRaises(ValueError):
                submit(b, "first", "1", "usb", "receipt")
            submit(b, "next", "1", "usb", "receipt")
            self.assertEqual(next_copy(a, "usb")["copy"], "customer")
            a.close()  # Simulate termination after dispatch, before outcome
            with self.assertRaises(ValueError):
                next_copy(b, "usb")
            outcome(b, "first", "customer", "observed", "operator found customer copy")
            self.assertEqual(next_copy(b, "usb")["copy"], "venue")
            outcome(b, "first", "venue", "reprint", "operator inspected spooler and paper")
            copy = next_copy(b, "usb")
            self.assertEqual((copy["job"],copy["copy"],copy["reprint"]), ("first","venue",1))
            outcome(b, "first", "venue", "spooled", "test")
            self.assertEqual(next_copy(b, "usb")["job"], "next")
            outcome(b, "next", "customer", "spooled", "test")
            next_copy(b, "usb")
            outcome(b, "next", "venue", "spooled", "test")
            missing_copy(b, "first", "customer", "operator checked queue; missing slip")
            recovery = next_copy(b, "usb")
            self.assertEqual((recovery["copy"],recovery["reprint"]), ("customer",1))
            outcome(b, recovery["job"], "customer", "spooled", "test")
            self.assertIsNone(next_copy(b,"usb"))  # Explicit single-copy recovery
            b.close()

if __name__ == "__main__":
    unittest.main()
