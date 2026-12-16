import hashlib
import hmac
import json
import re
import sqlite3
import time
import uuid
from http.cookies import SimpleCookie
from urllib.parse import parse_qs, urlsplit

from article_worker import BASE

ROOT = BASE.parent
FILES = ROOT / "newsroom-public" / "editor-assets"
LEGACY_EDITS = ROOT / "card-news" / "edits.json"
PASSWORD = ROOT / ".newsroom-admin-password"
DATA = ROOT / ".newsroom-admin-data"
SCHEMA = ROOT / "newsroom-worker" / "schema.sql"
ASSETS = {
    "style.css": "text/css; charset=utf-8",
    "editor.js": "text/javascript; charset=utf-8",
    "defaults.json": "application/json; charset=utf-8",
    **{name + ".png": "image/png" for name in ("cover", "launch", "chat", "check")},
}


def secret():
    return PASSWORD.read_text(encoding="utf-8").strip()


def signature(expiry):
    return hmac.new(secret().encode(), f"dn-admin.{expiry}".encode(), "sha256").hexdigest()


def authenticated(request):
    try:
        cookies = SimpleCookie(request.headers.get("Cookie", ""))
        value = cookies["dn_admin"].value
        expiry, signed = value.split(".")
        return int(expiry) > time.time() and hmac.compare_digest(signature(expiry), signed)
    except (OSError, KeyError, ValueError):
        return False


def respond_json(request, data, status=200):
    request.respond("application/json; charset=utf-8", json.dumps(data, ensure_ascii=False).encode(), status)


def redirect(request, cookie=None):
    request.send_response(303)
    request.send_header("Location", "/admin")
    request.send_header("Cache-Control", "no-store")
    request.send_header("Content-Length", "0")
    if cookie:
        request.send_header("Set-Cookie", cookie)
    request.end_headers()


def session(request, value, age):
    secure = "; Secure" if urlsplit(request.headers.get("Origin", "")).scheme == "https" else ""
    return f"dn_admin={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={age}{secure}"


def read(request, limit):
    length = int(request.headers.get("Content-Length", "0"))
    if not 0 < length <= limit:
        raise ValueError("요청 크기를 확인해 주세요.")
    return request.rfile.read(length)


def mutation_allowed(request):
    origin = urlsplit(request.headers.get("Origin", ""))
    return (origin.scheme in ("http", "https") and origin.netloc in {
        request.headers.get("Host"), request.headers.get("X-Forwarded-Host"),
        "vibe-20261214-48.moondo.ai",
    } and request.headers.get("Sec-Fetch-Site") != "cross-site")


def storage():
    DATA.mkdir(mode=0o700, exist_ok=True)
    db = sqlite3.connect(DATA / "cards.sqlite")
    db.executescript(SCHEMA.read_text(encoding="utf-8"))
    return db


