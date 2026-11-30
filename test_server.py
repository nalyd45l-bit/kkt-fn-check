import io
import unittest

from server import Failure, events, summarize


class RegistryTests(unittest.TestCase):
    def test_absence(self):
        self.assertEqual(summarize("fn", "001", {"found": False}, [])["status"], "not_found")

    def test_incomplete_negative(self):
        for flag in ({"is_api_error": True}, {"failed_probes": 2}):
            self.assertEqual(summarize("kkt", "001", {"found": False, **flag}, [])["status"], "unknown")

    def test_missing_result(self):
        with self.assertRaises(Failure):
            summarize("fn", "001", {}, [])

    def test_fn_card(self):
        card = {"model": {"name": "test"}, "statusName": "Текст источника"}
        result = summarize("fn", "001", {"found": True, "data": card}, [])
        self.assertEqual((result["serial"], result["model"], result["message"]), ("001", "test", "Текст источника"))

    def test_missing_card(self):
        with self.assertRaises(Failure):
            summarize("kkt", "001", {"found": True}, [])

    def test_ndjson(self):
        rows = list(events(io.BytesIO(b'{"type":"probe","model":"A","hit":false}\n{"type":"result","payload":{"found":false}}\n')))
        self.assertEqual([row["type"] for row in rows], ["probe", "result"])

    def test_incomplete_stream(self):
        for line in (b'', b'{}', b'[]', b'no json', b'{"type":"error"}', b'{"type":"probe","model":"A"}\n'):
            with self.assertRaises(Failure):
                list(events(io.BytesIO(line)))


if __name__ == "__main__":
    unittest.main()
