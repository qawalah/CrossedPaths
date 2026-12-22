// Turns connections + checks into what People shows: things waiting for my answer, and one entry
// per person with a single status and a single next step.

/** A failed check's reason. Servers before 0.13 could send a raw Python error here. */
export function failureText(c) {
  const raw = !c.error || /Error\b|Errno|Traceback|no longer available|\/data\//.test(c.error);
  return raw ? "The last check didn't work. Please try again." : c.error;
}

const newestFirst = (a, b) => b.created_at - a.created_at;

export function needsAnswer(connections, checks) {
  return [
    ...connections.filter((c) => c.direction === "incoming" && c.status === "pending").map((c) => ({ key: "n" + c.id, other: c.other, conn: c })),
    ...checks.filter((c) => c.status === "awaiting_consent" && !c.my_consent).map((c) => ({ key: "k" + c.id, other: c.other, check: c })),
  ];
}

function describe(p) {
  const who = "@" + p.other;
  const { waiting, running, latest, result } = p;
  if (p.pending) return { text: `Waiting for ${who} to agree`, action: null };
  if (running) return { text: "Checking…", busy: true, action: null };
  const crossed = result && result.events_count > 0;
  const found = crossed ? `Crossed ${result.events_count === 1 ? "once" : `${result.events_count} times`}` : null;
  if (waiting) return { text: found || `Waiting for ${who} to agree`, extra: found ? `Waiting for ${who} to agree to a new check` : null, action: crossed ? "results" : null };
  if (!latest) return { text: "Not checked yet", action: "check" };
  if (latest.status === "failed") return { text: failureText(latest), bad: true, action: "retry" };
  if (latest.status === "declined" && !crossed) return { text: "The last check was declined", action: "check" };
  if (latest.status === "expired" && !crossed) return { text: "The last check ran out of time before you both agreed", action: "check" };
  if (crossed) return { text: found, good: true, action: "results" };
  if (result) return { text: result.no_overlap ? "Your timelines don't cover the same dates" : "Your paths didn't cross", action: "results" };
  return { text: "Not checked yet", action: "check" };
}

/** One entry per person: {key, conn, other, results, waiting, running, latest, status: {text, action…}} */
export function buildPeople(connections, checks) {
  return connections
    .filter((c) => c.status === "accepted" || (c.status === "pending" && c.direction === "outgoing"))
    .map((conn) => {
      const mine = checks.filter((k) => (k.connection_id ? k.connection_id === conn.id : k.other === conn.other)).sort(newestFirst);
      const results = mine.filter((k) => k.status === "done");
      const p = {
        key: conn.id,
        conn,
        other: conn.other,
        pending: conn.status === "pending",
        results,
        result: results[0] || null,
        running: mine.find((k) => k.status === "running") || null,
        waiting: mine.find((k) => k.status === "awaiting_consent" && k.my_consent) || null,
        toAnswer: mine.find((k) => k.status === "awaiting_consent" && !k.my_consent) || null,
        latest: mine.find((k) => k.status !== "awaiting_consent" && k.status !== "running") || null,
      };
      // Their question is already in "Waiting for your answer"; don't offer to start a second check here.
      p.status = p.toAnswer ? { text: "Waiting for your answer above", action: p.result && p.result.events_count ? "results" : null } : describe(p);
      return p;
    })
    // What you can act on first, then what you're waiting for.
    .map((p, i) => ({ p, i, rank: p.status.action || p.status.busy ? 0 : p.toAnswer ? 2 : 1 }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.p);
}
