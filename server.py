#!/usr/bin/env python3
"""Lokální server pro ride-app: servíruje statické soubory a poskytuje
API pro nahrávání a historii GPX jízd. Vše se ukládá na disk do rides/.

Spuštění:  python3 server.py [port]   (výchozí 8765)
API:
  GET  /api/rides          -> seznam jízd (index)
  GET  /api/rides/<id>     -> zpracovaná data jízdy
  POST /api/upload         -> tělo = GPX, hlavička X-Filename; uloží + zpracuje
  DELETE /api/rides/<id>   -> smaže jízdu
"""
import json
import os
import re
import sys
import uuid
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote

from generate_data import process_gpx

ROOT = os.path.dirname(os.path.abspath(__file__))
RIDES_DIR = os.path.join(ROOT, "rides")
INDEX_FILE = os.path.join(RIDES_DIR, "index.json")
MAX_UPLOAD = 50 * 1024 * 1024  # 50 MB
ID_RE = re.compile(r"^[a-f0-9]{12}$")


def ensure_dirs():
    os.makedirs(RIDES_DIR, exist_ok=True)
    if not os.path.exists(INDEX_FILE):
        with open(INDEX_FILE, "w", encoding="utf-8") as f:
            json.dump([], f)


def load_index():
    try:
        with open(INDEX_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return []


def save_index(idx):
    with open(INDEX_FILE, "w", encoding="utf-8") as f:
        json.dump(idx, f, ensure_ascii=False, indent=2)


def safe_name(name):
    name = os.path.basename(name or "jízda")
    name = re.sub(r"\.gpx$", "", name, flags=re.IGNORECASE)
    return name.strip() or "jízda"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # ---------- helpers ----------
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _error(self, code, msg):
        self._json({"error": msg}, code)

    def _ride_path(self, rid, ext):
        if not ID_RE.match(rid):
            return None
        return os.path.join(RIDES_DIR, f"{rid}.{ext}")

    # ---------- GET ----------
    def do_GET(self):
        if self.path == "/api/rides":
            return self._json(load_index())
        m = re.match(r"^/api/rides/([^/]+)$", self.path)
        if m:
            rid = m.group(1)
            path = self._ride_path(rid, "json")
            if not path or not os.path.exists(path):
                return self._error(404, "Jízda nenalezena.")
            with open(path, "r", encoding="utf-8") as f:
                return self._json(json.load(f))
        # statické soubory
        return super().do_GET()

    # ---------- POST ----------
    def do_POST(self):
        if self.path != "/api/upload":
            return self._error(404, "Neznámý endpoint.")
        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            return self._error(400, "Chybná délka.")
        if length <= 0:
            return self._error(400, "Prázdné tělo.")
        if length > MAX_UPLOAD:
            return self._error(413, "Soubor je příliš velký (limit 50 MB).")

        raw = self.rfile.read(length)
        filename = self.headers.get("X-Filename", "jízda.gpx")

        try:
            payload = process_gpx(raw)
        except Exception as exc:  # noqa: BLE001
            return self._error(400, f"Nepodařilo se zpracovat GPX: {exc}")

        rid = uuid.uuid4().hex[:12]
        name = safe_name(unquote(filename))
        try:
            with open(os.path.join(RIDES_DIR, f"{rid}.gpx"), "wb") as f:
                f.write(raw)
            with open(os.path.join(RIDES_DIR, f"{rid}.json"), "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False)
        except OSError as exc:
            return self._error(500, f"Uložení selhalo: {exc}")

        st = payload["stats"]
        entry = {
            "id": rid,
            "name": name,
            "date": st.get("start"),
            "uploaded": datetime.now(timezone.utc).isoformat(),
            "distance_km": st.get("distance_km"),
            "gain_pedaled": st.get("gain_pedaled"),
            "gain_lift": st.get("gain_lift"),
            "loss": st.get("loss"),
            "total_time": st.get("total_time"),
            "max_ele": st.get("max_ele"),
        }
        idx = load_index()
        idx.insert(0, entry)
        save_index(idx)
        return self._json({"ride": entry}, 201)

    # ---------- DELETE ----------
    def do_DELETE(self):
        m = re.match(r"^/api/rides/([^/]+)$", self.path)
        if not m:
            return self._error(404, "Neznámý endpoint.")
        rid = m.group(1)
        if not ID_RE.match(rid):
            return self._error(400, "Neplatné id.")
        for ext in ("json", "gpx"):
            p = os.path.join(RIDES_DIR, f"{rid}.{ext}")
            if os.path.exists(p):
                os.remove(p)
        idx = [e for e in load_index() if e.get("id") != rid]
        save_index(idx)
        return self._json({"ok": True})


def main():
    ensure_dirs()
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"Ride-app běží na  http://localhost:{port}/")
    print(f"Data se ukládají do {RIDES_DIR}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nKonec.")
        server.shutdown()


if __name__ == "__main__":
    main()
