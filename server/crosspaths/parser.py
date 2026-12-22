"""Parsers for Google Timeline exports.

Three shapes are handled (the parser is deliberately tolerant, because Google has
changed the format more than once - verify against a fresh export before shipping):

1. Legacy Takeout "Records.json"            {"locations": [{latitudeE7, longitudeE7, timestamp, accuracy}]}
2. Legacy "Semantic Location History"       {"timelineObjects": [{placeVisit|activitySegment}]}
3. New on-device export (2024+)             {"semanticSegments": [...], "rawSignals": [...]}
   (also accepted when the top level is a bare list of segments)
"""
from __future__ import annotations

import json
import math
import re
import time
from dataclasses import dataclass
from datetime import datetime, timezone

import numpy as np

from .geo import haversine_m

_NUM = re.compile(r"-?\d+(?:\.\d+)?")
_EPOCH = re.compile(r"\d+(?:\.\d+)?")
MIN_T = 946684800.0            # 2000-01-01: older "times" are almost always a parsing mistake
# What a malformed item can raise. One bad item is skipped; it never costs the whole file.
_BAD_ITEM = (ValueError, KeyError, TypeError, AttributeError, IndexError, OverflowError)


@dataclass
class Point:
    t: float                 # unix seconds (UTC)
    lat: float
    lon: float
    acc: float | None = None  # metres, when the export carries it
    src: str = "record"      # record | path | visit | activity  (raw GPS-like vs. synthetic endpoints)


@dataclass
class Track:
    points: list[Point]
    fmt: str

    def __len__(self) -> int:
        return len(self.points)


# ---------- primitive helpers ----------

