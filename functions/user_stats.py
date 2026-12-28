"""What one user's history says, as numbers.

Reads the user's applications and turns them into the figures the Stats
page draws: where jobs drop out, how close the near-misses are, which
part of the rubric holds scores down, what gets skipped and why, and
how fast applications go out.

Everything here is arithmetic over stored facts. No model is involved,
so every number on the page can be traced to a document. The model's
part (coach.py) is to READ these numbers and say what to do about them;
it is never the source of one.

Dependency-free on purpose, like letter_guard and posting_text: tests
import this without firebase or pydantic.
"""
from __future__ import annotations

import re
import statistics
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

VERSION = 1

NEAR = 10        # a "near miss" scored within this many points under the bar
REACH = 15       # "within reach": at or above (bar - REACH)
STALE_DAYS = 7   # a job waiting longer than this is going stale
WEEKS = 8        # weeks of history in the activity chart
BIN = 5          # width of one score-histogram column
MAX_TOPICS = 60  # gap topics handed to the coach for grouping

RUBRIC = ("skills", "seniority", "domain", "logistics")

# Lanes of the queue a job can be waiting in, by state.
LANES = {
    "matched": "matches", "drafted": "matches",
    "in_review": "review",
    "approved": "ready", "needs_human": "ready",
    "queued": "ready", "submitting": "ready",
}

# A job the user un-skips or retries is back in Matches without being new.
_NOT_NEW = re.compile(r"^(un-skipped|retry drafting)", re.I)
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def _dt(v: Any) -> Optional[datetime]:
    """Firestore timestamps arrive as datetimes; the engine's own history
    is stored as ISO strings. Both come through here."""
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    if isinstance(v, str):
        try:
            d = datetime.fromisoformat(v.replace("Z", "+00:00"))
        except ValueError:
            return None
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    return None


def _events(app: dict) -> list[tuple[str, Optional[datetime], str]]:
    """Every state change, oldest first. The engine writes state_history at
    creation and stateHistory on each transition; a full history is both."""
    out = []
    for key in ("state_history", "stateHistory"):
        for e in app.get(key) or []:
            if isinstance(e, dict) and e.get("state"):
                out.append((str(e["state"]), _dt(e.get("ts")), e.get("note") or ""))
    out.sort(key=lambda e: e[1] or _EPOCH)
    return out


def _entered_queue(app: dict, events: list) -> Optional[datetime]:
    """When the job entered the user's queue: the engine's stamp, or for
    applications older than the stamp, the latest 'matched' that was not
    the user putting an old job back."""
    stamped = _dt(app.get("queuedAt"))
    if stamped:
        return stamped
    times = [t for s, t, note in events
             if s == "matched" and t and not _NOT_NEW.match(note)]
    return max(times) if times else None


def _skip_reason(app: dict, events: list) -> str:
    reason = (app.get("rejection_reason") or "").strip()
    if reason:
        return reason
    note = next((n for s, _, n in reversed(events) if s == "rejected"), "")
    if note.lower().startswith("skipped:"):
        return note.split(":", 1)[1].strip() or "No reason given"
    if "review" in note:
        return "Rejected after reading the letter"
    if "needs_human" in note:
        return "Abandoned at the form"
    return "No reason given"


def _pct(part: int, whole: int) -> Optional[int]:
    return round(100 * part / whole) if whole else None


