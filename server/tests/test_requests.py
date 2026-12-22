"""Requests that carry a check, /api/sync, and one regression test per defect fixed in 0.13.0."""
import gzip
import io
import json
import os
import sqlite3
import threading
import time

import pytest

import synth
from test_api import A_FILE, B_FILE, make_client, reg, setup_pair, upload, wait_done
from server import runner
from server.app import create_app


def db_run(app, sql, args=()):
    con = sqlite3.connect(app.config["DATA_PATH"], timeout=30)
    rows = con.execute(sql, args).fetchall()
    con.commit(); con.close()
    return rows


def pair(**extra):
    app, c, _ = make_client(**extra)
    ha, hb = reg(c, "alice"), reg(c, "bob.b")
    return app, c, ha, hb, upload(c, ha, A_FILE).get_json(), upload(c, hb, B_FILE).get_json()


def ask(c, h, handle, **kw):
    return c.post("/api/connections", headers=h, json={"handle": handle, **kw})


def inbox(c, h):
    return c.get("/api/connections", headers=h).get_json()


def answer(c, h, **kw):
    return c.post(f"/api/connections/{inbox(c, h)[0]['id']}/respond", headers=h, json={"action": "accept", **kw})


# ---------- a request that carries a check ----------

def test_request_with_timeline_runs_on_accept():
    app, c, ha, hb, ua, ub = pair()
    r = ask(c, ha, "bob.b", upload_id=ua["id"], radius_m=200, window_min=30)
    assert r.status_code == 201 and r.get_json() == {"ok": True, "status": "pending", "check": None}
    assert c.get("/api/checks", headers=hb).get_json() == []          # nothing exists before Bob agrees
    for h in (ha, hb):
        x = inbox(c, h)[0]
        assert (x["wants_check"], x["radius_m"], x["window_min"]) == (True, 200, 30)
    r = answer(c, hb, upload_id=ub["id"]).get_json()
    assert r["status"] == "accepted" and r["check"]["status"] == "running"
    assert r["check"]["connection_id"] == inbox(c, hb)[0]["id"] and not r["check"]["initiated_by_me"]
    res = wait_done(c, ha, r["check"]["id"])
    assert res["status"] == "done" and res["events_count"] >= 2 and res["no_overlap"] is False and res["radius_m"] == 200
    assert inbox(c, ha)[0]["wants_check"] is False and inbox(c, ha)[0]["radius_m"] is None
    assert db_run(app, "SELECT ask_upload_id, ask_radius_m, ask_window_s, ask_from, ask_to FROM connections") == [(None,) * 5]


def test_old_client_accepting_leaves_the_check_waiting_for_it():
    app, c, ha, hb, ua, ub = pair()
    ask(c, ha, "bob.b", upload_id=ua["id"])
    chk = answer(c, hb).get_json()["check"]
    assert chk["status"] == "awaiting_consent" and chk["their_consent"] and not chk["my_consent"]
    assert c.post(f"/api/checks/{chk['id']}/consent", headers=hb, json={"upload_id": ub["id"]}).get_json()["status"] == "running"
    assert wait_done(c, hb, chk["id"])["status"] == "done"


def test_request_without_timeline_is_just_a_connection():
    app, c, ha, hb, ua, ub = pair()
    ask(c, ha, "bob.b")
    x = inbox(c, hb)[0]
    assert (x["wants_check"], x["radius_m"], x["window_min"]) == (False, None, None)
    r = answer(c, hb, upload_id=ub["id"]).get_json()
    assert r["status"] == "accepted" and r["check"] is None


def test_request_whose_timeline_is_gone():
    app, c, ha, hb, ua, ub = pair()
    ask(c, ha, "bob.b", upload_id=ua["id"])
    c.delete(f"/api/uploads/{ua['id']}", headers=ha)
    assert ask(c, ha, "bob.b", upload_id=ua["id"]).status_code == 410
    assert inbox(c, hb)[0]["wants_check"] is False
    r = answer(c, hb, upload_id=ub["id"]).get_json()
    assert r["status"] == "accepted" and r["check"] is None and "@alice" in r["note"]


