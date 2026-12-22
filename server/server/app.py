"""CrossPaths API (Flask). One process, SQLite, encrypted timeline files on disk."""
import gzip
import hashlib
import json
import math
import os
import re
import secrets
import sqlite3
import threading
import time
from functools import wraps

from flask import Flask, Request, abort, g, jsonify, make_response, request, send_from_directory
from werkzeug.exceptions import HTTPException, InternalServerError

from crosspaths.geo import haversine_m
from crosspaths.importers import ImportFailed, Limits, format_label, parse_files
from crosspaths.privacy import detect_anchor_zones
from crosspaths.spoofcheck import assess

from . import analysis, retention, runner
from .config import Config
from .notifications import send_expo_push
from .db import audit, close_db, get_db, init_db, new_id
from .security import hash_password, make_token, read_token, verify_password
from .store import delete_points, load_points, load_times, save_points

HANDLE_RE = re.compile(r"^[a-z0-9_.]{3,30}$")
HERE = os.path.dirname(os.path.abspath(__file__))
MAX_FILES = 2000              # in one upload
BAD_INVITES = " invite"       # their row in login_failures: no username can start with a space
UPLOAD_GONE = "Your timeline was deleted after its storage time ended. Upload it again to continue."
CHECK_GONE = "This check was deleted or has expired."
CHECK_ANSWERED = "This check was already answered or has expired."
NO_CONNECTION = "You're no longer connected with this person."
TOO_MANY_FILES = f"Too many files at once (limit {MAX_FILES:,}). Put them in a .zip and upload that."
OWN_CODE = "That's your own code. The other person needs to scan it."
CODE_GONE = "This code has expired or was already used. Ask for a new one."
BAD_PLACE = "Pick a place on the map first."
LIMIT_NAMES = {"upload": "uploads", "connection_request": "requests", "check": "checks", "check_pair": "checks with this person",
               "pair_code": "QR codes", "shake": "shakes"}


class ManyFilesRequest(Request):
    max_form_parts = MAX_FILES + 1   # the framework's own limit is 1,000 files


class App(Flask):
    request_class = ManyFilesRequest