def media_type(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return ""


def valid_id(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[a-f0-9-]{36}", value))


def valid_asset(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[a-f0-9]{64}", value))


def validate(project):
    if not isinstance(project, dict):
        raise ValueError("작업 형식을 확인해 주세요.")
    url = urlsplit(project["url"])
    if project["url"] and (url.scheme not in ("http", "https") or not url.hostname or url.username or url.password):
        raise ValueError("원문 주소를 확인해 주세요.")
    if (len(project["title"]) > 220 or len(project["url"]) > 800
            or project["id"] and not valid_id(project["id"])
            or type(project["version"]) is not int or not 0 <= project["version"] <= 1_000_000_000
            or not isinstance(project["cards"], list) or len(project["cards"]) != 4):
        raise ValueError("작업 형식을 확인해 주세요.")
    for card in project["cards"]:
        if (not re.fullmatch(r"#[0-9a-fA-F]{6}", card["background"])
                or card["art"] not in ("", "cover.png", "launch.png", "chat.png", "check.png")
                or "export" in card and not valid_asset(card["export"])
                or not isinstance(card["layers"], list) or len(card["layers"]) > 16):
            raise ValueError("카드 형식을 확인해 주세요.")
        for item in card["layers"]:
            x, y, width, height = (item[field] for field in ("x", "y", "width", "height"))
            if (any(type(dimension) is not int for dimension in (x, y, width, height))
                    or not (0 <= x <= 1032 and 0 <= y <= 1305 and 48 <= width <= 1080-x and 45 <= height <= 1350-y)
                    or not isinstance(item["name"], str) or len(item["name"]) > 40):
                raise ValueError("요소의 위치나 크기를 확인해 주세요.")
            if item["type"] == "image" and valid_asset(item["asset"]):
                continue
            if (item["type"] != "text" or not isinstance(item["text"], str) or len(item["text"]) > 2000
                    or not re.fullmatch(r"#[0-9a-fA-F]{6}", item["color"])
                    or not isinstance(item["size"], int) or not 18 <= item["size"] <= 200
                    or item["weight"] not in (400, 500, 700, 900)
                    or item["align"] not in ("left", "center", "right") or item["family"] not in ("sans", "serif")):
                raise ValueError("글자 또는 이미지 설정을 확인해 주세요.")


def projects(request, path):
    db = storage()
    try:
        with db:
            method = request.command
            if path == "/api/admin/projects" and method == "GET":
                rows = db.execute("SELECT id,title FROM projects ORDER BY updated DESC").fetchall()
                return respond_json(request, [{"id": item[0], "title": item[1]} for item in rows])
            if path == "/api/admin/projects" and method == "POST":
                project = json.loads(read(request, 180_000))
                validate(project)
                ident = project["id"] or str(uuid.uuid4())
                version = project["version"] + 1
                fields = (project["title"], json.dumps(project, ensure_ascii=False), version, int(time.time()*1000))
                if project["id"]:
                    result = db.execute("UPDATE projects SET title=?,data=?,version=?,updated=? WHERE id=? AND version=?",
                                        (*fields, ident, project["version"]))
                    if not result.rowcount:
                        return respond_json(request, {"error": "다른 창에서 작업을 변경했습니다."}, 409)
                else:
                    db.execute("INSERT INTO projects (title,data,version,updated,id) VALUES (?,?,?,?,?)", (*fields, ident))
                db.commit()
                return respond_json(request, {"id": ident, "version": version})
            ident = path.rsplit("/", 1)[-1]
            if valid_id(ident):
                if method == "GET":
                    item = db.execute("SELECT data,version FROM projects WHERE id=?", (ident,)).fetchone()
                    if item:
                        return respond_json(request, {**json.loads(item[0]), "id": ident, "version": item[1]})
                if method == "DELETE":
                    body = json.loads(read(request, 2048))
                    result = db.execute("DELETE FROM projects WHERE id=? AND version=?", (ident, body["version"]))
                    db.commit()
                    if result.rowcount:
                        return respond_json(request, {"deleted": True})
                    return respond_json(request, {"error": "작업이 없거나 다른 창에서 변경했습니다."}, 409)
            return respond_json(request, {"error": "작업을 찾을 수 없습니다."}, 404)
    finally:
        db.close()


def dispatch(request, path):
    method = request.command
    if method != "GET" and not mutation_allowed(request):
        return respond_json(request, {"error": "이 주소에서 보낸 요청만 처리합니다."}, 403)
    try:
        if path == "/admin/login" and method == "POST":
            fields = parse_qs(read(request, 2048).decode())
            value = fields.get("password", [""])[0]
            if not hmac.compare_digest(value.encode(), secret().encode()):
                return respond_json(request, {"error": "비밀번호가 맞지 않습니다."}, 401)
            expiry = int(time.time()) + 8*3600
            return redirect(request, session(request, f"{expiry}.{signature(expiry)}", 8*3600))
        if path == "/admin/logout" and method == "POST":
            return redirect(request, session(request, "", 0))
        logged_in = authenticated(request)
        if path == "/admin" and method == "GET":
            name = "index.html" if logged_in else "login.html"
            return request.respond("text/html; charset=utf-8", (FILES/name).read_bytes())
        if path == "/editor-assets/style.css" and method == "GET":
            return request.respond(ASSETS["style.css"], (FILES/"style.css").read_bytes())
        if not logged_in:
            return respond_json(request, {"error": "관리자 로그인이 필요합니다."}, 401)
        if path.startswith("/editor-assets/") and method == "GET":
            name = path.removeprefix("/editor-assets/")
            if name in ASSETS:
                if name == "defaults.json" and LEGACY_EDITS.exists():
                    return request.respond(ASSETS[name], json.dumps(json.loads(LEGACY_EDITS.read_text())["cards"], ensure_ascii=False).encode())
                return request.respond(ASSETS[name], (FILES/name).read_bytes())
        if path == "/api/admin/media" and method == "POST":
            content = read(request, 8_000_000)
            kind = media_type(content)
            if not kind or kind != request.headers.get_content_type():
                return respond_json(request, {"error": "PNG, JPEG, WebP 이미지만 올릴 수 있습니다."}, 400)
            folder = DATA / "media"
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            ident = hashlib.sha256(content).hexdigest()
            target = folder / ident
            if not target.exists():
                temporary = folder / str(uuid.uuid4())
                temporary.write_bytes(content)
                temporary.replace(target)
            return respond_json(request, {"id": ident}, 201)
        if path.startswith("/api/admin/media/") and method == "GET":
            ident = path.rsplit("/", 1)[-1]
            target = DATA / "media" / ident
            if valid_asset(ident) and target.is_file():
                content = target.read_bytes()
                return request.respond(media_type(content), content)
        if path.startswith("/api/admin/projects"):
            return projects(request, path)
        return respond_json(request, {"error": "페이지를 찾을 수 없습니다."}, 404)
    except (ValueError, TypeError, KeyError, AttributeError) as exc:
        return respond_json(request, {"error": str(exc)}, 400)