def test_declining_clears_the_proposal():
    app, c, ha, hb, ua, ub = pair()
    ask(c, ha, "bob.b", upload_id=ua["id"])
    cid = inbox(c, hb)[0]["id"]
    assert c.post(f"/api/connections/{cid}/respond", headers=hb, json={"action": "decline"}).get_json()["check"] is None
    assert db_run(app, "SELECT status, ask_upload_id FROM connections") == [("declined", None)]
    r = ask(c, ha, "bob.b")
    assert r.status_code == 429 and "again on" in r.get_json()["error"] and int(r.headers["Retry-After"]) > 6 * 86400


def test_mutual_requests_connect_and_run_with_the_first_settings():
    app, c, ha, hb, ua, ub = pair()
    ask(c, ha, "bob.b", upload_id=ua["id"], radius_m=150, window_min=20)
    r = ask(c, hb, "alice", upload_id=ub["id"], radius_m=50, window_min=5)
    j = r.get_json()
    assert r.status_code == 201 and j["status"] == "accepted" and j["check"]["status"] == "running"
    assert (j["check"]["radius_m"], j["check"]["window_min"]) == (150, 20)
    assert wait_done(c, ha, j["check"]["id"])["status"] == "done"
    assert len(inbox(c, ha)) == 1


def test_mutual_requests_where_only_the_second_has_a_timeline():
    app, c, ha, hb, ua, ub = pair()
    ask(c, ha, "bob.b")
    j = ask(c, hb, "alice", upload_id=ub["id"], radius_m=50).get_json()
    assert j["status"] == "accepted" and j["check"]["status"] == "awaiting_consent"
    assert j["check"]["my_consent"] and not j["check"]["their_consent"] and j["check"]["radius_m"] == 50


def test_requests_cannot_get_around_the_daily_check_limit():
    app, c, ha, hb, ua, ub = pair(LIMIT_CHECKS_PER_PAIR_PER_DAY=1)
    ask(c, ha, "bob.b", upload_id=ua["id"])
    first = answer(c, hb, upload_id=ub["id"]).get_json()["check"]
    wait_done(c, ha, first["id"])
    c.delete(f"/api/connections/{first['connection_id']}", headers=ha)
    ask(c, ha, "bob.b", upload_id=ua["id"], radius_m=25)
    r = answer(c, hb, upload_id=ub["id"]).get_json()
    assert r["status"] == "accepted" and r["check"] is None and "limit" in r["note"]


def test_date_trim_travels_with_the_request_and_no_overlap_is_reported():
    app, c, ha, hb, ua, ub = pair()
    day = 86400
    ask(c, ha, "bob.b", upload_id=ua["id"], date_to=synth.BASE + day)
    r = answer(c, hb, upload_id=ub["id"], date_from=synth.BASE + 3 * day).get_json()
    res = wait_done(c, ha, r["check"]["id"])
    assert res["status"] == "done" and res["events_count"] == 0 and res["no_overlap"] is True


def test_blocked_person_sees_a_pending_lookalike():
    app, c, ha, hb, ua, ub = pair()
    ask(c, ha, "bob.b")
    cid = inbox(c, hb)[0]["id"]
    c.post(f"/api/connections/{cid}/respond", headers=hb, json={"action": "block"})
    r = ask(c, ha, "bob.b", upload_id=ua["id"])
    assert r.status_code == 202 and r.get_json() == {"ok": True, "status": "pending", "check": None}
    # deleting it must not lift the block
    assert c.delete(f"/api/connections/{cid}", headers=ha).get_json() == {"ok": True}
    assert db_run(app, "SELECT status FROM connections") == [("blocked",)]
    assert c.delete(f"/api/connections/{cid}", headers=hb).status_code == 200    # the blocker can
    assert db_run(app, "SELECT status FROM connections") == []


# ---------- sync ----------

