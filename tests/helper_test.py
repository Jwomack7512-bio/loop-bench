"""Tests the helper on a spare port, in a temporary folder.   python tests/helper_test.py"""
import http.client, json, os, re, shutil, subprocess, sys, tempfile, time, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 47990


class HelperTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="lb-helper-")
        shutil.copy(os.path.join(ROOT, "loop_bench.py"), cls.dir)
        shutil.copytree(os.path.join(ROOT, "app"), os.path.join(cls.dir, "app"))
        cls.out = os.path.join(cls.dir, "videos")
        os.makedirs(cls.out)
        with open(os.path.join(cls.dir, "config.json"), "w") as fh:
            json.dump({"output_dir": cls.out}, fh)
        cls.data = bytes(range(256)) * 400
        with open(os.path.join(cls.out, "a b.mp4"), "wb") as fh:
            fh.write(cls.data)
        with open(os.path.join(cls.dir, "secret.mp4"), "wb") as fh:
            fh.write(b"no")
        cls.proc = subprocess.Popen([sys.executable, os.path.join(cls.dir, "loop_bench.py"), "--dev", "--port", str(PORT)], stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                page = cls.ask("GET", "/")[2]
                break
            except OSError:
                time.sleep(0.1)
        cls.token = re.search(rb'name="loop-bench-helper" content="([^"]+)"', page).group(1).decode()

    @classmethod
    def tearDownClass(cls):
        cls.proc.kill(); cls.proc.wait()
        shutil.rmtree(cls.dir, ignore_errors=True)

    @classmethod
    def ask(cls, method, path, body=None, **headers):
        c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
        c.request(method, path, body, {k.replace("_", "-"): v for k, v in headers.items()})
        r = c.getresponse()
        return r.status, dict(r.getheaders()), r.read()

    def video(self, path, **h):
        from urllib.parse import quote
        return self.ask("GET", f"/api/video?path={quote(path)}&token={self.token}", **h)

    def post(self, path, body=b"", **h):
        return self.ask("POST", path, body, X_LB_Token=self.token, **h)

    def test_ranges(self):
        p = os.path.join(self.out, "a b.mp4")
        code, h, body = self.video(p)
        self.assertEqual((code, body, h["Accept-Ranges"]), (200, self.data, "bytes"))
        for rng, a, b in (("bytes=0-", 0, len(self.data)), ("bytes=100-299", 100, 300), ("bytes=-50", len(self.data) - 50, len(self.data)), ("bytes=102000-999999", 102000, len(self.data))):
            code, h, body = self.video(p, Range=rng)
            self.assertEqual((code, body), (206, self.data[a:b]), rng)
            self.assertEqual(h["Content-Range"], f"bytes {a}-{b - 1}/{len(self.data)}")
        self.assertEqual(self.video(p, Range="bytes=999999-")[0], 416)

    def test_only_own_videos(self):
        for bad in (os.path.join(self.dir, "secret.mp4"), os.path.join(self.out, "..", "secret.mp4"), os.path.join(self.dir, "config.json"), r"C:\Windows\win.ini", ""):
            self.assertEqual(self.video(bad)[0], 404, bad)

    def test_guards(self):
        self.assertEqual(self.ask("GET", "/api/status")[0], 403)
        self.assertEqual(self.ask("POST", "/api/save?name=x.mp4", b"abc")[0], 403)
        self.assertEqual(self.ask("GET", "/", Host="evil.example")[0], 403)
        self.assertEqual(self.post("/api/save?name=x.mp4", b"abc", Origin="https://evil.example")[0], 403)
        self.assertEqual(self.ask("GET", "/../loop_bench.py")[0], 404)
        self.assertEqual(self.ask("GET", "/..%5cconfig.json")[0], 404)

    def test_save(self):
        for want in ("clip.mp4", "clip (2).mp4"):
            code, _, body = self.post("/api/save?name=clip.mp4", b"video")
            self.assertEqual((code, json.loads(body)["name"]), (200, want))
        self.assertEqual(self.post("/api/save?name=evil.exe", b"x")[0], 400)
        code, _, body = self.post("/api/save?name=..%2F..%2Fup.mp4", b"x")
        self.assertEqual(os.path.dirname(json.loads(body)["path"]), self.out)

    def test_pieces(self):
        for pos, part in ((0, b"aaaa"), (4, b"bbbb"), (1, b"XX")):
            self.assertEqual(self.post(f"/api/write?id=abcdefgh1&pos={pos}", part)[0], 200)
        code, _, body = self.post("/api/write/done", json.dumps({"id": "abcdefgh1", "name": 'A "b": c?'}))
        r = json.loads(body)
        self.assertEqual((code, r["name"]), (200, "A 'b' - c-.mp4"))
        with open(r["path"], "rb") as fh:
            self.assertEqual(fh.read(), b"aXXabbbb")
        self.assertEqual(self.post("/api/write?id=../../x&pos=0", b"x")[0], 500)
        self.assertEqual(self.post("/api/write?id=abcdefgh2&pos=-5", b"x")[0], 400)


if __name__ == "__main__":
    unittest.main()
