"""Regression tests for the problems fixed in 0.28.2."""
import json
import sqlite3
import threading

from crosspaths.parser import parse_timeline
from server import runner
from server.app import create_app
from server.db import init_db
from test_api import make_client, reg, setup_pair, upload, wait_done


def _sql(app, q, *a):
    con = sqlite3.connect(app.config["DATA_PATH"])
    try:
        rows = con.execute(q, a).fetchall()
        con.commit()
        return rows
    finally:
        con.close()


def _ask(c, h, conn, up):
    return c.post("/api/checks", headers=h, json={"connection_id": conn, "upload_id": up["id"]}).get_json()["id"]


def test_iphone_timeline_export():
    seg = [{"startTime": "2025-06-02T08:00:00.000+02:00", "endTime": "2025-06-02T09:00:00.000+02:00",
            "visit": {"topCandidate": {"placeLocation": "geo:52.520000,13.400000"}}},
           {"startTime": "2025-06-02T09:00:00.000+02:00", "endTime": "2025-06-02T09:30:00.000+02:00",
            "activity": {"start": "geo:52.520000,13.400000", "end": "geo:52.500000,13.450000", "topCandidate": {"type": "walking"}}}]
    pts = parse_timeline(seg).points
    assert (pts[0].lat, pts[0].lon) == (52.52, 13.4) and (pts[-1].lat, pts[-1].lon) == (52.5, 13.45)


def test_restart_ends_a_running_check():
    app, c, d = make_client()
    ha, hb, ua, ub, conn = setup_pair(c)
    k = _ask(c, ha, conn, ua)
    _sql(app, "UPDATE checks SET status='running' WHERE id=?", k)
    create_app({x: app.config[x] for x in ("DATA_DIR", "SECRET_KEY", "DATA_KEY", "PLACE_NAMES")})
    got = c.get(f"/api/checks/{k}", headers=ha).get_json()
    assert (got["status"], got["error"]) == ("failed", runner.UNFINISHED)
    assert _ask(c, ha, conn, ua)   # and a new one can be started


def test_agreeing_twice_at_once_runs_one_check(monkeypatch):
    app, c, d = make_client()
    ha, hb, ua, ub, conn = setup_pair(c)
    k, runs, codes, gate = _ask(c, ha, conn, ua), [], [], threading.Barrier(4)
    monkeypatch.setattr(runner, "run_check_job", lambda *a: runs.append(1))

    def agree():
        gate.wait()
        codes.append(app.test_client().post(f"/api/checks/{k}/consent", headers=hb, json={"upload_id": ub["id"]}).status_code)
    ts = [threading.Thread(target=agree) for _ in range(4)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(codes) == [200, 409, 409, 409] and len(runs) == 1


def test_timeline_deleted_before_the_check_runs():
    app, c, d = make_client()
    ha, hb, ua, ub, conn = setup_pair(c)
    k = _ask(c, ha, conn, ua)
    assert json.loads(_sql(app, "SELECT zones FROM uploads WHERE id=?", ua["id"])[0][0])
    c.delete("/api/uploads/" + ua["id"], headers=ha)
    assert _sql(app, "SELECT zones FROM uploads WHERE id=?", ua["id"]) == [("[]",)]   # home/work go with it
    assert c.post(f"/api/checks/{k}/consent", headers=hb, json={"upload_id": ub["id"]}).status_code == 200
    got = wait_done(c, ha, k)
    assert (got["status"], got["error"]) == ("failed", runner.TIMELINE_GONE)


def test_expired_timeline_loses_its_areas():
    app, c, d = make_client()
    u = upload(c, reg(c, "alice"), __import__("test_api").A_FILE).get_json()
    _sql(app, "UPDATE uploads SET purge_after=1 WHERE id=?", u["id"])
    runner.purge(app)
    assert _sql(app, "SELECT zones, purged_at IS NOT NULL FROM uploads WHERE id=?", u["id"]) == [("[]", 1)]


def test_update_cleans_up_what_older_versions_left():
    app, c, d = make_client()
    ha, hb, ua, ub, conn = setup_pair(c)
    k = _ask(c, ha, conn, ua)
    _sql(app, "UPDATE uploads SET purged_at=1 WHERE id=?", ua["id"])
    _sql(app, "UPDATE checks SET status='failed', error='FileNotFoundError: /data/x' WHERE id=?", k)
    _sql(app, "PRAGMA user_version = 1")
    init_db(app.config["DATA_DIR"])
    assert _sql(app, "SELECT zones FROM uploads WHERE id=?", ua["id"]) == [("[]",)]
    assert _sql(app, "SELECT zones FROM uploads WHERE id=?", ub["id"]) != [("[]",)]
    assert _sql(app, "SELECT error FROM checks WHERE id=?", k) == [(runner.UNFINISHED,)]


def test_blocked_or_declined_people_cannot_undo_it():
    app, c, d = make_client()
    ha = reg(c, "alice")
    for who, action in (("mallory", "block"), ("trent", "decline")):
        h = reg(c, who)
        c.post("/api/connections", headers=h, json={"handle": "alice"})
        cid = c.get("/api/connections", headers=ha).get_json()[0]["id"]
        c.post(f"/api/connections/{cid}/respond", headers=ha, json={"action": action})
        assert c.delete(f"/api/connections/{cid}", headers=h).status_code == 200
        c.post("/api/connections", headers=h, json={"handle": "alice"})
        assert c.get("/api/connections", headers=ha).get_json() == []
        assert c.delete(f"/api/connections/{cid}", headers=ha).status_code == 200   # the one who said no still can
        assert c.post("/api/connections", headers=h, json={"handle": "alice"}).status_code == 201
        cid = c.get("/api/connections", headers=ha).get_json()[0]["id"]
        c.delete(f"/api/connections/{cid}", headers=ha)
