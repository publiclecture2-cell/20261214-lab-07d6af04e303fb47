import json
import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

import admin_cards
import card_news
from article_worker import list_drafts, watch_articles
from planning_worker import ID_PATTERN, PLANNING, PlanningJobs
from sources import SOURCES

BASE = Path(__file__).resolve().parent
KST = ZoneInfo("Asia/Seoul")
MEDIA_TYPES = {"chart.svg": "image/svg+xml", "photo.jpg": "image/jpeg", "photo.png": "image/png"}


def next_check(now):
    local = now.astimezone(KST)
    hour = local.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    if hour.hour < 9:
        return hour.replace(hour=9)
    if hour.hour > 21 or hour.date() > local.date():
        return (local + timedelta(days=1)).replace(hour=9, minute=0, second=0, microsecond=0)
    return hour


def encode(data):
    return json.dumps(data, ensure_ascii=False)


class Records:
    def __init__(self, folder):
        self.state_path = folder / "sources.json"
        self.log_path = folder / "new-items.jsonl"
        self.log_path.touch(exist_ok=True)
        self.state = json.loads(self.state_path.read_text()) if self.state_path.exists() else {}
        entries = [json.loads(line) for line in self.log_path.read_text().splitlines() if line.strip()]
        self.entries = [entry for entry in entries if not entry.get("practice")]
        self.logged = {(entry["source"], entry["url"]) for entry in self.entries}
        self.lock = threading.Lock()

    def update(self, group, name, url, checked, items=None, central=None, error=None):
        with self.lock:
            prior = self.state.get(name, {})
            record = {**prior, "group": group, "url": url, "checked": checked, "error": error}
            if error is None:
                seen = set(prior.get("seen", []))
                with self.log_path.open("a", encoding="utf-8") as log:
                    for entry in items:
                        key = (name, entry["url"])
                        if "seen" in prior and entry["url"] not in seen and key not in self.logged:
                            found = {**entry, "group": group, "source": name, "detected": checked}
                            log.write(encode(found) + "\n")
                            log.flush()
                            os.fsync(log.fileno())
                            self.entries.append(found)
                            self.logged.add(key)
                        seen.add(entry["url"])
                record.update(items=items, last_success=checked, central=central, seen=sorted(seen))
            self.state[name] = record
            temp = self.state_path.with_suffix(".tmp")
            temp.write_text(encode(self.state) + "\n", encoding="utf-8")
            temp.replace(self.state_path)

    def dashboard(self):
        with self.lock:
            sources = []
            for group, name, url, _ in SOURCES:
                record = {key: value for key, value in self.state.get(name, {}).items() if key != "seen"}
                sources.append({**record, "group": group, "name": name, "url": url})
            return {"next": next_check(datetime.now(KST)).isoformat(), "sources": sources,
                    "total": len(self.entries), "new": list(reversed(self.entries[-50:]))}


def scan(records):
    def collect(source):
        group, name, url, read = source
        try:
            items, central = read()
            if not items and not central:
                raise ValueError("응답에서 게시물 목록을 찾지 못했습니다.")
            if any(not all(post.get(key) for key in ("title", "published", "url")) for post in items):
                raise ValueError("제목·게시일·원문 링크가 빠진 항목이 있습니다.")
        except Exception as exc:
            logging.warning("%s — %s", name, exc)
            records.update(group, name, url, datetime.now(KST).isoformat(),
                           error=str(exc) if str(exc) else type(exc).__name__)
        else:
            records.update(group, name, url, datetime.now(KST).isoformat(), items, central)
            logging.info("%s — %d건", name, len(items))

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(collect, SOURCES))


def schedule(records, stop):
    target = next_check(datetime.now(KST))
    if any(name not in records.state for _, name, _, _ in SOURCES):
        scan(records)
    while not stop.is_set():
        delay = (target - datetime.now(KST)).total_seconds()
        if stop.wait(max(0, min(delay, 60))):
            return
        if datetime.now(KST) >= target:
            scan(records)
            target = next_check(datetime.now(KST))