def test_sync():
    app, c, ha, hb, ua, ub = pair()
    s = c.get("/api/sync", headers=ha).get_json()
    assert set(s) == {"uploads", "connections", "checks", "user", "rev"} and s["user"]["upload_keep_hours"] == 24
    assert s["uploads"] == c.get("/api/uploads", headers=ha).get_json()
    assert c.get(f"/api/sync?rev={s['rev']}", headers=ha).get_json() == {"unchanged": True, "rev": s["rev"]}
    ask(c, hb, "alice", upload_id=ub["id"])
    s2 = c.get(f"/api/sync?rev={s['rev']}", headers=ha).get_json()
    assert s2["rev"] != s["rev"] and s2["connections"][0]["wants_check"]
    assert c.get("/api/sync").status_code == 401


# ---------- checks ----------

def test_consent_when_the_other_timeline_is_gone():
    app, c, d = make_client()
    ha, hb, ua, ub, conn = setup_pair(c)
    chk = c.post("/api/checks", headers=ha, json={"connection_id": conn}).get_json()   # no upload_id: the newest one
    assert chk["my_consent"] and chk["expires_at"] == ua["expires_at"]                  # not the 7 days of an invitation
    c.delete(f"/api/uploads/{ua['id']}", headers=ha)
    r = c.post(f"/api/checks/{chk['id']}/consent", headers=hb, json={"upload_id": ub["id"]})
    assert r.status_code == 410 and "@alice's timeline was deleted" in r.get_json()["error"]
    assert c.get(f"/api/checks/{chk['id']}", headers=hb).get_json()["status"] == "expired"
    assert c.post("/api/checks", headers=ha, json={"connection_id": conn}).status_code == 400   # nothing left to compare


def test_double_consent_runs_once(monkeypatch):
    app, c, d = make_client()
    ha, hb, ua, ub, conn = setup_pair(c)
    chk = c.post("/api/checks", headers=ha, json={"connection_id": conn, "upload_id": ua["id"]}).get_json()
    runs = []
    monkeypatch.setattr(runner, "run_check_job", lambda app, cid: runs.append(cid))
    codes, gate = [], threading.Barrier(6)

    def tap():
        with app.test_client() as cl:
            gate.wait()
            codes.append(cl.post(f"/api/checks/{chk['id']}/consent", headers=hb, json={"upload_id": ub["id"]}).status_code)
    ts = [threading.Thread(target=tap) for _ in range(6)]
    [t.start() for t in ts]; [t.join() for t in ts]
    time.sleep(0.2)
    assert runs == [chk["id"]] and set(codes) <= {200, 409}, codes


def test_running_a_check_twice_does_not_duplicate_results():
    app, c, ha, hb, ua, ub = pair()
    ask(c, ha, "bob.b", upload_id=ua["id"])
    chk = answer(c, hb, upload_id=ub["id"]).get_json()["check"]
    n = wait_done(c, ha, chk["id"])["events_count"]
    db_run(app, "UPDATE checks SET status='running'")
    runner.run_check_job(app, chk["id"])
    assert c.get(f"/api/checks/{chk['id']}", headers=ha).get_json()["events_count"] == n


def test_failed_checks_explain_themselves(monkeypatch):
    app, c, d = make_client()
    ha, hb, ua, ub, conn = setup_pair(c)

    def start():
        db_run(app, "DELETE FROM checks")
        chk = c.post("/api/checks", headers=ha, json={"connection_id": conn, "upload_id": ua["id"]}).get_json()
        c.post(f"/api/checks/{chk['id']}/consent", headers=hb, json={"upload_id": ub["id"]})
        return wait_done(c, ha, chk["id"])
    def boom(*a, **k): raise ValueError("secret /data/path")
    with monkeypatch.context() as m:
        m.setattr(runner, "run_check", boom)
        r = start()
    assert r["status"] == "failed" and r["error"] == runner.FAILED
    os.remove(os.path.join(d, "uploads", ub["id"] + ".bin"))
    r = start()
    assert r["status"] == "failed" and r["error"].startswith("@bob.b's timeline was deleted")


