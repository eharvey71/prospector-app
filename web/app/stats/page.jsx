"use client";
// Stats — what a user's history says and what to do about it.
//
// The page reads one stored document, users/{uid}/stats/insights, and
// asks the engine to rebuild it when it is missing or older than half a
// day. Rebuilding reads every application and pays for one model call, so
// it happens on the server, at most once per visit, and never on a timer.
//
// An admin can open another user's page with /stats?uid=<their uid> (the
// Admin page links to it). Nothing here grants that: Firestore rules let
// only an admin read someone else's stats, and refresh_stats checks the
// admin claim before building them. For anyone else the parameter is
// ignored and they see their own.

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc, onSnapshot } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { auth, db, functions } from "../../lib/firebase";
import { Nav, SignIn } from "../ui";
import { StatsView, buildInFlight } from "./view";

const VERSION = 1;                    // functions/user_stats.py VERSION
const TTL_MS = 12 * 3600 * 1000;      // functions/main.py STATS_TTL_HOURS

// useSearchParams needs a Suspense boundary in a statically exported page.
export default function StatsPage() {
  return <Suspense fallback={null}><StatsGate /></Suspense>;
}

function StatsGate() {
  const asked = (useSearchParams().get("uid") || "").trim();
  const [user, setUser] = useState(undefined);   // undefined = resolving
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => onAuthStateChanged(auth, async (u) => {
    let admin = false;
    try { admin = !!u && !!(await u.getIdTokenResult()).claims.admin; } catch { /* not admin */ }
    setIsAdmin(admin);
    setUser(u);
  }), []);

  if (user === undefined) return null;
  if (!user) return <SignIn title="Stats" />;

  const other = isAdmin && asked && asked !== user.uid ? asked : null;
  return (
    <main className="container">
      <Nav active="/stats" />
      {/* Keyed by whose page it is, so switching between users (or back
          to your own) starts clean instead of showing the last one's
          numbers for a moment. */}
      <StatsFor key={other || user.uid} uid={other || user.uid} other={!!other} />
    </main>
  );
}

function StatsFor({ uid, other }) {
  const [data, setData] = useState(undefined);   // undefined = loading, null = none yet
  const [who, setWho] = useState("");
  const [health, setHealth] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const tried = useRef(false);

  useEffect(() => onSnapshot(doc(db, "users", uid, "stats", "insights"),
    (snap) => setData(snap.exists() ? snap.data() : null),
    () => setData(null)), [uid]);

  // Whose page an admin is looking at.
  useEffect(() => {
    if (!other) return;
    getDoc(doc(db, "users", uid))
      .then((s) => {
        const d = s.data() || {};
        setWho([d.name, d.email && `(${d.email})`].filter(Boolean).join(" ") || uid);
      })
      .catch(() => setWho(uid));
  }, [uid, other]);

  // The engine's own status. Spend (health/llm*) is admin-only, so that
  // read is denied for everyone else and simply comes back empty.
  useEffect(() => {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const read = (id) => getDoc(doc(db, "health", id))
      .then((s) => (s.exists() ? s.data() : null)).catch(() => null);
    Promise.all([read("crawl"), read(`llm_${day}`), read("errors")])
      .then(([crawl, llm, errors]) => setHealth({ crawl, llm, errors }));
  }, []);

  const refresh = useCallback(async (force) => {
    setBusy(true);
    setError("");
    try {
      const call = httpsCallable(functions, "refresh_stats", { timeout: 300_000 });
      const res = await call(other ? { force, uid } : { force });
      // "building" is not an error: someone else's request is already
      // doing it, and the page shows that build's progress.
      if (force && res.data?.refreshed === false && !res.data?.building) {
        setError("These were rebuilt a few minutes ago. Try again shortly.");
      }
    } catch (e) {
      setError(`Could not rebuild these stats: ${e.message}`);
    } finally {
      setBusy(false);
    }
  }, [uid, other]);

  // Once per visit: build them if there are none, or they have gone stale.
  // The ref keeps a failed call from being retried in a loop.
  useEffect(() => {
    if (data === undefined || tried.current) return;
    if (buildInFlight(data)) return;      // already under way elsewhere
    const at = data?.computedAt?.seconds ? data.computedAt.seconds * 1000 : 0;
    if (!data || data.version !== VERSION || Date.now() - at > TTL_MS) {
      tried.current = true;
      refresh(false);
    }
  }, [data, refresh]);

  return (
    <StatsView data={data} health={health} loading={data === undefined}
               busy={busy} error={error} onRefresh={() => refresh(true)}
               viewing={other ? (who || "another user") : null} />
  );
}
