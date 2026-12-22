"""Background work: running checks and purging expired data."""
import json
import logging
import threading
import time

from crosspaths.matcher import Params
from crosspaths.parser import Track
from crosspaths.pipeline import run_check
from crosspaths.privacy import Zone

from .db import audit, connect
from .places import places_for
from .notifications import send_expo_push
from .store import delete_points, load_points

log = logging.getLogger("crosspaths")
# Reading an upload and comparing two timelines are what fills the RAM of a small server, so
# only one of either happens at a time.
one_at_a_time = threading.Semaphore(1)

FAILED = "Something went wrong while comparing. Please run the check again."
INTERRUPTED = "The server restarted during this check. Please run it again."


class TimelineGone(Exception):
    """One side's timeline was deleted before the check got to run."""


def thin_track(points, max_points=3000, min_move_m=40.0, gap_s=1800):
    """Own-track for the map: drop near-duplicates, split on long gaps, cap the size.
    A one-point segment is kept: it's a stay (e.g. a whole day at home is often just one or
    two points far apart in a semantic export) and clients draw it as a dot."""
    from crosspaths.geo import haversine_m
    segs, cur, last = [], [], None
    for p in points:
        if last is not None and p.t - last.t > gap_s:
            if cur:
                segs.append(cur)
            cur, last = [], None
        if last is None or float(haversine_m(p.lat, p.lon, last.lat, last.lon)) >= min_move_m or p.t - last.t > 600:
            cur.append([round(p.t), round(p.lat, 5), round(p.lon, 5)])
            last = p
    if cur:
        segs.append(cur)
    total = sum(len(s) for s in segs)
    if total > max_points:
        k = -(-total // max_points)
        segs = [s[::k] + ([s[-1]] if (len(s) - 1) % k else []) for s in segs]
    return segs


WINDOW_PAD_S = 3 * 3600      # own path shown this long before/after each crossing
MAX_TRACK_POINTS = 60000     # across all windows of one check (keeps the response a few MB at most)


def _iso_ts(s):
    from datetime import datetime, timezone
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()


def event_windows(events, pad_s=WINDOW_PAD_S):
    """[start-pad, end+pad] around every (sanitized) event, overlapping windows merged."""
    spans = sorted((_iso_ts(e["start"]) - pad_s, _iso_ts(e["end"]) + pad_s) for e in events)
    out = []
    for a, b in spans:
        if out and a <= out[-1][1]:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def track_windows(points, events):
    """The person's OWN path, but only around the crossings - replaying six years of history
    on one map is unreadable, and nobody needs it to understand a crossing."""
    wins = event_windows(events)
    if not wins:
        return []
    per = max(200, min(1500, MAX_TRACK_POINTS // len(wins)))
    pts = sorted(points, key=lambda p: p.t)
    ts = [p.t for p in pts]
    import bisect
    out = []
    for a, b in wins:
        sub = pts[bisect.bisect_left(ts, a):bisect.bisect_right(ts, b)]
        out.append({"from": round(a), "to": round(b), "segments": thin_track(sub, max_points=per, min_move_m=15)})
    return out


def windows_from_legacy(segments, events):
    """Results computed before windows existed stored one thinned whole-history track."""
    flat = sorted((p for s in segments for p in s), key=lambda p: p[0])
    out = []
    for a, b in event_windows(events):
        sub = [p for p in flat if a <= p[0] <= b]
        segs, cur = [], []
        for p in sub:
            if cur and p[0] - cur[-1][0] > 1800:
                if len(cur) > 1:
                    segs.append(cur)
                cur = []
            cur.append(p)
        if len(cur) > 1:
            segs.append(cur)
        out.append({"from": round(a), "to": round(b), "segments": segs})
    return out


def name_events(cfg, events):
    """Offline place names for (sanitized, already blurred) events: a list of dicts, or of
    None where names aren't available right now (no internet yet for the first download)."""
    if not cfg.get("PLACE_NAMES") or not events:
        return [None] * len(events)
    try:
        return places_for(cfg["DATA_DIR"]).name_many([(e["lat"], e["lon"]) for e in events])
    except Exception:  # noqa: BLE001 - names are a nicety; never fail a check over them
        return [None] * len(events)


def store_names(con, rows_and_names):
    for row_id, n in rows_and_names:
        if n is not None:
            con.execute("UPDATE crossing_events SET place=?, place_ar=?, landmark=?, landmark_ar=? WHERE id=?",
                        (n["place"], n["place_ar"], n["landmark"], n["landmark_ar"], row_id))


def run_check_job(app, check_id):
    with one_at_a_time:
        con = connect(app.config["DATA_PATH"])
        try:
            _run(app, con, check_id)
        except Exception as ex:  # noqa: BLE001
            con.rollback()
            if isinstance(ex, TimelineGone):
                error = f"@{ex}'s timeline was deleted before the check could run. Upload it again, then start a new check."
            else:
                log.exception("check %s failed", check_id)
                error = FAILED
            con.execute("UPDATE checks SET status='failed', error=?, finished_at=? WHERE id=?", (error, time.time(), check_id))
            con.commit()
        finally:
            con.close()


def _run(app, con, check_id):
    cfg = app.config
    chk = con.execute("SELECT * FROM checks WHERE id=?", (check_id,)).fetchone()
    if not chk or chk["status"] != "running":   # deleted while it waited its turn
        return
    parts = con.execute("SELECT p.*, u.zones, u.purged_at, us.handle FROM check_participants p JOIN users us ON us.id=p.user_id "
                        "LEFT JOIN uploads u ON u.id=p.upload_id WHERE p.check_id=? ORDER BY p.user_id", (check_id,)).fetchall()
    tracks, zones = [], []
    for p in parts:
        if p["zones"] is None or p["purged_at"] is not None:
            raise TimelineGone(p["handle"])
        try:
            pts = load_points(cfg, p["upload_id"], p["date_from"], p["date_to"])
        except FileNotFoundError:
            raise TimelineGone(p["handle"]) from None
        tracks.append(pts)
        zones.append([Zone(z["lat"], z["lon"], z.get("radius_m", 400), z.get("label", "")) for z in json.loads(p["zones"])])

    res = run_check(Track(tracks[0], "x"), Track(tracks[1], "x"),
                    Params(radius_m=chk["radius_m"], window_s=chk["window_s"]),
                    exclude_anchors=False, zones_a=zones[0], zones_b=zones[1],
                    blur_m=cfg["BLUR_M"], with_trust=False)

    # Tells "you never met" apart from "there was nothing to compare".
    a, b = tracks
    no_overlap = not a or not b or max(a[0].t, b[0].t) > min(a[-1].t, b[-1].t)

    names = name_events(cfg, res["events"])
    con.execute("BEGIN IMMEDIATE")
    if not con.execute("SELECT 1 FROM checks WHERE id=?", (check_id,)).fetchone():   # deleted meanwhile
        con.rollback()
        return
    con.execute("DELETE FROM crossing_events WHERE check_id=?", (check_id,))
    for e, n in zip(res["events"], names):
        n = n or {}
        con.execute("INSERT INTO crossing_events (check_id, starts_at, ends_at, lat, lon, blur_m, kind, duration_min, offset_min, "
                    "place, place_ar, landmark, landmark_ar) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (check_id, e["start"], e["end"], e["lat"], e["lon"], int(e["blur_m"]), e["kind"],
                     e["duration_min"], e["offset_min"], n.get("place"), n.get("place_ar"), n.get("landmark"), n.get("landmark_ar")))
    for p, pts in zip(parts, tracks):     # each user's OWN path around the crossings, only ever returned to them
        con.execute("UPDATE check_participants SET track_json=? WHERE check_id=? AND user_id=?",
                    (json.dumps({"v": 2, "windows": track_windows(pts, res["events"])}), check_id, p["user_id"]))
    now = time.time()
    con.execute("UPDATE checks SET status='done', finished_at=?, results_expire=?, no_overlap=? WHERE id=?",
                (now, now + cfg["RESULTS_TTL_DAYS"] * 86400, int(no_overlap), check_id))
    # The count of matches inside home/work zones is NOT shown to users (it would reveal shared workplaces).
    audit(con, None, "check_done", check_id, {"events": len(res["events"]), "zone_excluded": res["stats"]["excluded_in_home_work_zones"]})
    con.commit()

    n = len(res["events"])
    msg = f"{n} crossing{'s' if n != 1 else ''} found" if n else "No crossings found"
    for p in parts:
        toks = [r["push_token"] for r in con.execute("SELECT push_token FROM devices WHERE user_id=?", (p["user_id"],)).fetchall()]
        if toks:
            threading.Thread(target=send_expo_push, args=(toks, "Check finished", msg), daemon=True).start()


def purge(app):
    """Delete expired raw uploads, expired results, lapsed invitations. Safe to call any time."""
    cfg = app.config
    con = connect(cfg["DATA_PATH"])
    try:
        now = time.time()
        for r in con.execute("SELECT id FROM uploads WHERE purged_at IS NULL AND purge_after < ?", (now,)).fetchall():
            delete_points(cfg, r["id"])
            con.execute("UPDATE uploads SET purged_at=?, zones='[]' WHERE id=?", (now, r["id"]))
        con.execute("DELETE FROM checks WHERE results_expire IS NOT NULL AND results_expire < ?", (now,))
        con.execute("UPDATE checks SET status='expired' WHERE status='awaiting_consent' AND expires_at < ?", (now,))
        con.execute("DELETE FROM checks WHERE status IN ('declined','expired','failed') AND created_at < ?", (now - 14 * 86400,))
        con.execute("DELETE FROM audit_log WHERE at < ?", (now - 90 * 86400,))
        con.execute("DELETE FROM login_failures WHERE at < ?", (now - 86400,))
        con.execute("DELETE FROM pair_codes WHERE expires_at < ?", (now - 86400,))
        con.execute("DELETE FROM shakes WHERE at < ?", (now - 600,))
        con.execute("DELETE FROM usage_counters WHERE day < date('now','-7 day')")
        con.commit()
    finally:
        con.close()


def fail_interrupted(app):
    """Checks left "running" by a restart will never finish. Only call this as the server process
    starts, before it can have started any check itself."""
    con = connect(app.config["DATA_PATH"])
    try:
        con.execute("UPDATE checks SET status='failed', error=?, finished_at=? WHERE status='running'", (INTERRUPTED, time.time()))
        con.commit()
    finally:
        con.close()


def name_zones(app, upload_id):
    """Fill in "place" for an upload's home/work areas, from the offline place list. Only its owner sees it."""
    con = connect(app.config["DATA_PATH"])
    try:
        def read():
            r = con.execute("SELECT zones FROM uploads WHERE id=? AND purged_at IS NULL", (upload_id,)).fetchone()
            return json.loads(r["zones"]) if r else []
        todo = [z for z in read() if not z.get("place")]
        found = {(z["lat"], z["lon"]): n["place"] for z, n in zip(todo, name_events(app.config, todo)) if n and n.get("place")}
        if not found:
            return
        con.execute("BEGIN IMMEDIATE")   # re-read: the owner may have edited the areas meanwhile
        zones = read()
        for z in zones:
            z["place"] = z.get("place") or found.get((z["lat"], z["lon"]), "")
        con.execute("UPDATE uploads SET zones=? WHERE id=? AND purged_at IS NULL", (json.dumps(zones), upload_id))
        con.commit()
    except Exception:  # noqa: BLE001 - names are a nicety
        log.exception("naming areas failed")
    finally:
        con.close()


def start_purge_loop(app, every_s=3600):
    def loop():
        while True:
            try:
                purge(app)
            except Exception:  # noqa: BLE001
                pass
            time.sleep(every_s)
    threading.Thread(target=loop, daemon=True, name="purge").start()