def test_restart_fails_interrupted_checks_only_in_the_real_process():
    app, c, d = make_client()
    ha, hb, ua, ub, conn = setup_pair(c)
    chk = c.post("/api/checks", headers=ha, json={"connection_id": conn, "upload_id": ua["id"]}).get_json()
    db_run(app, "UPDATE checks SET status='running'")
    cfg = {k: app.config[k] for k in ("DATA_DIR", "SECRET_KEY", "DATA_KEY", "PLACE_NAMES")}
    create_app(cfg, start_background=False)
    assert c.get(f"/api/checks/{chk['id']}", headers=ha).get_json()["status"] == "running"
    create_app(cfg, start_background=True)
    r = c.get(f"/api/checks/{chk['id']}", headers=ha).get_json()
    assert r["status"] == "failed" and r["error"] == runner.INTERRUPTED


def test_expired_results_and_old_records_go():
    app, c, d = make_client()
    ha, hb, ua, ub, conn = setup_pair(c)
    chk = c.post("/api/checks", headers=ha, json={"connection_id": conn, "upload_id": ua["id"]}).get_json()
    now = time.time()
    db_run(app, "UPDATE checks SET status='done', results_expire=?", (now - 5,))
    assert c.get(f"/api/checks/{chk['id']}", headers=ha).status_code == 404
    assert c.get(f"/api/checks/{chk['id']}/my-track", headers=ha).status_code == 404
    assert c.get("/api/checks", headers=ha).get_json() == []
    db_run(app, "UPDATE checks SET status='declined', results_expire=NULL, created_at=?", (now - 15 * 86400,))
    db_run(app, "INSERT INTO audit_log (at, action) VALUES (?, 'ancient')", (now - 91 * 86400,))
    runner.purge(app)
    assert db_run(app, "SELECT COUNT(*) FROM checks") == [(0,)]
    assert db_run(app, "SELECT COUNT(*) FROM audit_log WHERE action='ancient'") == [(0,)]
    assert db_run(app, "SELECT COUNT(*) FROM audit_log")[0][0] > 0


def test_refused_checks_do_not_use_up_the_limit():
    app, c, d = make_client(LIMIT_CHECKS_PER_PAIR_PER_DAY=2)
    ha, hb, ua, ub, conn = setup_pair(c)
    go = lambda **k: c.post("/api/checks", headers=ha, json={"connection_id": conn, "upload_id": ua["id"], **k})
    for _ in range(3):
        assert go(date_from=10, date_to=5).status_code == 400
    chk = go().get_json()
    for _ in range(3):
        assert go().status_code == 409
    c.delete(f"/api/checks/{chk['id']}", headers=ha)
    chk = go().get_json()
    c.delete(f"/api/checks/{chk['id']}", headers=ha)
    r = go()
    j = r.get_json()
    assert r.status_code == 429 and "checks with this person (2)" in j["error"]
    assert 0 < j["retry_after"] <= 86400 and r.headers["Retry-After"] == str(j["retry_after"])


# ---------- pairing ----------

def test_pairing_with_a_deleted_timeline_keeps_the_code():
    app, c, ha, hb, ua, ub = pair()
    code = c.post("/api/pair/code", headers=ha, json={"upload_id": ua["id"]}).get_json()["code"]
    c.delete(f"/api/uploads/{ub['id']}", headers=hb)
    assert c.post("/api/pair/redeem", headers=hb, json={"code": code, "upload_id": ub["id"]}).status_code == 410
    assert c.post("/api/pair/shake", headers=hb, json={"lat": 1, "lon": 1, "upload_id": ub["id"]}).status_code == 410
    r = c.post("/api/pair/redeem", headers=hb, json={"code": code})
    assert r.status_code == 200 and r.get_json()["note"] == "You're connected. To check your paths, @bob.b needs to add a timeline first."


