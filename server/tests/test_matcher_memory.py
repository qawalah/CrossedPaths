"""The matcher joins the two timelines in slices, so memory stays small however long two people were together."""
import random

import numpy as np

import synth
from crosspaths.matcher import Params, find_crossings


def _all_pairs_join(A, B, p):
    """The definition of the join, without a tree: every pair, closest valid partner, first on ties."""
    from crosspaths.geo import haversine_m, to_xyz
    out = []
    XA, XB = to_xyz(A.lat, A.lon), to_xyz(B.lat, B.lon)
    for i in range(len(A)):
        dt = np.abs(B.t - A.t[i])
        box = (np.abs(XB - XA[i]).max(axis=1) <= p.radius_m) & (dt <= p.window_s)
        d = haversine_m(A.lat[i], A.lon[i], B.lat, B.lon)
        still = np.minimum(A.speed[i], B.speed) < p.still_speed_ms
        ok = np.flatnonzero(box & (d <= p.radius_m) & (dt <= np.where(still, p.window_s, min(p.moving_window_s, p.window_s))))
        if len(ok):
            j = ok[np.argmin(d[ok])]
            out.append((i, int(j), float(d[j])))
    return out


def test_sliced_join_equals_comparing_every_pair(monkeypatch):
    from scipy.spatial import cKDTree
    from crosspaths import matcher as m
    from crosspaths.geo import to_xyz
    from crosspaths.parser import Point
    hits = 0
    for seed in range(12):
        r = random.Random(seed)
        spots = [(50 + r.uniform(-.004, .004), 8 + r.uniform(-.004, .004)) for _ in range(3)]

        def walk():
            pts, t = [], synth.BASE + r.uniform(0, 3600)
            while t < synth.BASE + 10 * 3600:
                la, lo = r.choice(spots)
                for _ in range(r.randint(1, 20)):   # exactly the same place again and again: ties everywhere
                    pts.append(Point(t, la, lo, None, "path")); t += r.choice([10, 60, 300])
                t += r.choice([120, 900])
            return pts
        a, b = walk(), walk()
        p = Params(radius_m=r.choice([50, 200]), window_s=r.choice([120, 900, 3600]))
        A, B = m.resample(a, p), m.resample(b, p)
        want = _all_pairs_join(A, B, p)
        kt, t0 = p.radius_m / p.window_s, min(A.t.min(), B.t.min())
        XA, XB = (np.column_stack([to_xyz(S.lat, S.lon), (S.t - t0) * kt]) for S in (A, B))
        tree, results = cKDTree(XB), []
        for size, step in ((1, 7), (500, 50), (10 ** 9, 10 ** 6)):
            monkeypatch.setattr(m, "MAX_PAIRS", size); monkeypatch.setattr(m, "COUNT_STEP", step)
            got = [x for lo, hi in m._slices(XA, tree, p) for x in zip(*(v.tolist() for v in m._closest(A, B, XA, tree, lo, hi, p)))]
            assert got == want, (seed, size)
            results.append([vars(e) for e in find_crossings(a, b, p)])
        assert results[0] == results[1] == results[2]
        hits += len(want)
    assert hits > 1000


def test_months_spent_together_stay_small():
    """All candidate pairs at once took hundreds of MB here; a 900 MB server also has to hold the rest."""
    import tracemalloc
    from crosspaths import matcher as m
    from crosspaths.parser import Point
    r = np.random.default_rng(1)

    def person():
        n = 20 * 1440
        return [Point(synth.BASE + 60 * k, 50 + e, 8.0, None, "path") for k, e in enumerate(r.normal(0, 1e-4, n).tolist())]
    a, b = person(), person()
    tracemalloc.start()
    ev = find_crossings(a, b, Params(radius_m=100, window_s=3600))
    peak = tracemalloc.get_traced_memory()[1] / 1e6
    tracemalloc.stop()
    assert len(ev) == 1 and peak < 100, peak