def create_app(overrides=None, start_background=True):
    overrides = overrides or {}
    if "SECRET_KEY" in overrides and "DATA_KEY" in overrides:
        os.makedirs(overrides.get("DATA_DIR", Config.DATA_DIR), exist_ok=True)
    else:
        Config.load_keys()
    app = App(__name__, static_folder=os.path.join(HERE, "static"), static_url_path="/static")
    app.config.from_object(Config)
    app.config.update(overrides)
    app.config["MAX_CONTENT_LENGTH"] = app.config["MAX_UPLOAD_MB"] * 1024 * 1024
    app.config["DATA_PATH"] = init_db(app.config["DATA_DIR"])
    app.teardown_appcontext(close_db)
    if start_background:
        runner.fail_interrupted(app)
        runner.purge(app)
        runner.start_purge_loop(app)

    # ---------------- helpers ----------------
    def err(msg, code=400, retry_after=None):
        out = {"error": msg}
        if retry_after is not None:
            out["retry_after"] = retry_after = max(1, math.ceil(retry_after))
        resp = jsonify(out)
        resp.status_code = code
        if retry_after is not None:
            resp.headers["Retry-After"] = str(retry_after)
        abort(resp)

    def auth(fn):
        @wraps(fn)
        def wrapper(*a, **kw):
            h = request.headers.get("Authorization", "")
            uid = read_token(h[7:], app.config["SECRET_KEY"]) if h.startswith("Bearer ") else None
            user = get_db().execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone() if uid else None
            if not user:
                err("Please sign in again.", 401)
            g.user = user
            return fn(*a, **kw)
        return wrapper

    def today():
        return time.strftime("%Y-%m-%d", time.gmtime())

    def over_limit(user_id, *actions):
        """Count one use of each (action, per_day), or count nothing and return the one that is used up."""
        db = get_db()
        for action, per_day in actions:
            row = db.execute("SELECT n FROM usage_counters WHERE user_id=? AND action=? AND day=?", (user_id, action, today())).fetchone()
            if (row["n"] if row else 0) >= per_day:
                return action, per_day
        for action, _ in actions:
            db.execute("INSERT INTO usage_counters (user_id, action, day, n) VALUES (?,?,?,1) "
                       "ON CONFLICT(user_id, action, day) DO UPDATE SET n = n + 1", (user_id, action, today()))
        return None

    def limit(*actions):
        hit = over_limit(g.user["id"], *actions)
        if hit:
            left = 86400 - time.time() % 86400   # counters are per UTC day
            err(f"You've reached today's limit for {LIMIT_NAMES[hit[0].split(':')[0]]} ({hit[1]}). "
                f"Try again in {math.ceil(left / 3600)} h.", 429, left)

    def check_limits(other_id):
        return ("check", app.config["LIMIT_CHECKS_PER_DAY"]), ("check_pair:" + other_id, app.config["LIMIT_CHECKS_PER_PAIR_PER_DAY"])

    def body():
        d = request.get_json(silent=True)
        if not isinstance(d, dict):
            return {}
        try:
            json.dumps(d, ensure_ascii=False).encode()
        except UnicodeEncodeError:   # half an emoji: can be neither stored nor hashed
            err("Some of that text can't be read. Type it again.")
        return d

    def ident(v):
        """An id from a request: text, or None. Never a number or object SQLite would choke on."""
        return None if v in (None, "") else str(v)[:64]

    def user_dict(u):
        return {"id": u["id"], "handle": u["handle"], "display_name": u["display_name"],
                "upload_keep_hours": retention.keep_hours(app.config, u)}

    def num(v, lo, hi, default):
        try:
            v = float(v)
        except (TypeError, ValueError, OverflowError):
            return default
        return max(lo, min(hi, v)) if math.isfinite(v) else default

    def opt_ts(v):
        if v in (None, ""):
            return None
        try:
            v = float(v)
        except (TypeError, ValueError, OverflowError):
            v = math.nan
        return v if math.isfinite(v) else err("Choose a valid date.")

    def date_range(d):
        df, dt = opt_ts(d.get("date_from")), opt_ts(d.get("date_to"))
        if df is not None and dt is not None and df >= dt:
            err("The start date must be before the end date.")
        return df, dt

    def coords(lat, lon, msg):
        try:
            lat, lon = float(lat), float(lon)
        except (TypeError, ValueError, OverflowError):
            err(msg)
        if not (abs(lat) <= 90 and abs(lon) <= 180):   # written so that nan fails too
            err(msg)
        return lat, lon

    def check_settings(d):
        return int(num(d.get("radius_m"), 25, 500, 100)), int(num(d.get("window_min"), 1, 240, 15) * 60)

    def notify(user_id, title, msg, data=None):
        toks = [r["push_token"] for r in get_db().execute(
            "SELECT push_token FROM devices WHERE user_id=?", (user_id,)).fetchall()]
        if toks:
            threading.Thread(target=send_expo_push, args=(toks, title, msg, data), daemon=True).start()

    # ---------------- static / config ----------------
    page = {}   # the web app, compressed once per version of the file

    def web_app():
        path = os.path.join(app.static_folder, "index.html")
        st = os.stat(path)
        key = (st.st_mtime_ns, st.st_size)
        cur = page.get("current")
        if not cur or cur["key"] != key:
            with open(path, "rb") as f:
                raw = f.read()
            cur = page["current"] = {"key": key, "raw": raw, "gzip": gzip.compress(raw, 9),
                                     "etag": hashlib.sha256(raw).hexdigest()[:20]}
        zipped = request.accept_encodings["gzip"] > 0
        resp = make_response(cur["gzip"] if zipped else cur["raw"])
        resp.mimetype = "text/html"
        if zipped:
            resp.headers["Content-Encoding"] = "gzip"
        resp.headers["Vary"] = "Accept-Encoding"
        resp.headers["Cache-Control"] = "no-cache"
        resp.set_etag(cur["etag"] + ("-gz" if zipped else ""))
        return resp.make_conditional(request)

    @app.get("/")
    def index():
        return web_app()

    @app.get("/manifest.webmanifest")
    def manifest():
        return send_from_directory(app.static_folder, "manifest.webmanifest", mimetype="application/manifest+json")

    @app.get("/sw.js")
    def sw():
        resp = send_from_directory(app.static_folder, "sw.js", mimetype="text/javascript")
        resp.headers["Service-Worker-Allowed"] = "/"
        return resp

    @app.get("/api/config")
    def config():
        c = app.config
        return jsonify({"map_style": c["MAP_STYLE_URL"], "max_upload_mb": c["MAX_UPLOAD_MB"],
                        "invite_required": bool(c["INVITE_CODE"]), "registration_open": c["ALLOW_REGISTRATION"],
                        "upload_ttl_hours": c["UPLOAD_TTL_HOURS"], "results_ttl_days": c["RESULTS_TTL_DAYS"],
                        "upload_keep_options": retention.keep_options(c),
                        # Same value at every address of this server (main, backup, tunnel), different on any
                        # other server: lets the app switch addresses without ever sending its token elsewhere.
                        "instance": hashlib.sha256(("instance:" + c["SECRET_KEY"]).encode()).hexdigest()[:16],
                        "version": c["VERSION"]})

    @app.after_request
    def headers(resp):
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("Referrer-Policy", "no-referrer")
        resp.headers.setdefault("X-Frame-Options", "DENY")
        if request.path.startswith("/api/"):
            resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.errorhandler(413)
    def too_big(_e):
        if (request.content_length or 0) <= app.config["MAX_CONTENT_LENGTH"]:   # it was the number of parts
            return jsonify({"error": TOO_MANY_FILES}), 413
        return jsonify({"error": f"File too large (limit {app.config['MAX_UPLOAD_MB']} MB). Trim the export to a shorter date range, or upload only the files with your routes, and try again."}), 413

    # Clients always read JSON from /api/: never hand them an HTML error page.
    @app.errorhandler(HTTPException)
    def http_error(e):
        if not request.path.startswith("/api/"):
            return e
        msg = ("Something went wrong on the server. Please try again." if e.code >= 500 else
               "This server doesn't have that feature. It may need an update." if e.code in (404, 405) else
               "The server couldn't read that request. Please try again.")
        return jsonify({"error": msg}), e.code

    @app.errorhandler(Exception)
    def crashed(_e):
        app.logger.exception("%s %s failed", request.method, request.path)
        return http_error(InternalServerError())

    # ---------------- auth ----------------
    def too_many_tries(key, allowed, what):
        """Refuse once there have been `allowed` failures in the last 15 minutes."""
        rows = get_db().execute("SELECT at FROM login_failures WHERE handle=? AND at>? ORDER BY at DESC LIMIT ?",
                                (key, time.time() - 900, allowed)).fetchall()
        if len(rows) >= allowed:
            wait = rows[-1]["at"] + 900 - time.time()
            m = max(1, math.ceil(wait / 60))
            err(f"Too many wrong {what}. Try again in {m} minute{'' if m == 1 else 's'}.", 429, wait)

    def count_failure(key):
        get_db().execute("INSERT INTO login_failures (handle, at) VALUES (?,?)", (key, time.time()))
        get_db().commit()

    @app.post("/api/register")
    def register():
        c, d = app.config, body()
        if not c["ALLOW_REGISTRATION"]:
            err("This server isn't taking new accounts. Ask the person who runs it.", 403)
        if c["INVITE_CODE"]:
            too_many_tries(BAD_INVITES, 30, "invite codes")
            if str(d.get("invite") or "").strip() != c["INVITE_CODE"]:
                if d.get("invite"):
                    count_failure(BAD_INVITES)
                err("That invite code isn't right. Check it with the person who invited you.", 403)
        handle = str(d.get("handle", "")).strip().lower().lstrip("@")
        pw = str(d.get("password", ""))
        if not HANDLE_RE.match(handle):
            err("Usernames are 3\u201330 characters: English letters, numbers, dots and underscores.")
        if len(pw) < 10:
            err("Use a password with at least 10 characters.")
        db = get_db()
        taken = "That username is taken. Try another, or sign in if it's yours."
        if db.execute("SELECT 1 FROM users WHERE handle=?", (handle,)).fetchone():
            err(taken, 409)
        uid, name = new_id(), d.get("display_name")
        name = (name.strip()[:40] if isinstance(name, str) else "") or handle
        try:
            db.execute("INSERT INTO users (id, handle, display_name, pw_hash, created_at) VALUES (?,?,?,?,?)",
                       (uid, handle, name, hash_password(pw), time.time()))
        except sqlite3.IntegrityError:   # taken a moment ago, by a second tap or someone else
            err(taken, 409)
        audit(db, uid, "register")
        db.commit()
        return jsonify({"token": make_token(uid, c["SECRET_KEY"]),
                        "user": user_dict(db.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone())})

    @app.post("/api/login")
    def login():
        d, db = body(), get_db()
        handle = str(d.get("handle", "")).strip().lower().lstrip("@")
        too_many_tries(handle, 8, "passwords")
        u = db.execute("SELECT * FROM users WHERE handle=?", (handle,)).fetchone()
        if not u or not verify_password(str(d.get("password", "")), u["pw_hash"]):
            count_failure(handle)
            err("Wrong username or password.", 401)
        db.execute("DELETE FROM login_failures WHERE handle=?", (handle,))
        db.commit()
        return jsonify({"token": make_token(u["id"], app.config["SECRET_KEY"]), "user": user_dict(u)})

    @app.get("/api/me")
    @auth
    def me():
        return jsonify(user_dict(g.user))

    @app.put("/api/me/settings")
    @auth
    def update_settings():
        d, db = body(), get_db()
        if "upload_keep_hours" in d:
            try:
                h = float(d["upload_keep_hours"])
            except (TypeError, ValueError, OverflowError):
                h = -1.0
            if h not in retention.keep_options(app.config):
                err("This server doesn't allow that length of time. Choose one from the list.")
            db.execute("UPDATE users SET keep_hours=? WHERE id=?", (h, g.user["id"]))
            # Applies to timelines already uploaded too: shortening it deletes the ones past it now.
            for r in db.execute("SELECT id, created_at FROM uploads WHERE user_id=? AND purged_at IS NULL", (g.user["id"],)).fetchall():
                db.execute("UPDATE uploads SET purge_after=? WHERE id=?", (retention.purge_time(r["created_at"], h), r["id"]))
            audit(db, g.user["id"], "settings", None, {"upload_keep_hours": h})
            db.commit()
            runner.purge(app)
        return jsonify(user_dict(db.execute("SELECT * FROM users WHERE id=?", (g.user["id"],)).fetchone()))

    # ---------------- push devices ----------------
    @app.post("/api/devices")
    @auth
    def register_device():
        d = body()
        platform, token = d.get("platform"), str(d.get("push_token", "")).strip()
        if platform not in ("ios", "android") or not token:
            err("platform (ios|android) and push_token are required")
        db, now = get_db(), time.time()
        db.execute("INSERT INTO devices (id, user_id, platform, push_token, created_at, last_seen) VALUES (?,?,?,?,?,?) "
                   "ON CONFLICT(user_id, push_token) DO UPDATE SET last_seen=excluded.last_seen, platform=excluded.platform",
                   (new_id(), g.user["id"], platform, token, now, now))
        db.commit()
        return jsonify({"ok": True})

    @app.delete("/api/devices")
    @auth
    def unregister_device():
        token = str(body().get("push_token", "")).strip()
        db = get_db()
        db.execute("DELETE FROM devices WHERE user_id=? AND push_token=?", (g.user["id"], token))
        db.commit()
        return jsonify({"ok": True})

    # ---------------- uploads ----------------
    def upload_dict(r):
        reasons = json.loads(r["trust_reasons"] or "[]")
        return {"id": r["id"], "format": r["fmt"], "format_label": format_label(r["fmt"]), "points": r["points_count"],
                "from": r["ts_min"], "to": r["ts_max"], "created_at": r["created_at"],
                "expires_at": None if r["purge_after"] >= retention.FOREVER else r["purge_after"], "expired": r["purged_at"] is not None,
                "trust": {"level": r["trust_level"], "score": r["trust_score"], "reasons": reasons},
                "zones": [{**z, "place": z.get("place", "")} for z in json.loads(r["zones"] or "[]")]}

    def name_zones(upload_id):   # in the background: the first lookup may download the place list
        if app.config["PLACE_NAMES"]:
            threading.Thread(target=runner.name_zones, args=(app, upload_id), daemon=True).start()

    @app.post("/api/uploads")
    @auth
    def upload():
        files = [f for f in request.files.getlist("file") if f]
        if not files:
            err("No file arrived. Choose your location file and try again.")
        if len(files) > MAX_FILES:
            err(TOO_MANY_FILES)
        limit(("upload", app.config["LIMIT_UPLOADS_PER_DAY"]))
        get_db().commit()   # don't hold the database locked while a big file is read
        with runner.one_at_a_time:
            uid, imported = read_upload(files)
        name_zones(uid)
        out = upload_dict(own_upload(uid))
        out["import"] = {"formats": imported.formats, "skipped": len(imported.skipped), "skipped_names": imported.skipped[:5]}
        return jsonify(out), 201

    def unusable(msg):
        """Nothing was stored, so the attempt doesn't count towards the daily limit."""
        db = get_db()
        db.execute("UPDATE usage_counters SET n=n-1 WHERE user_id=? AND action='upload' AND day=? AND n>0", (g.user["id"], today()))
        db.commit()
        err(msg)

    def read_upload(files):
        mb = app.config["MAX_UPLOAD_MB"] * 1024 * 1024
        try:
            # Zips are read one file at a time; cap what they may expand to on a small host.
            track, imported = parse_files(((f.filename, f.read()) for f in files),
                                        Limits(max_entry_bytes=mb, max_total_bytes=8 * mb))
        except ImportFailed as ex:
            unusable(f"{ex.name} is too big for this server (limit {app.config['MAX_UPLOAD_MB']} MB)." if ex.reason == "too_big" else
                     "This file looks incomplete. Export or download it again, then upload the new copy." if ex.reason == "incomplete" else
                     "We couldn't find places with times in this file. Use a Google Maps Timeline export, or a GPX, TCX, FIT, KML, "
                     "GeoJSON or CSV file. Planned routes without times won't work.")
        if len(track) < 20:
            unusable(f"We found only {len(track)} location{'' if len(track) == 1 else 's'}; at least 20 are needed. "
                     "Choose a longer period or add more files.")
        pts = track.points
        report = assess(pts)
        score, level, reasons = report.score, report.level, list(report.reasons)

        sha = hashlib.sha256(json.dumps([[round(p.t), round(p.lat, 5), round(p.lon, 5)] for p in pts[:2000]]).encode()).hexdigest()
        db = get_db()
        if db.execute("SELECT 1 FROM uploads WHERE sha256=? AND user_id<>?", (sha, g.user["id"])).fetchone():
            score, level = min(score, 20), "low"
            reasons.append("This same timeline was also uploaded from a different account")

        zones = [{"lat": z.lat, "lon": z.lon, "radius_m": z.radius_m, "label": "auto"} for z in detect_anchor_zones(pts)]
        uid = new_id()
        save_points(app.config, uid, pts)
        now = time.time()
        db.execute("INSERT INTO uploads (id, user_id, fmt, points_count, ts_min, ts_max, trust_score, trust_level, trust_reasons, sha256, zones, created_at, purge_after) "
                   "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (uid, g.user["id"], track.fmt, len(pts), pts[0].t, pts[-1].t, score, level, json.dumps(reasons), sha,
                    json.dumps(zones), now, retention.purge_time(now, retention.keep_hours(app.config, g.user))))
        audit(db, g.user["id"], "upload", uid, {"points": len(pts), "trust": level})
        db.commit()
        return uid, imported

    def my_uploads():
        rows = get_db().execute("SELECT * FROM uploads WHERE user_id=? AND purged_at IS NULL ORDER BY created_at DESC", (g.user["id"],)).fetchall()
        return [upload_dict(r) for r in rows]

    @app.get("/api/uploads")
    @auth
    def list_uploads():
        return jsonify(my_uploads())

    def own_upload(upload_id):
        r = get_db().execute("SELECT * FROM uploads WHERE id=? AND user_id=?", (upload_id, g.user["id"])).fetchone()
        if not r:
            err("That timeline has been deleted. Choose another or upload it again.", 404)
        return r

    def stored_upload(upload_id):
        u = own_upload(upload_id)
        if u["purged_at"] is not None:
            err(UPLOAD_GONE, 410)
        return u

    @app.delete("/api/uploads/<upload_id>")
    @auth
    def delete_upload(upload_id):
        own_upload(upload_id)
        delete_points(app.config, upload_id)
        db = get_db()
        db.execute("UPDATE uploads SET purged_at=COALESCE(purged_at,?), zones='[]' WHERE id=?", (time.time(), upload_id))
        db.commit()
        return jsonify({"ok": True})

    @app.put("/api/uploads/<upload_id>/zones")
    @auth
    def put_zones(upload_id):
        stored_upload(upload_id)
        bad, zones = "That area couldn't be saved. Refresh and try again.", []
        sent = body().get("zones")
        if not isinstance(sent, list) or not all(isinstance(z, dict) for z in sent):
            err(bad)
        for z in sent[:20]:
            lat, lon = coords(z.get("lat"), z.get("lon"), bad)
            zones.append({"lat": lat, "lon": lon, "radius_m": num(z.get("radius_m", 400), 50, 5000, 400), "label": str(z.get("label", ""))[:30]})
        db = get_db()
        db.execute("BEGIN IMMEDIATE")   # the background naming may be writing to the same areas
        row = db.execute("SELECT zones FROM uploads WHERE id=?", (upload_id,)).fetchone()
        places = {(round(z["lat"], 5), round(z["lon"], 5)): z.get("place", "") for z in json.loads(row["zones"] or "[]")}
        for z in zones:   # clients don't send the name back; an area that moved gets a new one
            z["place"] = places.get((round(z["lat"], 5), round(z["lon"], 5)), "")
        db.execute("UPDATE uploads SET zones=? WHERE id=? AND purged_at IS NULL", (json.dumps(zones), upload_id))
        db.commit()
        if not all(z["place"] for z in zones):
            name_zones(upload_id)
        return jsonify({"zones": zones})

    @app.get("/api/uploads/<upload_id>/summary")
    @auth
    def upload_summary(upload_id):
        stored_upload(upload_id)
        return jsonify(analysis.summarize_track(load_times(app.config, upload_id), analysis.tz_param(request.args.get("tz"))))

    @app.get("/api/uploads/<upload_id>/day")
    @auth
    def upload_day(upload_id):
        stored_upload(upload_id)
        try:
            t0, t1 = analysis.day_range(request.args.get("date", ""), analysis.tz_param(request.args.get("tz")))
        except ValueError:
            err("Choose a valid date.")
        day_pts = analysis.points_in_range(load_points(app.config, upload_id, t0, t1), t0, t1)
        return jsonify({"segments": runner.thin_track(day_pts, max_points=2000, min_move_m=15), "date": request.args.get("date")})

    @app.get("/api/uploads/<upload_id>/visits")
    @auth
    def upload_visits(upload_id):
        stored_upload(upload_id)
        lat, lon = coords(request.args.get("lat"), request.args.get("lon"), BAD_PLACE)
        radius = num(request.args.get("radius_m", 150), 25, 2000, 150)
        visits = analysis.find_visits(load_points(app.config, upload_id), lat, lon, radius_m=radius)
        return jsonify({"visits": visits, "radius_m": radius, "lat": lat, "lon": lon})

    # ---------------- connections ----------------
    # A request can carry the requester's half of a check: their timeline, dates and settings.
    # That is their consent to the check; nothing runs until the other person accepts and picks
    # a timeline too.
    NO_ASK = "ask_upload_id=NULL, ask_radius_m=NULL, ask_window_s=NULL, ask_from=NULL, ask_to=NULL"

    def usable_upload(user_id, upload_id):
        if not upload_id:
            return None
        return get_db().execute("SELECT * FROM uploads WHERE id=? AND user_id=? AND purged_at IS NULL",
                                (upload_id, user_id)).fetchone()

    def upload_or_410(d):
        """The upload a request names (None if it names none). It must still exist."""
        upload_id = ident(d.get("upload_id"))
        up = usable_upload(g.user["id"], upload_id)
        if upload_id and not up:
            err(UPLOAD_GONE, 410)
        return up

    def handle_of(user_id):
        r = get_db().execute("SELECT handle FROM users WHERE id=?", (user_id,)).fetchone()
        return r["handle"] if r else "?"

    def conn_dict(r):
        mine = g.user["id"]
        other = r["addressee_handle"] if r["requester_id"] == mine else r["requester_handle"]
        asks = r["status"] == "pending" and bool(r["ask_live"])
        return {"id": r["id"], "status": r["status"], "other": other,
                "direction": "outgoing" if r["requester_id"] == mine else "incoming", "created_at": r["created_at"],
                "wants_check": asks, "radius_m": r["ask_radius_m"] if asks else None,
                "window_min": r["ask_window_s"] // 60 if asks else None}

    CONN_SQL = ("SELECT c.*, ur.handle AS requester_handle, ua.handle AS addressee_handle, "
                "EXISTS (SELECT 1 FROM uploads x WHERE x.id=c.ask_upload_id AND x.purged_at IS NULL) AS ask_live FROM connections c "
                "JOIN users ur ON ur.id=c.requester_id JOIN users ua ON ua.id=c.addressee_id ")

    def my_connections():
        rows = get_db().execute(CONN_SQL + "WHERE (c.requester_id=? OR c.addressee_id=?) AND c.status IN ('pending','accepted') ORDER BY c.created_at DESC",
                                (g.user["id"], g.user["id"])).fetchall()
        return [conn_dict(r) for r in rows]

    @app.get("/api/connections")
    @auth
    def list_connections():
        return jsonify(my_connections())

    def accept_connection(c, up, dates, settings=None):
        """Accept a pending request sent to the signed-in person, and turn whatever timelines came
        with it into a check. `up`/`dates` are theirs; `settings` is set when they had asked for a
        check themselves. Returns (check_id or None, note)."""
        db, me_id = get_db(), g.user["id"]
        if db.execute("UPDATE connections SET status='accepted', responded_at=?, " + NO_ASK + " WHERE id=? AND status='pending'",
                      (time.time(), c["id"])).rowcount != 1:
            err("This request was already answered or withdrawn.", 404)
        audit(db, me_id, "connection_accepted", c["id"])
        theirs = usable_upload(c["requester_id"], c["ask_upload_id"])
        check_id, note, start = None, "", False
        if theirs or (up and settings):
            first, other = (c["requester_id"], me_id) if theirs else (me_id, c["requester_id"])
            if over_limit(first, *check_limits(other)):   # a request can't be a way around the daily limits
                note = "You're connected. Today's limit for checks is used up; start this one tomorrow."
            else:
                radius, window = (c["ask_radius_m"], c["ask_window_s"]) if theirs else settings
                check_id = new_check(c["id"], first, other, radius, window)
                if theirs:
                    give_consent(check_id, c["requester_id"], theirs, (c["ask_from"], c["ask_to"]))
                if up:
                    give_consent(check_id, me_id, up, dates)
                start = start_if_ready(check_id)
        if up and not check_id and not note and c["ask_upload_id"]:
            note = f"You're connected, but @{handle_of(c['requester_id'])}'s timeline has been deleted since they asked. They need to add one first."
        db.commit()
        if start:
            run_check_in_background(check_id)
        notify(c["requester_id"], "Request accepted", f"@{g.user['handle']} accepted your request" + (" - checking your paths now" if start else ""))
        return check_id, note

    @app.post("/api/connections")
    @auth
    def request_connection():
        d, db, me_id = body(), get_db(), g.user["id"]
        handle = str(d.get("handle", "")).strip().lower().lstrip("@")
        up, dates, settings = upload_or_410(d), date_range(d), check_settings(d)
        limit(("connection_request", app.config["LIMIT_REQUESTS_PER_DAY"]))
        db.commit()   # wrong guesses count too, or this would be a free way to list usernames
        other = db.execute("SELECT * FROM users WHERE handle=?", (handle,)).fetchone()
        if not other:
            err("No one here uses that username. Check the spelling, or invite them with a QR code or link.", 404)
        if other["id"] == me_id:
            err("That's your own username. Enter the other person's.")
        db.execute("BEGIN IMMEDIATE")   # two people asking each other at once must end up as one connection
        ex = db.execute("SELECT * FROM connections WHERE (requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?)",
                        (me_id, other["id"], other["id"], me_id)).fetchone()
        now = time.time()
        ask = (up["id"], *settings, *dates) if up else (None,) * 5
        if ex:
            if ex["status"] == "blocked" and ex["addressee_id"] != me_id:   # they blocked me: look like success, do nothing
                return jsonify({"ok": True, "status": "pending", "check": None}), 202
            if ex["status"] == "accepted":
                err(f"You're already connected with @{handle}.", 409)
            if ex["status"] == "pending" and ex["requester_id"] == me_id:
                err(f"You've already asked @{handle}; they haven't answered yet.", 409)
            if ex["status"] == "pending":                # they asked me first: both of us want this
                check_id, note = accept_connection(ex, up, dates, settings)
                return jsonify({"ok": True, "status": "accepted", "note": note,
                                "check": check_summary(my_check(check_id)) if check_id else None}), 201
            again = (ex["responded_at"] or 0) + 7 * 86400
            if ex["status"] == "declined" and now < again:
                day = time.gmtime(again)
                err(f"You can ask @{handle} again on {day.tm_mday} {time.strftime('%B', day)}.", 429, again - now)
            # Declined a while ago, or I had blocked them: asking lifts my own block.
            db.execute("UPDATE connections SET requester_id=?, addressee_id=?, status='pending', created_at=?, responded_at=NULL, "
                       "ask_upload_id=?, ask_radius_m=?, ask_window_s=?, ask_from=?, ask_to=? WHERE id=?",
                       (me_id, other["id"], now, *ask, ex["id"]))
        else:
            db.execute("INSERT INTO connections (id, requester_id, addressee_id, status, created_at, ask_upload_id, ask_radius_m, ask_window_s, ask_from, ask_to) "
                       "VALUES (?,?,?,'pending',?,?,?,?,?,?)", (new_id(), me_id, other["id"], now, *ask))
        audit(db, me_id, "connection_request", other["id"], {"check": up is not None})
        db.commit()
        notify(other["id"], "New request", f"@{g.user['handle']} wants to check paths with you")
        return jsonify({"ok": True, "status": "pending", "check": None}), 201

    @app.post("/api/connections/<cid>/respond")
    @auth
    def respond_connection(cid):
        d, db = body(), get_db()
        c = db.execute("SELECT * FROM connections WHERE id=? AND addressee_id=? AND status='pending'", (cid, g.user["id"])).fetchone()
        if not c:
            err("This request was already answered or withdrawn.", 404)
        status = {"accept": "accepted", "decline": "declined", "block": "blocked"}.get(str(d.get("action")))
        if not status:
            err("Choose Accept, Decline or Block.")
        if status == "accepted":
            check_id, note = accept_connection(c, upload_or_410(d), date_range(d))
            return jsonify({"ok": True, "status": status, "note": note, "check": check_summary(my_check(check_id)) if check_id else None})
        db.execute("UPDATE connections SET status=?, responded_at=?, " + NO_ASK + " WHERE id=?", (status, time.time(), cid))
        audit(db, g.user["id"], f"connection_{status}", cid)
        db.commit()
        return jsonify({"ok": True, "status": status, "check": None})

    @app.delete("/api/connections/<cid>")
    @auth
    def remove_connection(cid):
        db = get_db()
        c = db.execute("SELECT * FROM connections WHERE id=? AND (requester_id=? OR addressee_id=?)", (cid, g.user["id"], g.user["id"])).fetchone()
        if not c:
            err(NO_CONNECTION, 404)
        if c["status"] in ("blocked", "declined") and c["addressee_id"] != g.user["id"]:
            return jsonify({"ok": True})   # deleting it would undo the other person's "no" - and must not reveal it
        db.execute("DELETE FROM connections WHERE id=?", (cid,))   # cascades to their checks and results
        db.commit()
        return jsonify({"ok": True})

    # ---------------- checks ----------------
    # One row per check as the signed-in person sees it: `mine_at`/`theirs_at` are when each side agreed.
    CHECK_SQL = ("SELECT c.*, u.handle AS other, me.consented_at AS mine_at, o.consented_at AS theirs_at, o.trust_level AS their_trust, "
                 "(SELECT COUNT(*) FROM crossing_events e WHERE e.check_id=c.id) AS events "
                 "FROM check_participants me JOIN checks c ON c.id=me.check_id "
                 "JOIN check_participants o ON o.check_id=c.id AND o.user_id<>me.user_id JOIN users u ON u.id=o.user_id "
                 "WHERE me.user_id=? AND (c.results_expire IS NULL OR c.results_expire>?) ")

    def lapse(row):
        """An unanswered check past its time reads as expired, even before the hourly clean-up says so."""
        c = dict(row)
        if c["status"] == "awaiting_consent" and c["expires_at"] < time.time():
            c["status"] = "expired"
        return c

    def my_check(check_id):
        r = get_db().execute(CHECK_SQL + "AND c.id=?", (g.user["id"], time.time(), check_id)).fetchone()
        if not r:
            err(CHECK_GONE, 404)
        return lapse(r)

    def check_summary(c):
        done = c["status"] == "done"
        return {"id": c["id"], "connection_id": c["connection_id"], "status": c["status"], "other": c["other"],
                "initiated_by_me": c["initiated_by"] == g.user["id"],
                "radius_m": c["radius_m"], "window_min": c["window_s"] // 60,
                "my_consent": c["mine_at"] is not None, "their_consent": c["theirs_at"] is not None,
                "created_at": c["created_at"], "expires_at": c["expires_at"], "results_expire": c["results_expire"],
                "events_count": c["events"] if done else None, "no_overlap": done and bool(c["no_overlap"]),
                "error": c["error"] if c["status"] == "failed" else None,
                # Counterpart trust is only revealed once the check is done, and only as a coarse level.
                "their_trust": c["their_trust"] if done else None}

    def new_check(conn_id, first_id, other_id, radius_m, window_s):
        db, check_id, now = get_db(), new_id(), time.time()
        db.execute("INSERT INTO checks (id, connection_id, initiated_by, radius_m, window_s, status, created_at, expires_at) VALUES (?,?,?,?,?,'awaiting_consent',?,?)",
                   (check_id, conn_id, first_id, radius_m, window_s, now, now + app.config["CHECK_INVITE_DAYS"] * 86400))
        db.execute("INSERT INTO check_participants (check_id, user_id) VALUES (?,?), (?,?)", (check_id, first_id, check_id, other_id))
        audit(db, first_id, "check_created", check_id)
        return check_id

    def give_consent(check_id, user_id, upload, dates):
        db = get_db()
        db.execute("UPDATE check_participants SET upload_id=?, date_from=?, date_to=?, consented_at=?, trust_level=? WHERE check_id=? AND user_id=?",
                   (upload["id"], *dates, time.time(), upload["trust_level"], check_id, user_id))
        # It can't be answered any more once this timeline is gone.
        db.execute("UPDATE checks SET expires_at=MIN(expires_at, ?) WHERE id=?", (upload["purge_after"], check_id))
        audit(db, user_id, "consent_given", check_id, {"upload": upload["id"]})

    def start_if_ready(check_id):
        """Mark a check as running once both agreed. True for exactly one caller, who then runs it."""
        return get_db().execute(
            "UPDATE checks SET status='running' WHERE id=? AND status='awaiting_consent' AND "
            "(SELECT COUNT(*) FROM check_participants WHERE check_id=checks.id AND consented_at IS NOT NULL)=2", (check_id,)).rowcount == 1

    def run_check_in_background(check_id):
        threading.Thread(target=runner.run_check_job, args=(app, check_id), daemon=True).start()

    def open_check(conn_id):
        """The check still in progress on a connection. One whose timeline is already gone can never run, so it's closed."""
        db = get_db()
        db.execute("UPDATE checks SET status='expired' WHERE connection_id=? AND status='awaiting_consent' AND (expires_at<? OR EXISTS "
                   "(SELECT 1 FROM check_participants p JOIN uploads u ON u.id=p.upload_id WHERE p.check_id=checks.id AND u.purged_at IS NOT NULL))",
                   (conn_id, time.time()))
        return db.execute("SELECT * FROM checks WHERE connection_id=? AND status IN ('awaiting_consent','running')", (conn_id,)).fetchone()

    @app.post("/api/checks")
    @auth
    def create_check():
        d, db, me_id = body(), get_db(), g.user["id"]
        c = db.execute("SELECT * FROM connections WHERE id=? AND status='accepted' AND (requester_id=? OR addressee_id=?)",
                       (ident(d.get("connection_id")), me_id, me_id)).fetchone()
        if not c:
            err("You need to be connected first. Wait for them to accept your request.", 404)
        if ident(d.get("upload_id")):
            upload = stored_upload(ident(d["upload_id"]))
        else:
            upload = db.execute("SELECT * FROM uploads WHERE user_id=? AND purged_at IS NULL ORDER BY created_at DESC LIMIT 1", (me_id,)).fetchone()
            if not upload:
                err("Add your timeline first, then start the check.")
        dates, settings = date_range(d), check_settings(d)
        other_id = c["addressee_id"] if c["requester_id"] == me_id else c["requester_id"]
        if open_check(c["id"]):
            err("You already have a check in progress with this person. Open it, or delete it to start a new one.", 409)
        limit(*check_limits(other_id))
        cid = new_check(c["id"], me_id, other_id, *settings)
        give_consent(cid, me_id, upload, dates)
        db.commit()
        notify(other_id, "Check paths?", f"@{g.user['handle']} wants to check if your paths crossed")
        return jsonify(check_summary(my_check(cid))), 201

    def my_checks():
        rows = get_db().execute(CHECK_SQL + "ORDER BY c.created_at DESC LIMIT 50", (g.user["id"], time.time())).fetchall()
        return [check_summary(lapse(r)) for r in rows]

    @app.get("/api/checks")
    @auth
    def list_checks():
        return jsonify(my_checks())

    @app.get("/api/sync")
    @auth
    def sync():
        """Everything the home screen shows, in one request. Send back the `rev` you have and an
        unchanged state answers with just that."""
        out = {"uploads": my_uploads(), "connections": my_connections(), "checks": my_checks(), "user": user_dict(g.user)}
        rev = hashlib.sha256(json.dumps(out, sort_keys=True).encode()).hexdigest()[:16]
        return jsonify({"unchanged": True, "rev": rev} if request.args.get("rev") == rev else {**out, "rev": rev})

    @app.post("/api/checks/<check_id>/consent")
    @auth
    def consent(check_id):
        d, db, me_id = body(), get_db(), g.user["id"]
        c = my_check(check_id)
        if c["status"] != "awaiting_consent":
            err(CHECK_ANSWERED, 409)
        if c["mine_at"] is not None:
            err("You've already agreed to this check.", 409)
        upload, dates = stored_upload(ident(d.get("upload_id"))), date_range(d)
        if c["theirs_at"] is not None and not db.execute(
                "SELECT 1 FROM check_participants p JOIN uploads u ON u.id=p.upload_id "
                "WHERE p.check_id=? AND p.user_id<>? AND u.purged_at IS NULL", (check_id, me_id)).fetchone():
            db.execute("UPDATE checks SET status='expired' WHERE id=? AND status='awaiting_consent'", (check_id,))
            db.commit()
            err(f"@{c['other']}'s timeline was deleted before the check could run. Ask them to upload it again, then start a new check.", 410)
        give_consent(check_id, me_id, upload, dates)
        start = start_if_ready(check_id)
        db.commit()
        if start:   # false for the second of two quick taps
            run_check_in_background(check_id)
        return jsonify(check_summary(my_check(check_id)))

    @app.post("/api/checks/<check_id>/decline")
    @auth
    def decline(check_id):
        db = get_db()
        if my_check(check_id)["status"] != "awaiting_consent" or db.execute(
                "UPDATE checks SET status='declined' WHERE id=? AND status='awaiting_consent'", (check_id,)).rowcount != 1:
            err(CHECK_ANSWERED, 409)
        audit(db, g.user["id"], "check_declined", check_id)
        db.commit()
        return jsonify({"ok": True})

    @app.get("/api/checks/<check_id>")
    @auth
    def get_check(check_id):
        c = my_check(check_id)
        out = check_summary(c)
        if c["status"] == "done":
            db = get_db()
            ev = db.execute("SELECT * FROM crossing_events WHERE check_id=? ORDER BY starts_at", (check_id,)).fetchall()
            unnamed = [e for e in ev if e["place"] is None]
            if unnamed and app.config["PLACE_NAMES"]:   # results from before names existed, or the first download failed
                names = runner.name_events(app.config, [{"lat": e["lat"], "lon": e["lon"]} for e in unnamed])
                if any(n is not None for n in names):
                    runner.store_names(db, [(e["id"], n) for e, n in zip(unnamed, names)])
                    db.commit()
                    ev = db.execute("SELECT * FROM crossing_events WHERE check_id=? ORDER BY starts_at", (check_id,)).fetchall()
            out["events"] = [{"id": i + 1, "start": e["starts_at"], "end": e["ends_at"], "lat": e["lat"], "lon": e["lon"],
                              "blur_m": e["blur_m"], "kind": e["kind"], "duration_min": e["duration_min"], "offset_min": e["offset_min"],
                              "place": e["place"] or "", "place_ar": e["place_ar"] or "",
                              "landmark": e["landmark"] or "", "landmark_ar": e["landmark_ar"] or ""}
                             for i, e in enumerate(ev)]
        return jsonify(out)

    @app.get("/api/checks/<check_id>/my-track")
    @auth
    def my_track(check_id):
        """Your own path, cut into windows of a few hours around each crossing."""
        my_check(check_id)
        db = get_db()
        r = db.execute("SELECT track_json FROM check_participants WHERE check_id=? AND user_id=?", (check_id, g.user["id"])).fetchone()
        stored = json.loads(r["track_json"]) if r and r["track_json"] else None
        if isinstance(stored, dict):
            windows = stored.get("windows", [])
        elif isinstance(stored, list):   # computed before windows existed
            ev = db.execute("SELECT starts_at AS start, ends_at AS end FROM crossing_events WHERE check_id=?", (check_id,)).fetchall()
            windows = runner.windows_from_legacy(stored, [dict(e) for e in ev])
        else:
            windows = []
        # legacy: computed before 0.7.0, when only a thinned whole-history track was stored -
        # the app suggests running the check again to see your path around each crossing.
        return jsonify({"windows": windows, "legacy": isinstance(stored, list)})

    @app.delete("/api/checks/<check_id>")
    @auth
    def delete_check(check_id):
        my_check(check_id)
        db = get_db()
        db.execute("DELETE FROM checks WHERE id=?", (check_id,))
        audit(db, g.user["id"], "check_deleted", check_id)
        db.commit()
        return jsonify({"ok": True})

    # ---------------- in-person pairing: QR code / invite link / shake ----------------
    # Meeting in person replaces the request -> accept -> request a check -> consent dance:
    # each person does one explicit thing on a screen that says "connect and check our paths
    # now", which is both people agreeing to both. If both have a timeline uploaded the check
    # starts immediately; otherwise they're just connected.
    PAIR_TTL_S = 600
    SHAKE_WINDOW_S = 4.0        # shakes this close in time can pair...
    SHAKE_WAIT_S = 10.0         # ...and a lone shake gives up after this long
    CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"   # no 0/O, 1/I/L mix-ups when typed
    shake_lock = threading.Lock()   # one gunicorn worker (see Dockerfile), so this serialises matching

    def pair_users(a_id, a_up, b_id, b_up, radius_m, window_s, how):
        """Connect a and b (b is the one making this request) and, if both have a usable
        upload, start a check right away. Returns (connection_id, check_id or None, note)."""
        db, now = get_db(), time.time()
        if a_id == b_id:
            err(OWN_CODE)
        ex = db.execute("SELECT * FROM connections WHERE (requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?)",
                        (a_id, b_id, b_id, a_id)).fetchone()
        if ex and ex["status"] == "blocked":
            err("You can't connect with this person.", 403)
        if ex:
            conn_id = ex["id"]
            if ex["status"] != "accepted":
                db.execute("UPDATE connections SET status='accepted', responded_at=?, " + NO_ASK + " WHERE id=?", (now, conn_id))
        else:
            conn_id = new_id()
            db.execute("INSERT INTO connections (id, requester_id, addressee_id, status, created_at, responded_at) VALUES (?,?,?,'accepted',?,?)",
                       (conn_id, a_id, b_id, now, now))
        audit(db, b_id, "paired_" + how, a_id)
        ua, ub = usable_upload(a_id, a_up), usable_upload(b_id, b_up)
        check_id, note, start = None, "", False
        if not (ua and ub):
            who = [h for h, u in ((handle_of(a_id), ua), (handle_of(b_id), ub)) if not u]
            note = ("You're connected. To check your paths, " + " and ".join("@" + w for w in who) +
                    (" needs" if len(who) == 1 else " need") + " to add a timeline first.")
        else:
            open_chk = open_check(conn_id)
            if open_chk and open_chk["status"] == "running":
                check_id, note = open_chk["id"], "A check with them is already running."
            elif over_limit(b_id, ("check", app.config["LIMIT_CHECKS_PER_DAY"])):
                note = "Connected. You've used today's checks; run this one tomorrow."
            else:
                if open_chk:   # an earlier request was waiting for consent: both just agreed in person
                    check_id = open_chk["id"]
                    db.execute("UPDATE checks SET status='running' WHERE id=?", (check_id,))
                else:
                    check_id = new_id()
                    db.execute("INSERT INTO checks (id, connection_id, initiated_by, radius_m, window_s, status, created_at, expires_at) "
                               "VALUES (?,?,?,?,?,'running',?,?)", (check_id, conn_id, a_id, radius_m, window_s, now, now + 86400))
                    db.execute("INSERT INTO check_participants (check_id, user_id) VALUES (?,?), (?,?)", (check_id, a_id, check_id, b_id))
                for uid, up in ((a_id, ua), (b_id, ub)):
                    db.execute("UPDATE check_participants SET upload_id=?, date_from=NULL, date_to=NULL, consented_at=?, trust_level=? "
                               "WHERE check_id=? AND user_id=?", (up["id"], now, up["trust_level"], check_id, uid))
                audit(db, b_id, "check_created_in_person", check_id)
                start = True
        db.commit()
        if start:
            run_check_in_background(check_id)
        notify(a_id, "Connected", f"You're connected with @{handle_of(b_id)}" + (" - checking your paths now" if start else ""))
        return conn_id, check_id, note

    def pair_result(conn_id, check_id, note, other_id):
        return {"other": handle_of(other_id), "connection_id": conn_id, "note": note,
                "check": check_summary(my_check(check_id)) if check_id else None}

    def web_address():
        """Where an invite link should point. Behind an HTTPS proxy the request itself arrives as http."""
        if app.config["PUBLIC_URL"]:
            return app.config["PUBLIC_URL"].rstrip("/")
        url = request.host_url.rstrip("/")
        if request.headers.get("X-Forwarded-Proto") == "https" and url.startswith("http://"):
            url = "https://" + url[7:]
        return url

    @app.post("/api/pair/code")
    @auth
    def pair_code_create():
        d, db = body(), get_db()
        up = upload_or_410(d)
        limit(("pair_code", 50))
        code, now = "".join(secrets.choice(CODE_ALPHABET) for _ in range(10)), time.time()
        radius, window = check_settings(d)
        db.execute("INSERT INTO pair_codes (code, user_id, upload_id, radius_m, window_s, created_at, expires_at) VALUES (?,?,?,?,?,?,?)",
                   (code, g.user["id"], up["id"] if up else None, radius, window, now, now + PAIR_TTL_S))
        db.commit()
        return jsonify({"code": code, "expires_at": now + PAIR_TTL_S, "url": web_address() + "/pair/" + code}), 201

    def live_code(code):
        r = get_db().execute("SELECT * FROM pair_codes WHERE code=?", (str(code).strip().upper(),)).fetchone()
        if not r or r["used_at"] is not None or r["expires_at"] < time.time():
            err(CODE_GONE, 404)
        return r

    @app.get("/api/pair/code/<code>")
    @auth
    def pair_code_preview(code):
        r = get_db().execute("SELECT * FROM pair_codes WHERE code=?", (str(code).strip().upper(),)).fetchone()
        if r and r["user_id"] == g.user["id"]:   # the person showing the QR polls this to see who scanned it
            out = {"mine": True, "used": r["used_at"] is not None, "expired": r["expires_at"] < time.time() and r["used_at"] is None}
            if r["redeemed_by"]:
                out.update(pair_result(None, r["check_id"], r["note"] or "", r["redeemed_by"]))
            return jsonify(out)
        r = live_code(code)
        return jsonify({"mine": False, "from": handle_of(r["user_id"]), "expires_at": r["expires_at"],
                        "they_have_timeline": usable_upload(r["user_id"], r["upload_id"]) is not None,
                        "radius_m": r["radius_m"], "window_min": r["window_s"] // 60})

    @app.post("/api/pair/redeem")
    @auth
    def pair_redeem():
        d, db = body(), get_db()
        r = live_code(d.get("code", ""))
        if r["user_id"] == g.user["id"]:
            err(OWN_CODE)
        upload_or_410(d)   # before the code is used up, so it still works after adding a new timeline
        if db.execute("UPDATE pair_codes SET used_at=? WHERE code=? AND used_at IS NULL", (time.time(), r["code"])).rowcount != 1:
            err(CODE_GONE, 404)   # someone else redeemed it in the same instant
        conn_id, check_id, note = pair_users(r["user_id"], r["upload_id"], g.user["id"], ident(d.get("upload_id")), r["radius_m"], r["window_s"], "code")
        db.execute("UPDATE pair_codes SET redeemed_by=?, check_id=?, note=? WHERE code=?", (g.user["id"], check_id, note, r["code"]))
        db.commit()
        return jsonify(pair_result(conn_id, check_id, note, r["user_id"]))

    def match_shake(me):
        """Pair `me` with the one other recent, nearby, waiting shake. Called under shake_lock."""
        db = get_db()
        me = db.execute("SELECT * FROM shakes WHERE id=?", (me["id"],)).fetchone()
        if me["status"] != "waiting":   # paired from the other side while this waited for the lock
            return
        near = []
        for s in db.execute("SELECT * FROM shakes WHERE id<>? AND user_id<>? AND at BETWEEN ? AND ?",
                            (me["id"], me["user_id"], me["at"] - SHAKE_WINDOW_S, me["at"] + SHAKE_WINDOW_S)).fetchall():
            reach = min(1500.0, max(150.0, s["acc"] + me["acc"] + 50.0))
            if float(haversine_m(me["lat"], me["lon"], s["lat"], s["lon"])) <= reach:
                near.append(s)
        cands = [s for s in near if s["status"] == "waiting"]
        # More than one other person shaking here and now (waiting, or already paired between
        # themselves) means a crowd: refuse rather than risk connecting the wrong two people.
        if len({s["user_id"] for s in near}) > 1:
            db.execute("UPDATE shakes SET status='ambiguous' WHERE id=?", (me["id"],))
            db.commit()
            return
        if not cands:
            return
        other = cands[0]
        conn_id, check_id, note = pair_users(other["user_id"], other["upload_id"], me["user_id"], me["upload_id"], 100, 900, "shake")
        res = json.dumps({"connection_id": conn_id, "check_id": check_id, "note": note,
                          "users": [other["user_id"], me["user_id"]]})
        db.execute("UPDATE shakes SET status='paired', result=? WHERE id IN (?,?)", (res, other["id"], me["id"]))
        db.commit()

    def shake_dict(s):
        if s["status"] == "paired":
            r = json.loads(s["result"])
            other = next(u for u in r["users"] if u != g.user["id"])
            return {"status": "paired", **pair_result(r["connection_id"], r["check_id"], r["note"], other)}
        if s["status"] == "waiting" and time.time() - s["at"] > SHAKE_WAIT_S:
            return {"status": "timeout"}
        return {"status": s["status"]}

    @app.post("/api/pair/shake")
    @auth
    def shake_create():
        d, db = body(), get_db()
        lat, lon = coords(d.get("lat"), d.get("lon"), "We couldn't read your location. Turn it on, or use the QR code.")
        acc = num(d.get("acc", 50), 1, 5000, 50)
        up = upload_or_410(d)
        limit(("shake", 100))
        sid, now = new_id(), time.time()
        with shake_lock:
            db.execute("DELETE FROM shakes WHERE at < ?", (now - 600,))
            db.execute("INSERT INTO shakes (id, user_id, upload_id, lat, lon, acc, at) VALUES (?,?,?,?,?,?,?)",
                       (sid, g.user["id"], up["id"] if up else None, lat, lon, acc, now))
            db.commit()
            match_shake(db.execute("SELECT * FROM shakes WHERE id=?", (sid,)).fetchone())
        return jsonify({"id": sid, **shake_dict(db.execute("SELECT * FROM shakes WHERE id=?", (sid,)).fetchone())}), 201

    @app.get("/api/pair/shake/<sid>")
    @auth
    def shake_status(sid):
        db = get_db()
        s = db.execute("SELECT * FROM shakes WHERE id=? AND user_id=?", (sid, g.user["id"])).fetchone()
        if not s:
            err("That shake has expired. Try again.", 404)
        if s["status"] == "waiting" and time.time() - s["at"] <= SHAKE_WAIT_S:
            with shake_lock:   # also try from this side, in case both shakes arrived at the same instant
                match_shake(s)
            s = db.execute("SELECT * FROM shakes WHERE id=?", (sid,)).fetchone()
        return jsonify({"id": sid, **shake_dict(s)})

    @app.get("/pair/<code>")
    def pair_page(code):   # invite links open the web app, which shows the "connect & check" screen
        return web_app()

    return app