def test_pairing_over_the_check_limit_still_connects():
    app, c, ha, hb, ua, ub = pair(LIMIT_CHECKS_PER_DAY=0)
    code = c.post("/api/pair/code", headers=ha, json={"upload_id": ua["id"]}).get_json()["code"]
    r = c.post("/api/pair/redeem", headers=hb, json={"code": code, "upload_id": ub["id"]}).get_json()
    assert r["check"] is None and "tomorrow" in r["note"] and inbox(c, ha)[0]["status"] == "accepted"


def test_a_code_pairs_one_person_only(monkeypatch):
    app, c, _ = make_client()
    ha = reg(c, "alice")
    others = [reg(c, f"guest{i}") for i in range(5)]
    code = c.post("/api/pair/code", headers=ha, json={}).get_json()["code"]
    codes, gate = [], threading.Barrier(5)

    def scan(h):
        with app.test_client() as cl:
            gate.wait()
            codes.append(cl.post("/api/pair/redeem", headers=h, json={"code": code}).status_code)
    ts = [threading.Thread(target=scan, args=(h,)) for h in others]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(codes) == [200, 404, 404, 404, 404] and len(inbox(c, ha)) == 1


def test_invite_link_address():
    app, c, _ = make_client()
    h = reg(c, "alice")
    url = lambda cl, h, **hd: cl.post("/api/pair/code", headers={**h, **hd}, json={}).get_json()["url"]
    assert url(c, h).startswith("http://localhost/pair/")
    assert url(c, h, **{"X-Forwarded-Proto": "https"}).startswith("https://localhost/pair/")
    assert url(c, h, **{"X-Forwarded-Proto": "https,evil"}).startswith("http://localhost/pair/")
    _, c2, _ = make_client(PUBLIC_URL="https://paths.example.com/")
    assert url(c2, reg(c2, "alice")).startswith("https://paths.example.com/pair/")


# ---------- uploads ----------

def test_deleting_an_upload_deletes_its_areas():
    app, c, ha, hb, ua, ub = pair()
    assert ua["zones"]
    c.delete(f"/api/uploads/{ua['id']}", headers=ha)
    r = c.put(f"/api/uploads/{ua['id']}/zones", headers=ha, json={"zones": [{"lat": 1, "lon": 1}]})
    assert r.status_code == 410
    db_run(app, "UPDATE uploads SET purge_after=1 WHERE id=?", (ub["id"],))
    runner.purge(app)
    assert db_run(app, "SELECT DISTINCT zones FROM uploads") == [("[]",)]


def test_migration_clears_areas_of_deleted_uploads():
    app, c, ha, hb, ua, ub = pair()
    db_run(app, "UPDATE uploads SET purged_at=1 WHERE id=?", (ua["id"],))
    db_run(app, "PRAGMA user_version = 1")
    from server.db import init_db
    init_db(app.config["DATA_DIR"])
    left = dict(db_run(app, "SELECT id, zones FROM uploads"))
    assert left[ua["id"]] == "[]" and json.loads(left[ub["id"]])


def test_areas_get_place_names_and_keep_them(monkeypatch):
    monkeypatch.setattr(runner, "name_events", lambda cfg, ev: [{"place": f"Town {e['lat']:.2f}"} for e in ev])
    app, c, _ = make_client(PLACE_NAMES=True)
    h = reg(c, "alice")
    u = upload(c, h, A_FILE).get_json()
    assert all(z["place"] == "" or z["place"].startswith("Town") for z in u["zones"])

    def places():
        for _ in range(50):
            zs = c.get("/api/uploads", headers=h).get_json()[0]["zones"]
            if all(z["place"] for z in zs):
                return zs
            time.sleep(0.05)
        raise AssertionError(zs)
    zs = places()
    sent = [{"lat": zs[0]["lat"], "lon": zs[0]["lon"], "radius_m": 900}, {"lat": 10, "lon": 20, "radius_m": 200}]
    out = c.put(f"/api/uploads/{u['id']}/zones", headers=h, json={"zones": sent}).get_json()["zones"]
    assert out[0]["place"] == zs[0]["place"] and out[0]["radius_m"] == 900
    assert places()[1]["place"] == "Town 10.00"


