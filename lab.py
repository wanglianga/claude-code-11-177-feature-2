import argparse
from contextlib import contextmanager
import json
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
CLIENT_ROOT = HERE / "client-delivery"  # 客户交付素材，位于公开站点根目录之外
CLIENT_COOKIE = "client=A; Path=/; HttpOnly; SameSite=Strict"


class StudioState:
    """工作室服务端状态：撤回记录保存在内存中，对所有访客会话生效；重启进程即重置演练。"""

    def __init__(self):
        self._lock = threading.Lock()
        self._withdrawn = set()

    def withdraw(self, work_id):
        with self._lock:
            self._withdrawn.add(work_id)

    def withdrawn_ids(self):
        with self._lock:
            return sorted(self._withdrawn)

    def is_withdrawn(self, work_id):
        with self._lock:
            return work_id in self._withdrawn


@contextmanager
def hosting(root, host="127.0.0.1", port=0):
    root = Path(root).resolve()
    manifest = json.loads((root / "lab.json").read_text(encoding="utf-8"))
    catalog = json.loads((root / "catalog.json").read_text(encoding="utf-8"))
    state = StudioState()

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=root)

        def log_message(self, fmt, *args):
            pass

        def guess_type(self, path):
            mime = super().guess_type(path)
            return mime + "; charset=utf-8" if mime == "text/plain" else mime

        # ---- 响应辅助 -------------------------------------------------
        def respond(self, status, content_type, body, cookie=None, write_body=True):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            # Cache-Control: no-store 统一由 end_headers() 下发，避免重复头
            self.send_header("Content-Length", str(len(body)))
            if cookie:
                self.send_header("Set-Cookie", cookie)
            self.end_headers()
            if write_body and self.command != "HEAD":
                self.wfile.write(body)

        def send_json(self, payload, status=200):
            self.respond(status, "application/json; charset=utf-8",
                         json.dumps(payload, ensure_ascii=False).encode("utf-8"))

        def public_catalog(self):
            withdrawn = set(state.withdrawn_ids())
            works = []
            for work in catalog["works"]:
                # 目录数据只含已签授权作品；P3 不在 catalog.json 中，天然不会出现在任何公开视图
                item = dict(work)
                item["status"] = "withdrawn" if work["id"] in withdrawn else "available"
                works.append(item)
            return {"works": works, "next": catalog.get("next")}

        def has_client_session(self):
            cookies = self.headers.get("Cookie", "")
            return "client=A" in [c.strip() for c in cookies.split(";")]

        # ---- 路由 -----------------------------------------------------
        def handle_api(self, path, write_body):
            if path == "/api/state":
                self.send_json({"withdrawnIds": state.withdrawn_ids()})
                return True
            if path == "/api/catalog":
                self.send_json(self.public_catalog())
                return True
            if path == "/api/withdraw" and self.command == "POST":
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b"{}"
                try:
                    payload = json.loads(raw.decode("utf-8") or "{}")
                except json.JSONDecodeError:
                    payload = {}
                work_id = payload.get("id", "P1")
                delay = manifest.get("delay_ms", {}).get("/api/withdraw", 0)
                if delay:
                    time.sleep(delay / 1000)
                state.withdraw(work_id)
                self.send_json({"ok": True, "withdrawnIds": state.withdrawn_ids()})
                return True
            if path == "/client-session":
                # 建立甲客户的独立交付会话（HttpOnly Cookie），不写入任何公开状态
                self.respond(200, "text/plain; charset=utf-8",
                             "Client fixture session".encode("utf-8"),
                             cookie=CLIENT_COOKIE, write_body=write_body)
                return True
            if path == "/client/P1.png":
                if not self.has_client_session():
                    self.send_error(403, "Client delivery requires a client session")
                    return True
                body = (CLIENT_ROOT / "P1.png").read_bytes()
                self.respond(200, "image/png", body, write_body=write_body)
                return True
            return False

        def do_GET(self):
            self._dispatch(write_body=True)

        def do_HEAD(self):
            self._dispatch(write_body=False)

        def do_POST(self):
            self._dispatch(write_body=True)

        def _dispatch(self, write_body):
            path = urlsplit(self.path).path
            try:
                if self.handle_api(path, write_body):
                    return
                if self.command == "POST":
                    self.send_error(404, "Unknown API endpoint")
                    return
                # 撤回后公开原图立即下线：任何访客都拿不到 P1 原图
                if path == "/P1.png" and state.is_withdrawn("P1"):
                    self.send_error(410, "This public work has been withdrawn")
                    return
                delay = manifest.get("delay_ms", {}).get(path, 0)
                if delay and write_body:
                    time.sleep(delay / 1000)
                if write_body:
                    super().do_GET()
                else:
                    super().do_HEAD()
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                return

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            for name, value in manifest.get("headers", {}).get(
                    urlsplit(self.path).path, {}).items():
                self.send_header(name, value)
            super().end_headers()

    ThreadingHTTPServer.allow_reuse_address = True
    with ThreadingHTTPServer((host, port), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://{host}:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("site", default="dist", nargs="?")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    with hosting(args.site, args.host, args.port) as url:
        print(url, flush=True)
        threading.Event().wait()
