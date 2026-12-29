#!/usr/bin/env python3
"""Optional same-origin preview of two standalone HTML files; no application routing."""
import argparse
import gzip
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

ROOT = Path(__file__).parent
ADMIN = "酒窝Snooker月赛抽签-管理员.html"
PUBLIC = "酒窝Snooker月赛抽签-普通用户.html"
PAGES = {"/" + ADMIN: ROOT / ADMIN, "/" + PUBLIC: ROOT / PUBLIC}
_cache = {}
_cache_lock = threading.Lock()


def page_bytes(path, compressed):
    with _cache_lock:
        mtime = path.stat().st_mtime_ns
        cached = _cache.get(path)
        if not cached or cached["mtime"] != mtime:
            body = path.read_bytes()
            cached = {"mtime": mtime, "body": body, "gzip": gzip.compress(body, compresslevel=5)}
            _cache[path] = cached
        return cached["gzip"] if compressed else cached["body"]


class Handler(BaseHTTPRequestHandler):
    server_version = "JiuwoLocal/1.1"

    def do_GET(self):
        self.respond(send_body=True)

    def do_HEAD(self):
        self.respond(send_body=False)

    def respond(self, send_body):
        path = unquote(urlsplit(self.path).path)
        compressed = False
        if path in PAGES:
            compressed = "gzip" in self.headers.get("Accept-Encoding", "")
            body = page_bytes(PAGES[path], compressed)
            content_type, status = "text/html; charset=utf-8", 200
        elif path == "/healthz":
            body = json.dumps({"status": "ok", "mode": "two-local-html-files"}).encode()
            content_type, status = "application/json; charset=utf-8", 200
        elif path == "/favicon.ico":
            body, content_type, status = b"", "image/x-icon", 204
        else:
            body = "页面不存在。请直接打开管理员或普通用户HTML文件；应用路径留待封装时配置。".encode()
            content_type, status = "text/plain; charset=utf-8", 404
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if compressed:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.end_headers()
        if send_body:
            self.wfile.write(body)


def main():
    parser = argparse.ArgumentParser(description="预览管理员与普通用户两个HTML页面")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    if not all(path.is_file() for path in PAGES.values()):
        parser.error("未找到同目录下的两个HTML页面。")
    try:
        server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError as exc:
        parser.exit(1, f"无法启动本地服务：{exc}\n可用 --port 指定其他端口。\n")
    port = server.server_port
    print(f"管理员：http://127.0.0.1:{port}/{quote(ADMIN)}", flush=True)
    print(f"普通用户：http://127.0.0.1:{port}/{quote(PUBLIC)}", flush=True)
    print("仅本机预览，按文件名访问；数据仍保存在浏览器，不具备跨设备共享或管理员鉴权。", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