def test_bad_uploads_say_what_is_wrong():
    app, c, _ = make_client(MAX_UPLOAD_MB=1, LIMIT_UPLOADS_PER_DAY=2)
    h = reg(c, "alice")
    from test_importers import zipped
    send = lambda name, data: c.post("/api/uploads", headers=h, data={"file": (io.BytesIO(data), name)}, content_type="multipart/form-data")
    msg = lambda r: (r.status_code, r.get_json()["error"])
    big = zipped([("Takeout/Records.json", b"[" + b" " * (2 << 20) + b"]")])
    assert msg(send("t.zip", big)) == (400, "Records.json is too big for this server (limit 1 MB).")
    assert "incomplete" in msg(send("t.json", json.dumps(A_FILE).encode()[:5000]))[1]
    assert "couldn't find places" in msg(send("t.json", b"{}"))[1]
    few = [{"lat": 50, "lon": 8 + i / 100, "time": synth.BASE + 600 * i} for i in range(7)]
    assert "only 7 locations" in msg(send("t.json", json.dumps(few).encode()))[1]
    assert send("t.json", json.dumps(A_FILE).encode()).status_code == 201     # four misses didn't use up the limit
    code, m = msg(send("t.json", b"x" * (1 << 20)))
    assert code == 413 and "too large" in m


def test_upload_does_not_hold_the_database_while_reading(monkeypatch):
    import server.app as mod
    app, c, _ = make_client()
    h, seen = reg(c, "alice"), []
    real = mod.parse_files

    def slow(files, lim):
        con = sqlite3.connect(app.config["DATA_PATH"], timeout=0.1)
        con.execute("INSERT INTO audit_log (at, action) VALUES (1, 'x')"); con.commit(); con.close()
        seen.append(runner.one_at_a_time.acquire(blocking=False))     # and never at the same time as a check
        return real(files, lim)
    monkeypatch.setattr(mod, "parse_files", slow)
    assert upload(c, h, A_FILE).status_code == 201 and seen == [False]


def test_many_files_in_one_upload():
    app, c, _ = make_client()
    h = reg(c, "alice")
    send = lambda n: c.post("/api/uploads", headers=h, content_type="multipart/form-data",
                            data={"file": [(io.BytesIO(b"x"), f"{i}.txt") for i in range(n)]})
    assert "couldn't find places" in send(1500).get_json()["error"]
    for n, code in ((2001, 400), (2002, 413)):
        r = send(n)
        assert r.status_code == code and "Too many files at once (limit 2,000)" in r.get_json()["error"]


# ---------- accounts ----------

