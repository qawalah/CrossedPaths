import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { Api } from "./api";

const EMPTY = { uploads: [], connections: [], checks: [], loaded: false, error: null };
const POLL_BUSY_MS = 4000; // a check is running: the result should appear by itself
const POLL_IDLE_MS = 10000;

/** Shared polling store for uploads / connections / checks, since the API has no WebSocket yet.
 *  `refresh()` never throws: a change that worked must not look failed because the reload after it
 *  didn't. The problem is in `error` instead, and the tabs show it. */
export function useAppData(enabled) {
  const [st, setSt] = useState(EMPTY);
  const inflight = useRef(null);
  const session = useRef(0); // goes up on sign-in/out, so a late answer can't show the previous user's data
  const rev = useRef(null);
  const noSync = useRef(false); // the server is older than /api/sync

  const load = useCallback(() => {
    if (inflight.current) return inflight.current;
    const mine = session.current;
    const p = (async () => {
      try {
        let d = null;
        if (!noSync.current) {
          try {
            d = await Api.sync(rev.current);
          } catch (e) {
            if (e.status !== 404 && e.status !== 405) throw e;
            if (mine === session.current) noSync.current = true;
          }
        }
        if (!d) {
          const [uploads, connections, checks] = await Promise.all([Api.uploads(), Api.connections(), Api.checks()]);
          d = { uploads, connections, checks };
        }
        if (mine !== session.current) return;
        if (d.unchanged) return setSt((s) => (s.error ? { ...s, error: null } : s));
        rev.current = d.rev || null;
        setSt({ uploads: d.uploads, connections: d.connections, checks: d.checks, loaded: true, error: null });
      } catch (e) {
        if (mine === session.current) setSt((s) => (s.error === e.message ? s : { ...s, error: e.message }));
      } finally {
        if (inflight.current === p) inflight.current = null;
      }
    })();
    inflight.current = p;
    return p;
  }, []);

  /** Reload now. A poll already under way may have started before your change, so wait for it and ask again. */
  const refresh = useCallback(async () => {
    if (inflight.current) await inflight.current;
    await load();
  }, [load]);

  const busy = st.checks.some((c) => c.status === "running");
  useEffect(() => {
    if (!enabled) return;
    load();
    return () => {
      session.current++;
      inflight.current = null;
      rev.current = null;
      noSync.current = false;
      setSt(EMPTY);
    };
  }, [enabled, load]);
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => AppState.currentState === "active" && load(), busy ? POLL_BUSY_MS : POLL_IDLE_MS);
    const sub = AppState.addEventListener("change", (s) => s === "active" && load());
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [enabled, busy, load]);

  return { ...st, refresh };
}
