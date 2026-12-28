"""python -m unittest discover -s tests"""

import json
import logging
import os
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

import errtap
from errtap import _event, _transport

received = []
replies = []


class Intake(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        received.append((self.path, self.headers, body))
        status, headers = replies.pop(0) if replies else (202, {})
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *args):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), Intake)
threading.Thread(target=server.serve_forever, daemon=True).start()
HOST = f"127.0.0.1:{server.server_port}"
DSN = f"http://et_test@{HOST}/1"


class ErrTapTest(unittest.TestCase):
    def setUp(self):
        received.clear()
        replies.clear()
        self.assertTrue(errtap.init(DSN, release="1.4.3", tags={"service": "api"}))

    def events(self, path="/ingest/error"):
        self.assertTrue(errtap.flush())
        return [body for at, _, body in received if at == path]

    def test_dsn(self):
        for bad in (None, "", "nope", "https://et_a:b@x.test/1", "https://bad@x.test/1", "ftp://et_a@x.test/1", "et_bare"):
            self.assertIsNone(_transport.resolve(bad, None), bad)
        self.assertEqual(_transport.resolve("https://et_a@x.test:8443/1", None),
                         ("et_a", "https://x.test:8443/ingest/error", "https://x.test:8443/ingest/log"))
        self.assertEqual(_transport.resolve("et_bare", "https://x.test/ingest/error")[0], "et_bare")

    def test_exception_is_reported_once_with_its_details(self):
        def charge():
            password = "hunter2"  # noqa: F841 - local variables are never sent
            try:
                raise KeyError("plan")
            except KeyError as cause:
                raise ValueError("checkout failed") from cause

        try:
            charge()
        except ValueError as error:
            errtap.capture_exception(error, context={"api_key": "x", "order": 7}, url="/orders/?token=secret")
            errtap.capture_exception(error)
        [event] = self.events()
        self.assertEqual((event["type"], event["message"], event["release"]), ("ValueError", "checkout failed", "1.4.3"))
        self.assertRegex(event["stacktrace"].splitlines()[1], r"^    at \S*charge \(.*test_errtap\.py:\d+\)$")
        self.assertEqual(event["context"]["causes"], ["KeyError: 'plan'"])
        self.assertEqual((event["context"]["api_key"], event["context"]["order"]), ("[redacted]", 7))
        self.assertEqual((event["url"], event["tags"]), ("/orders/", {"service": "api"}))
        self.assertNotIn("hunter2", json.dumps(event))
        self.assertEqual(received[0][1]["Authorization"], "DSN et_test")

    def test_scope_ends(self):
        with errtap.scope():
            errtap.set_tag("area", "billing")
            errtap.set_user({"id": "42"})
            errtap.capture_message("inside")
        errtap.capture_message("outside")
        inside, outside = self.events()
        self.assertEqual((inside["tags"]["area"], inside["user"]), ("billing", {"id": "42"}))
        self.assertNotIn("area", outside["tags"])
        self.assertNotIn("user", outside)

    def test_logging(self):
        logger = logging.getLogger("shop")
        logger.propagate = False
        handler = errtap.LogHandler()
        logger.addHandler(handler)
        self.addCleanup(logger.removeHandler, handler)
        logger.info("quiet")
        logger.warning("stock %s", 3)
        try:
            int("x")
        except ValueError:
            logger.exception("import failed")
        self.assertEqual([(e["level"], e["message"]) for e in self.events("/ingest/log")],
                         [("warning", "stock 3"), ("error", "import failed")])
        self.assertEqual([e["type"] for e in self.events()], ["ValueError"])

    def test_awkward_values_still_arrive(self):
        class Hostile(Exception):
            def __str__(self):
                raise RuntimeError

        loop = {}
        loop["self"] = loop
        errtap.capture_exception(Hostile(), context={"nan": float("nan"), "loop": loop, "file": "\udcff", "big": "x" * 60_000, 5: {1}})
        [event] = self.events()
        self.assertEqual(event["message"], "Hostile")
        self.assertEqual(event["context"]["nan"], "nan")
        self.assertLessEqual(len(_transport.encode(_event.metadata({str(i): "x" * 8000 for i in range(9)}))), 32 * 1024)

    def test_retries_then_waits_when_told_to(self):
        replies.extend([(503, {}), (202, {})])
        errtap.capture_message("retried")
        self.assertEqual(len(self.events()), 2)
        self.assertEqual(received[0][1]["Idempotency-Key"], received[1][1]["Idempotency-Key"])
        replies.append((429, {"Retry-After": "60"}))
        errtap.capture_message("limited")
        self.assertEqual(len(self.events()), 3)
        errtap.capture_message("dropped")
        self.assertEqual(len(self.events()), 3)

    def test_before_send(self):
        errtap.init(DSN, before_send=lambda e: None if e["message"] == "noise" else {**e, "message": "edited"})
        errtap.capture_message("noise")
        errtap.capture_message("kept")
        self.assertEqual([e["message"] for e in self.events()], ["edited"])

    def test_cron(self):
        url = f"http://{HOST}/ingest/heartbeat/abc"
        with errtap.cron(url):
            pass
        with self.assertRaises(SystemExit), errtap.cron(url):
            sys.exit(0)
        with self.assertRaises(ValueError), errtap.cron(url):
            raise ValueError("nightly")
        beats = self.events("/ingest/heartbeat/abc")
        self.assertEqual([b["status"] for b in beats], ["start", "success", "start", "success", "start", "failure"])
        self.assertEqual(beats[4]["runId"], beats[5]["runId"])
        self.assertEqual([e["message"] for e in self.events()], ["nightly"])

    def run_script(self, code):
        env = {**os.environ, "ERRTAP_DSN": DSN, "PYTHONPATH": str(Path(__file__).parent.parent)}
        return subprocess.run([sys.executable, "-c", "import errtap; errtap.init()\n" + code],
                              env=env, capture_output=True, text=True, timeout=30)

    def test_crashes_are_sent_before_the_program_ends(self):
        result = self.run_script("import threading\nt = threading.Thread(target=lambda: 1/0); t.start(); t.join()\nraise RuntimeError('main')")
        self.assertEqual(result.returncode, 1)
        self.assertIn("RuntimeError: main", result.stderr)
        self.assertEqual([(b["type"], b["level"]) for _, _, b in received], [("ZeroDivisionError", "error"), ("RuntimeError", "fatal")])

    @unittest.skipUnless(hasattr(os, "fork"), "needs fork")
    def test_forked_workers_report(self):
        result = self.run_script(
            "import os\nerrtap.capture_message('parent'); errtap.flush()\n"
            "if os.fork() == 0:\n    errtap.capture_message('child'); errtap.flush(); os._exit(0)\nos.wait()")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([b["message"] for _, _, b in received], ["parent", "child"])


if __name__ == "__main__":
    unittest.main()
