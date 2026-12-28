"use client";
// Stats — what the user's history says and what to do about it.
//
// The page reads one stored document, users/{uid}/stats/insights, and
// asks the engine to rebuild it when it is missing or older than half a
// day. Rebuilding reads every application and pays for one model call, so
// it happens on the server, at most once per visit, and never on a timer.

import { useCallback, useEffect, useRef, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc, onSnapshot } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { auth, db, functions } from "../../lib/firebase";
import { Nav, SignIn } from "../ui";
import { StatsView } from "./view";

const VERSION = 1;                    // functions/user_stats.py VERSION
const TTL_MS = 12 * 3600 * 1000;      // functions/main.py STATS_TTL_HOURS

export default function StatsPage() {
  const [user, setUser] = useState(undefined);   // undefined = resolving
  const [data, setData] = useState(undefined);   // undefined = loading, null = none yet
  const [health, setHealth] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const asked = useRef(false);

  useEffect(() => onAuthStateChanged(auth, setUser), []);

  useEffect(() => {
    if (!user) return;
    return onSnapshot(doc(db, "users", user.uid, "stats", "insights"),
      (snap) => setData(snap.exists() ? snap.data() : null),
      () => setData(null));
  }, [user]);

  // The engine's own status. Spend (health/llm*) is admin-only, so that
  // read is denied for everyone else and simply comes back empty.
  useEffect(() => {
    if (!user) return;
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const read = (id) => getDoc(doc(db, "health", id))
      .then((s) => (s.exists() ? s.data() : null)).catch(() => null);
    Promise.all([read("crawl"), read(`llm_${day}`), read("errors")])
      .then(([crawl, llm, errors]) => setHealth({ crawl, llm, errors }));
  }, [user]);

  const refresh = useCallback(async (force) => {
    setBusy(true);
    setError("");
    try {
      const call = httpsCallable(functions, "refresh_stats", { timeout: 300_000 });
      const res = await call({ force });
      if (force && res.data?.refreshed === false) {
        setError("These were rebuilt a few minutes ago. Try again shortly.");
      }
    } catch (e) {
      setError(`Could not rebuild your stats: ${e.message}`);
    } finally {
      setBusy(false);
    }
  }, []);

  // Once per visit: build them if there are none, or they have gone stale.
  // The ref keeps a failed call from being retried in a loop.
  useEffect(() => {
    if (!user || data === undefined || asked.current) return;
    const at = data?.computedAt?.seconds ? data.computedAt.seconds * 1000 : 0;
    if (!data || data.version !== VERSION || Date.now() - at > TTL_MS) {
      asked.current = true;
      refresh(false);
    }
  }, [user, data, refresh]);

  if (user === undefined) return null;
  if (!user) return <SignIn title="Stats" />;

  return (
    <main className="container">
      <Nav active="/stats" />
      <StatsView data={data} health={health} busy={busy || data === undefined}
                 error={error} onRefresh={() => refresh(true)} />
    </main>
  );
}