def serve():
    records = Records(BASE)
    planning = PlanningJobs()

    class Handler(BaseHTTPRequestHandler):
        def respond(self, content_type, body, status=200):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_DELETE(self):
            if self.path.startswith("/api/admin/"):
                return admin_cards.dispatch(self, self.path)
            self.send_error(404)

        def do_POST(self):
            if self.path.startswith(("/api/admin/", "/admin/")):
                return admin_cards.dispatch(self, self.path)

            if self.path == "/api/card-news":
                if not admin_cards.authenticated(self) or not admin_cards.mutation_allowed(self):
                    self.send_error(403)
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    if self.headers.get_content_type() != "application/json" or not 0 < length <= 180_000:
                        raise ValueError("저장 요청 형식을 확인해 주세요.")
                    result = card_news.update(json.loads(self.rfile.read(length)))
                except (ValueError, KeyError, TypeError) as exc:
                    self.respond("application/json; charset=utf-8", encode({"error": str(exc)}).encode(), 400)
                else:
                    self.respond("application/json; charset=utf-8", encode(result).encode())
                return
            if self.path != "/api/planning":
                self.send_error(404)
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if self.headers.get_content_type() != "application/json" or not 0 < length <= 1024:
                    raise ValueError("기사 선택 요청을 확인해 주세요.")
                request = json.loads(self.rfile.read(length))
                job = planning.enqueue(request["id"])
            except (ValueError, KeyError, TypeError) as exc:
                self.respond("application/json; charset=utf-8", encode({"error": str(exc)}).encode(), 400)
            else:
                self.respond("application/json; charset=utf-8", encode(job).encode(), 202)

        def do_GET(self):
            path = self.path.partition("?")[0]
            if path == "/admin" or path.startswith(("/editor-assets/", "/api/admin/")):
                return admin_cards.dispatch(self, path)
            if path == "/api/card-news" and not admin_cards.authenticated(self):
                self.send_error(401)
                return
            if path == "/api/card-news":
                self.respond("application/json; charset=utf-8", encode(card_news.current()).encode())
                return
            if path == "/card-news" or path.startswith("/card-news/"):
                name = path.removeprefix("/card-news").lstrip("/") or "index.html"
                if name == "index.html" and not admin_cards.authenticated(self):
                    return admin_cards.redirect(self)
                if name not in card_news.ASSETS:
                    self.send_error(404)
                    return
                self.respond(card_news.ASSETS[name], (card_news.FOLDER / name).read_bytes())
                return
            if self.path == "/":
                content_type = "text/html; charset=utf-8"
                body = (BASE / "home.html").read_bytes()
            elif self.path.partition("?")[0] in ("/newsroom", "/edition", "/index.html"):
                content_type = "text/html; charset=utf-8"
                body = (BASE / "index.html").read_bytes()
            elif self.path == "/api/newsroom":
                content_type = "application/json; charset=utf-8"
                body = encode(records.dashboard()).encode()
            elif self.path == "/api/drafts":
                content_type = "application/json; charset=utf-8"
                body = encode(list_drafts()).encode()
            elif self.path == "/api/planning":
                content_type = "application/json; charset=utf-8"
                body = encode(planning.dashboard()).encode()
            elif self.path.startswith("/planning-media/"):
                parts = self.path.split("/")
                if (len(parts) != 4 or not ID_PATTERN.fullmatch(parts[2])
                        or parts[3] not in MEDIA_TYPES):
                    self.send_error(404)
                    return
                try:
                    body = (PLANNING / parts[2] / parts[3]).read_bytes()
                except FileNotFoundError:
                    self.send_error(404)
                    return
                content_type = MEDIA_TYPES[parts[3]]
            else:
                self.send_error(404)
                return
            self.respond(content_type, body)

    stop = threading.Event()
    with ThreadingHTTPServer(("0.0.0.0", 8080), Handler) as server:
        worker = threading.Thread(target=schedule, args=(records, stop))
        articles = threading.Thread(target=watch_articles, args=(stop,), daemon=True)
        features = threading.Thread(target=planning.run, args=(stop,), daemon=True)
        worker.start()
        articles.start()
        features.start()
        logging.info("뉴스룸 미리보기 — 0.0.0.0:8080")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            stop.set()
            worker.join()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    serve()