def test_register_returns_the_whole_user_and_survives_odd_input():
    app, c, _ = make_client()
    r = c.post("/api/register", json={"handle": "alice", "password": "correct-horse-battery", "display_name": {"a": 1}})
    j = r.get_json()
    assert j["user"] == c.get("/api/me", headers={"Authorization": "Bearer " + j["token"]}).get_json()
    assert j["user"]["display_name"] == "alice" and j["user"]["upload_keep_hours"] == 24
    codes, gate = [], threading.Barrier(5)

    def go():
        with app.test_client() as cl:
            gate.wait()
            codes.append(cl.post("/api/register", json={"handle": "bob", "password": "correct-horse-battery"}).status_code)
    ts = [threading.Thread(target=go) for _ in range(5)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert sorted(codes) == [200, 409, 409, 409, 409]


def test_signing_in_clears_earlier_mistakes():
    app, c, _ = make_client()
    reg(c, "alice")
    login = lambda pw: c.post("/api/login", json={"handle": "alice", "password": pw})
    for _ in range(3):
        assert [login("nope").status_code for _ in range(7)] == [401] * 7
        assert login("correct-horse-battery").status_code == 200
    for _ in range(8):
        login("nope")
    r = login("correct-horse-battery")
    assert r.status_code == 429 and 0 < r.get_json()["retry_after"] <= 900 and "15 minutes" in r.get_json()["error"]


def test_invite_codes_cannot_be_guessed_forever():
    app, c, _ = make_client(INVITE_CODE="right")
    go = lambda inv: c.post("/api/register", json={"handle": "alice", "password": "correct-horse-battery", "invite": inv})
    assert [go(f"guess{i}").status_code for i in range(30)] == [403] * 30
    assert go("right").status_code == 429
    db_run(app, "UPDATE login_failures SET at=at-901")
    assert go(" right ").status_code == 200


# ---------- never an HTML error or a crash ----------

@pytest.mark.parametrize("method,path,payload", [
    ("post", "/api/connections", [1, 2]),
    ("post", "/api/connections", {"handle": "bob.b", "upload_id": {"a": 1}}),
    ("post", "/api/connections", {"handle": "bob.b", "date_from": "yesterday"}),
    ("post", "/api/connections", {"handle": "bob.b", "date_from": float("nan")}),
    ("post", "/api/connections/x/respond", {"action": ["accept"]}),
    ("post", "/api/checks", {"connection_id": {"a": 1}}),
    ("post", "/api/checks", {"connection_id": 10 ** 30}),
    ("post", "/api/register", {"handle": "zed", "password": "\ud800" * 12}),
    ("put", "/api/uploads/{u}/zones", {"zones": 5}),
    ("put", "/api/uploads/{u}/zones", {}),
    ("put", "/api/uploads/{u}/zones", {"zones": [3]}),
    ("put", "/api/uploads/{u}/zones", {"zones": [{"lat": float("nan"), "lon": 1}]}),
    ("post", "/api/pair/shake", {"lat": float("nan"), "lon": 1}),
    ("post", "/api/pair/shake", {"lat": 10 ** 400, "lon": 1}),
    ("post", "/api/pair/redeem", {"code": {"a": 1}}),
    ("get", "/api/uploads/{u}/visits?lat=nan&lon=1", None),
    ("get", "/api/uploads/{u}/day?date=2025-13-01", None),
    ("get", "/api/nothing-here", None),
    ("delete", "/api/config", None),
])
def test_bad_requests_get_a_json_error(shared, method, path, payload):
    c, h, u = shared
    kw = {} if payload is None else {"data": json.dumps(payload), "content_type": "application/json"}
    r = getattr(c, method)(path.format(u=u["id"]), headers=h, **kw)
    assert 400 <= r.status_code < 500 and r.get_json()["error"], (r.status_code, r.data)


@pytest.fixture(scope="module")
def shared():
    app, c, ha, hb, ua, ub = pair()
    return c, ha, ua


def test_a_crash_is_json_without_details(monkeypatch):
    import server.app as mod
    app, c, ha, hb, ua, ub = pair()
    monkeypatch.setattr(mod, "load_times", lambda *a: 1 / 0)
    r = c.get(f"/api/uploads/{ua['id']}/summary", headers=ha)
    assert r.status_code == 500 and r.get_json() == {"error": "Something went wrong on the server. Please try again."}
    assert b"<" in c.get("/no-such-page").data


# ---------- the web app itself ----------

def test_page_is_compressed_and_cached():
    app, c, _ = make_client()
    plain, packed = c.get("/"), c.get("/", headers={"Accept-Encoding": "gzip, br"})
    assert "Content-Encoding" not in plain.headers and packed.headers["Content-Encoding"] == "gzip"
    assert gzip.decompress(packed.data) == plain.data and len(packed.data) < len(plain.data) / 2
    assert plain.headers["ETag"] != packed.headers["ETag"] and packed.headers["Vary"] == "Accept-Encoding"
    assert packed.headers["X-Frame-Options"] == "DENY"
    r = c.get("/", headers={"Accept-Encoding": "gzip", "If-None-Match": packed.headers["ETag"]})
    assert r.status_code == 304 and not r.data
    assert c.get("/pair/ABC", headers={"Accept-Encoding": "gzip"}).data == packed.data


def test_service_worker_only_keeps_good_pages():
    js = make_client()[1].get("/sw.js").get_data(as_text=True)
    assert "shell-v2" in js and "r.ok" in js