def _topic_key(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9+#/ ]", " ", text.lower())).strip()


def _flags(match: dict) -> list[tuple[str, str, bool]]:
    """(topic, detail, is_blocker) per red flag. Documents from before
    2026-07 stored a flag as one plain string; its first words stand in
    for the topic."""
    out = []
    for f in match.get("red_flags") or []:
        if isinstance(f, str):
            detail, topic, blocker = f, "", False
        elif isinstance(f, dict):
            detail = f.get("detail") or ""
            topic = f.get("topic") or ""
            blocker = f.get("severity") == "blocker"
        else:
            continue
        topic = topic.strip() or " ".join(detail.split()[:5])
        if topic:
            out.append((topic, detail.strip(), blocker))
    return out


def compute(apps: list[dict], funnel: Optional[dict], bar: int,
            now: datetime) -> tuple[dict, dict]:
    """(metrics, private).

    metrics is what gets stored and drawn. private holds what the coach
    needs to count honestly but the page does not: for each gap topic,
    the set of jobs that raised it, so that topics merged into one theme
    are counted by distinct job and not added up twice.
    """
    funnel = funnel or {}
    week0 = (now - timedelta(days=now.weekday())).replace(
        hour=0, minute=0, second=0, microsecond=0)
    week_starts = [week0 - timedelta(weeks=i) for i in range(WEEKS - 1, -1, -1)]
    weekly = [{"week": w.date().isoformat(), "queued": 0, "applied": 0}
              for w in week_starts]

    def week_index(t: Optional[datetime]) -> Optional[int]:
        if not t or t < week_starts[0] or t > now:
            return None
        return min(int((t - week_starts[0]).days // 7), WEEKS - 1)

    bins = [0] * (100 // BIN)
    totals = Counter()
    lanes = Counter()
    skips = Counter()
    bands: dict[int, Counter] = defaultdict(Counter)
    by_source = {"engine": Counter(), "added": Counter()}
    scores_applied, scores_skipped = [], []
    days_to_apply = []
    waiting_ages = []
    rubric_reach = {d: [] for d in RUBRIC}
    rubric_all = {d: [] for d in RUBRIC}
    topic_jobs: dict[str, set] = defaultdict(set)
    topic_blockers: Counter = Counter()
    topic_names: dict[str, Counter] = defaultdict(Counter)
    topic_example: dict[str, str] = {}
    letters = Counter()
    near_miss = 0
    lower = Counter()
    reach_jobs = 0
    d7, d14 = now - timedelta(days=7), now - timedelta(days=14)
    pace = Counter()

    for app in apps:
        state = app.get("state")
        events = _events(app)
        entered = _entered_queue(app, events)
        match = app.get("match") if isinstance(app.get("match"), dict) else {}
        score = match.get("score")
        score = score if isinstance(score, (int, float)) else None
        reached = entered is not None or state not in (None, "discovered", "rejected")
        applied = state == "submitted"
        skipped = state == "rejected" and reached
        lane = LANES.get(state)
        source = by_source["added" if app.get("user_added") else "engine"]

        if score is not None:
            totals["scored"] += 1
            bins[min(int(score) // BIN, len(bins) - 1)] += 1
            if not reached and score < bar:
                # Turned away by the gate. How many a lower bar would let in.
                for step in (5, 10):
                    if score >= bar - step:
                        lower[step] += 1
                if score >= bar - NEAR:
                    near_miss += 1

        if reached:
            totals["reached"] += 1
            source["queue"] += 1
            i = week_index(entered)
            if i is not None:
                weekly[i]["queued"] += 1
            if entered and entered >= d7:
                pace["queued_7d"] += 1

        if applied:
            totals["applied"] += 1
            source["applied"] += 1
            sent = next((t for s, t, _ in reversed(events)
                         if s == "submitted" and t), None) or _dt(app.get("updatedAt"))
            i = week_index(sent)
            if i is not None:
                weekly[i]["applied"] += 1
            if sent and sent >= d7:
                pace["applied_7d"] += 1
            elif sent and sent >= d14:
                pace["applied_prev_7d"] += 1
            if sent and entered and sent >= entered:
                days_to_apply.append((sent - entered).total_seconds() / 86400)
            if score is not None:
                scores_applied.append(score)
        elif skipped:
            totals["skipped"] += 1
            source["skipped"] += 1
            skips[_skip_reason(app, events)] += 1
            if score is not None:
                scores_skipped.append(score)
        elif lane:
            totals["waiting"] += 1
            lanes[lane] += 1
            since = entered or _dt(app.get("updatedAt"))
            if since:
                waiting_ages.append((now - since).total_seconds() / 86400)
        elif state == "failed":
            totals["failed"] += 1

        # Do the scores predict what this person actually applies to?
        if (applied or skipped) and score is not None:
            band = int(max(-1, min((score - bar) // 10, 2)))
            bands[band]["applied" if applied else "skipped"] += 1

        rubric = match.get("rubric") if isinstance(match.get("rubric"), dict) else {}
        in_reach = score is not None and score >= bar - REACH
        for d in RUBRIC:
            if isinstance(rubric.get(d), (int, float)):
                rubric_all[d].append(rubric[d])
                if in_reach:
                    rubric_reach[d].append(rubric[d])

        if in_reach:
            reach_jobs += 1
            for topic, detail, blocker in _flags(match):
                key = _topic_key(topic)
                if not key:
                    continue
                topic_jobs[key].add(app.get("id"))
                topic_names[key][topic] += 1
                topic_example.setdefault(key, detail[:160])
                if blocker:
                    topic_blockers[key] += 1

        letter = app.get("letter") if isinstance(app.get("letter"), dict) else None
        if letter:
            letters["written"] += 1
            if letter.get("critique_passed"):
                letters["passed"] += 1
            if (letter.get("version") or 1) > 1:
                letters["rewritten"] += 1

    # --- rubric: what holds scores down among jobs that are within reach ---
    use_reach = min(len(v) for v in rubric_reach.values()) >= 10
    source_r = rubric_reach if use_reach else rubric_all
    dims = [{"key": d, "avg": round(statistics.fmean(source_r[d]), 1),
             "n": len(source_r[d])} for d in RUBRIC if source_r[d]]
    weakest = min(dims, key=lambda d: d["avg"])["key"] if dims else None
    for d in dims:
        # Ratings are 0-10. Under 5 the dimension is failing more often than
        # not; under 7 it is the thing costing points. Only the weakest one
        # is flagged, so the page points at one thing.
        d["tone"] = ("fix" if d["avg"] < 5 else "improve" if d["avg"] < 7
                     else "keep") if d["key"] == weakest else "none"

    # --- gap topics, most common first, for the coach to group ---
    ranked = sorted(topic_jobs, key=lambda k: (-len(topic_jobs[k]), k))[:MAX_TOPICS]
    gap_topics = [{"id": i, "topic": topic_names[k].most_common(1)[0][0],
                   "jobs": len(topic_jobs[k]), "blockers": topic_blockers[k],
                   "example": topic_example.get(k, "")}
                  for i, k in enumerate(ranked)]

    decided = totals["applied"] + totals["skipped"]
    stale = sum(1 for a in waiting_ages if a > STALE_DAYS)
    band_rows = []
    for b in (-1, 0, 1, 2):
        c = bands.get(b)
        if not c:
            continue
        lo = bar + 10 * b
        label = (f"Under {bar}" if b < 0 else
                 f"{lo}\u2013{min(lo + 9, 100)}" if b < 2 else f"{lo}+")
        n = c["applied"] + c["skipped"]
        band_rows.append({"label": label, "applied": c["applied"], "decided": n,
                          "pct": _pct(c["applied"], n)})

    seen = int(funnel.get("seen") or 0)
    prefiltered = int(funnel.get("prefiltered") or 0)
    f_scored = int(funnel.get("scored") or 0)
    f_matched = int(funnel.get("matched") or 0)
    skip_rows = [{"reason": r, "jobs": n, "pct": _pct(n, totals["skipped"])}
                 for r, n in skips.most_common()]

    metrics = {
        "bar": bar,
        "totals": {
            "scored": totals["scored"], "reached_queue": totals["reached"],
            "applied": totals["applied"], "skipped": totals["skipped"],
            "waiting": totals["waiting"], "failed": totals["failed"],
            "decided": decided, "apply_rate_pct": _pct(totals["applied"], decided),
            "applied_of_queue_pct": _pct(totals["applied"], totals["reached"]),
        },
        "engine": {
            "seen": seen, "filtered_out": prefiltered,
            "passed_filter": max(seen - prefiltered, 0),
            "passed_filter_pct": _pct(max(seen - prefiltered, 0), seen),
            "scored": f_scored, "matched": f_matched,
            "cleared_bar_pct": _pct(f_matched, f_scored),
        },
        "scores": {
            "bin": BIN, "bins": bins, "near_miss": near_miss, "near_points": NEAR,
            "lower_bar": [{"bar": bar - s, "adds": lower[s]} for s in (5, 10)
                          if bar - s > 0],
            "avg_applied": round(statistics.fmean(scores_applied)) if scores_applied else None,
            "avg_skipped": round(statistics.fmean(scores_skipped)) if scores_skipped else None,
            "bands": band_rows,
        },
        "rubric": {"dims": dims, "weakest": weakest,
                   "basis": "reach" if use_reach else "all",
                   "reach_points": REACH},
        "gaps": {"jobs_considered": reach_jobs, "topics": len(topic_jobs)},
        "skips": skip_rows,
        "waiting": {
            "total": totals["waiting"], "matches": lanes["matches"],
            "review": lanes["review"], "ready": lanes["ready"],
            "stale": stale, "stale_days": STALE_DAYS,
            "oldest_days": round(max(waiting_ages)) if waiting_ages else 0,
            "tone": "fix" if stale >= 5 else "improve" if stale else "none",
        },
        "pace": {
            "applied_7d": pace["applied_7d"],
            "applied_prev_7d": pace["applied_prev_7d"],
            "queued_7d": pace["queued_7d"],
            "median_days_to_apply": (round(statistics.median(days_to_apply), 1)
                                     if days_to_apply else None),
            "timed": len(days_to_apply),
        },
        "weekly": weekly,
        "sources": {k: {"queue": v["queue"], "applied": v["applied"],
                        "skipped": v["skipped"],
                        "apply_rate_pct": _pct(v["applied"], v["applied"] + v["skipped"])}
                    for k, v in by_source.items()},
        "letters": {"written": letters["written"], "passed": letters["passed"],
                    "rewritten": letters["rewritten"],
                    "passed_pct": _pct(letters["passed"], letters["written"])},
    }
    private = {"gap_topics": gap_topics,
               "topic_jobs": [topic_jobs[k] for k in ranked]}
    return metrics, private


# ---------------------------------------------------------------------------
# Advice without a model. Used when the coach is unavailable or its output
# fails the number check, and as the floor it has to beat. Each rule states
# a fact from the metrics and one thing to do about it.
# ---------------------------------------------------------------------------

_DIM_ADVICE = {
    "skills": ("Skills are costing you the most points",
               "If you have skills these postings ask for that your profile "
               "does not list, add them on the Profile page.", "profile"),
    "seniority": ("The level of these roles is the weak spot",
                  "Check the job titles in Settings target your actual level, "
                  "not one above or below it.", "settings"),
    "domain": ("Many of these jobs are in a different field",
               "Tighten the job titles in Settings so the engine stops pulling "
               "in roles outside your field.", "settings"),
    "logistics": ("Location or work mode is the weak spot",
                  "Set your places and work mode in Settings so these stop "
                  "being scored.", "settings"),
}

_SKIP_ADVICE = {
    "Wrong location": ("Set your places in Settings so the engine filters "
                       "these out before they reach you.", "settings"),
    "Too senior": ("Add titles at your level in Settings, and remove any "
                   "that sit above it.", "settings"),
    "Wrong field": ("Narrow the job titles in Settings to your field.", "settings"),
    "Salary too low": ("Set your salary target on the Profile page so the "
                       "score can account for it.", "profile"),
    "Not this company": ("Add companies you will not apply to under excluded "
                         "companies in Settings.", "settings"),
}


def rules_advice(m: dict) -> list[dict]:
    out = []
    w, t, s, p = m["waiting"], m["totals"], m["scores"], m["pace"]

    if w["stale"]:
        out.append({
            "tone": w["tone"], "link": "queue",
            "title": "Jobs are going stale in your queue",
            "evidence": (f"{w['stale']} of the {w['total']} jobs waiting on you "
                         f"have been there more than {w['stale_days']} days."),
            "action": "Work through the oldest first: apply or skip. Postings close.",
        })

    if m["skips"] and t["skipped"] >= 5:
        top = m["skips"][0]
        if top["pct"] and top["pct"] >= 40 and top["reason"] in _SKIP_ADVICE:
            action, link = _SKIP_ADVICE[top["reason"]]
            out.append({
                "tone": "improve", "link": link,
                "title": f"You keep skipping for one reason: {top['reason'].lower()}",
                "evidence": (f"{top['jobs']} of your {t['skipped']} skips "
                             f"({top['pct']}%) were \"{top['reason']}\"."),
                "action": action,
            })

    low_band = next((b for b in s["bands"] if not b["label"].startswith("Under")), None)
    if low_band and low_band["decided"] >= 8 and (low_band["pct"] or 0) <= 20:
        out.append({
            "tone": "improve", "link": "settings",
            "title": "Your score bar may be too low",
            "evidence": (f"You applied to {low_band['applied']} of the "
                         f"{low_band['decided']} jobs you decided on that scored "
                         f"{low_band['label']}."),
            "action": "Raise the bar in Settings so fewer of these reach you.",
        })
    elif s["near_miss"] >= 5 and w["total"] < 5:
        out.append({
            "tone": "improve", "link": "settings",
            "title": "There are near misses just under your bar",
            "evidence": (f"{s['near_miss']} jobs scored within {s['near_points']} "
                         f"points of your bar of {m['bar']} and were turned away."),
            "action": "Try a lower bar in Settings for a week and see if they are worth it.",
        })

    weak = next((d for d in m["rubric"]["dims"] if d["tone"] in ("fix", "improve")), None)
    if weak:
        title, action, link = _DIM_ADVICE[weak["key"]]
        out.append({
            "tone": weak["tone"], "link": link, "title": title,
            "evidence": (f"Across {weak['n']} scored jobs, {weak['key']} "
                         f"averages {weak['avg']} out of 10, your lowest."),
            "action": action,
        })

    if p["applied_7d"] == 0 and w["total"]:
        out.append({
            "tone": "improve", "link": "queue",
            "title": "Nothing went out this week",
            "evidence": (f"0 applications in the last 7 days, with {w['total']} "
                         "jobs waiting on you."),
            "action": "Pick the highest-scoring job in Ready to apply and send it today.",
        })
    elif p["applied_7d"] and p["applied_7d"] >= p["applied_prev_7d"]:
        out.append({
            "tone": "keep", "link": "queue",
            "title": "Your pace is holding",
            "evidence": (f"{p['applied_7d']} applications in the last 7 days, "
                         f"against {p['applied_prev_7d']} the week before."),
            "action": "Keep the same rhythm.",
        })

    order = {"fix": 0, "improve": 1, "keep": 2}
    out.sort(key=lambda r: order[r["tone"]])
    return out[:3]


def rules_headline(m: dict) -> str:
    t = m["totals"]
    if not t["reached_queue"]:
        return "No jobs have reached your queue yet, so there is nothing to read into."
    if t["decided"] < 5:
        return ("Too few decisions so far to draw conclusions. These numbers "
                "sharpen as you apply and skip.")
    return (f"You have applied to {t['applied']} of the {t['decided']} jobs "
            f"you made a decision on.")