def _ts(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        x = float(v)
        return x / 1000 if x > 1e11 else x
    s = str(v).strip()
    if _EPOCH.fullmatch(s):
        x = float(s)
        return x / 1000 if x > 1e11 else x
    s = re.sub(r"\s*(UTC|GMT)$", "Z", s, flags=re.I)        # "2024-05-01 12:00:00 UTC"
    s = re.sub(r"^(\d{4})/(\d{2})/(\d{2})", r"\1-\2-\3", s)  # "2024/05/01 12:00:00"
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp()


def _latlng(v):
    """'48.8584°, 2.2945°' | 'geo:48.85,2.29' -> (lat, lon)."""
    if not isinstance(v, str):
        return None
    nums = _NUM.findall(v)
    if len(nums) < 2:
        return None
    lat, lon = float(nums[0]), float(nums[1])
    return (lat, lon) if abs(lat) <= 90 and abs(lon) <= 180 else None


def _e7(d, la="latitudeE7", lo="longitudeE7"):
    if not isinstance(d, dict) or la not in d or lo not in d:
        return None
    return d[la] / 1e7, d[lo] / 1e7


def _pt(x):
    """A position that is either the text itself (iOS: "geo:48.85,2.29") or {"latLng": text} (Android)."""
    return _latlng(x.get("latLng") if isinstance(x, dict) else x)


def _acc(v):
    try:
        v = float(v)
    except (TypeError, ValueError, OverflowError):
        return None
    return v if math.isfinite(v) else None


def _ok(t, lat, lon) -> bool:
    return (t is not None and lat is not None and lon is not None and MIN_T <= t <= time.time() + 86400
            and abs(lat) <= 90 and abs(lon) <= 180 and not (lat == 0 and lon == 0))


def _each(items, read) -> list[Point]:
    """read(item) -> points, for every item that isn't malformed."""
    out = []
    for it in items if isinstance(items, list) else []:
        try:
            out += read(it)
        except _BAD_ITEM:
            continue
    return out


# ---------- format 1: Records.json ----------

def _parse_records(data) -> list[Point]:
    def read(loc):
        t, ll = _ts(loc.get("timestamp") or loc.get("timestampMs")), _e7(loc)
        return [Point(t, *ll, _acc(loc.get("accuracy")), "record")] if t is not None and ll else []
    return _each(data.get("locations"), read)


# ---------- format 2: Semantic Location History ----------

def _spread_times(chain, t0, t1):
    """Waypoints have no timestamps: distribute them over [t0, t1] by cumulative distance."""
    la = np.array([c[0] for c in chain])
    lo = np.array([c[1] for c in chain])
    seg = haversine_m(la[:-1], lo[:-1], la[1:], lo[1:])
    cum = np.concatenate([[0], np.cumsum(seg)])
    frac = cum / cum[-1] if cum[-1] > 0 else np.linspace(0, 1, len(chain))
    return [Point(t0 + (t1 - t0) * f, c[0], c[1], None, "path") for f, c in zip(frac, chain)]


def _parse_semantic_history(objs) -> list[Point]:
    def read(o):
        out = []
        if "placeVisit" in o:
            v = o["placeVisit"]
            d = v.get("duration", {})
            t0 = _ts(d.get("startTimestamp") or d.get("startTimestampMs"))
            t1 = _ts(d.get("endTimestamp") or d.get("endTimestampMs"))
            ll = _e7(v.get("location"))
            if ll and t0 is not None and t1 is not None:
                out += [Point(t0, *ll, None, "visit"), Point(t1, *ll, None, "visit")]
        elif "activitySegment" in o:
            a = o["activitySegment"]
            d = a.get("duration", {})
            t0 = _ts(d.get("startTimestamp") or d.get("startTimestampMs"))
            t1 = _ts(d.get("endTimestamp") or d.get("endTimestampMs"))
            raw = (a.get("simplifiedRawPath") or {}).get("points")
            if raw:
                for p in raw:
                    t = _ts(p.get("timestamp") or p.get("timestampMs"))
                    ll = _e7(p, "latE7", "lngE7")
                    if t is not None and ll:
                        out.append(Point(t, *ll, _acc(p.get("accuracyMeters")), "path"))
                return out
            chain = [_e7(a.get("startLocation"))]
            chain += [_e7(w, "latE7", "lngE7") for w in (a.get("waypointPath") or {}).get("waypoints", [])]
            chain.append(_e7(a.get("endLocation")))
            chain = [c for c in chain if c]
            if len(chain) >= 2 and t0 is not None and t1 is not None:
                out += _spread_times(chain, t0, t1)
        return out
    return _each(objs, read)


# ---------- format 3: on-device export ----------

def _parse_segments(segs) -> list[Point]:
    def read(s):
        out = []
        t0, t1 = _ts(s.get("startTime")), _ts(s.get("endTime"))

        def path_point(p):
            ll, t = _latlng(p.get("point")), _ts(p.get("time"))
            if t is None and t0 is not None and p.get("durationMinutesOffsetFromStartTime") is not None:
                t = t0 + 60 * float(p["durationMinutesOffsetFromStartTime"])
            return [Point(t, *ll, None, "path")] if ll and t is not None else []
        out += _each(s.get("timelinePath"), path_point)
        v = s.get("visit")
        if v and t0 is not None and t1 is not None:
            ll = _pt((v.get("topCandidate") or {}).get("placeLocation"))
            if ll:
                out += [Point(t0, *ll, None, "visit"), Point(t1, *ll, None, "visit")]
        a = s.get("activity")
        if a and t0 is not None and t1 is not None:
            st, en = _pt(a.get("start")), _pt(a.get("end"))
            if st:
                out.append(Point(t0, *st, None, "activity"))
            if en:
                out.append(Point(t1, *en, None, "activity"))
        return out
    return _each(segs, read)


def _parse_raw_signals(sigs) -> list[Point]:
    def read(s):
        pos = s.get("position")
        if not isinstance(pos, dict):
            return []
        ll, t = _latlng(pos.get("LatLng") or pos.get("latLng")), _ts(pos.get("timestamp"))
        return [Point(t, *ll, _acc(pos.get("accuracyMeters")), "record")] if ll and t is not None else []
    return _each(sigs, read)


def _parse_photo_points(items) -> list[Point]:
    """CrossPaths' own format: GPS EXIF pulled from the phone's photo library.
    [{"t": unix_seconds, "lat": .., "lon": .., "acc": metres|null}, ...]"""
    return _each(items, lambda it: [Point(float(it["t"]), float(it["lat"]), float(it["lon"]), _acc(it.get("acc")), "record")])


# ---------- entry points ----------

def parse_timeline(data) -> Track:
    if isinstance(data, list):
        pts, fmt = _parse_segments(data), "segments-list"
    elif "locations" in data:
        pts, fmt = _parse_records(data), "records"
    elif "timelineObjects" in data:
        pts, fmt = _parse_semantic_history(data["timelineObjects"]), "semantic-history"
    elif "semanticSegments" in data or "rawSignals" in data:
        pts = _parse_segments(data.get("semanticSegments", [])) + _parse_raw_signals(data.get("rawSignals", []))
        fmt = "on-device"
    elif "photoPoints" in data:
        pts, fmt = _parse_photo_points(data["photoPoints"]), "photo-library"
    else:
        raise ValueError("Unrecognised Timeline export format")
    pts = [p for p in pts if _ok(p.t, p.lat, p.lon)]
    pts.sort(key=lambda p: p.t)
    dedup, last = [], None
    for p in pts:
        key = (round(p.t, 3), round(p.lat, 7), round(p.lon, 7))
        if key != last:
            dedup.append(p)
        last = key
    return Track(dedup, fmt)


def load_track(path: str) -> Track:
    with open(path, "r", encoding="utf-8") as f:
        return parse_timeline(json.load(f))
