"""The Stats page's numbers, and the rule that the coach cannot add to them.

user_stats.compute() is arithmetic over a user's applications. coach.py
lets a model read the result and write advice, on two conditions tested
here: it may not quote a figure that is not in the metrics, and gap
themes are counted by distinct job from its grouping, never by its own
arithmetic.
"""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "functions"))

import coach  # noqa: E402
import user_stats  # noqa: E402

NOW = datetime(2026, 12, 28, 12, 0, tzinfo=timezone.utc)   # a Monday
BAR = 70


def ago(days=0, hours=0):
    return NOW - timedelta(days=days, hours=hours)


def iso(days=0, hours=0):
    return ago(days, hours).isoformat().replace("+00:00", "Z")


def app(id, state, score=None, *, history=(), transitions=(), **extra):
    """history: engine-written, ISO strings. transitions: later changes,
    stored as timestamps. The real documents carry both."""
    doc = {"id": id, "state": state,
           "state_history": [{"state": s, "ts": t} for s, t in history],
           "stateHistory": [{"state": s, "ts": t, "note": n} for s, t, n in transitions]}
    if score is not None:
        doc["match"] = {"score": score, **extra.pop("match", {})}
    return {**doc, **extra}


def gate_rejected(id, score, days=3, **kw):
    return app(id, "rejected", score,
               history=[("discovered", iso(days)), ("rejected", iso(days))], **kw)


def test_empty_history_does_not_crash():
    m, private = user_stats.compute([], None, BAR, NOW)
    assert m["totals"]["scored"] == 0
    assert m["totals"]["apply_rate_pct"] is None
    assert private["gap_topics"] == []
    assert user_stats.rules_advice(m) == []
    assert "No jobs" in user_stats.rules_headline(m)


def test_a_gate_rejection_is_not_a_skip():
    """Both end in state 'rejected'. Only one was the user's decision."""
    apps = [
        gate_rejected("g1", 40),
        app("s1", "rejected", 75,
            history=[("discovered", iso(5)), ("matched", iso(5))],
            transitions=[("rejected", ago(4), "skipped: Wrong location")],
            rejection_reason="Wrong location"),
    ]
    m, _ = user_stats.compute(apps, None, BAR, NOW)
    assert m["totals"]["skipped"] == 1
    assert m["totals"]["reached_queue"] == 1
    assert m["skips"] == [{"reason": "Wrong location", "jobs": 1, "pct": 100}]


def test_near_misses_count_only_jobs_the_gate_turned_away():
    apps = [
        gate_rejected("a", 69), gate_rejected("b", 65), gate_rejected("c", 60),
        gate_rejected("d", 59),                       # 11 under: not a near miss
        # scored under the bar but added by hand: already in the queue, so a
        # lower bar would not have "added" it
        app("e", "matched", 62, user_added=True, queuedAt=ago(1)),
    ]
    m, _ = user_stats.compute(apps, None, BAR, NOW)
    assert m["scores"]["near_miss"] == 3
    assert m["scores"]["lower_bar"] == [{"bar": 65, "adds": 2}, {"bar": 60, "adds": 3}]
    assert sum(m["scores"]["bins"]) == 5


def test_applied_and_time_to_apply():
    apps = [
        app("x", "submitted", 82,
            history=[("discovered", iso(10)), ("matched", iso(10))],
            transitions=[("approved", ago(9), ""), ("submitted", ago(6), "finished manually")]),
        app("y", "submitted", 90, queuedAt=ago(3),
            transitions=[("submitted", ago(1), "finished manually")]),
    ]
    m, _ = user_stats.compute(apps, None, BAR, NOW)
    assert m["totals"]["applied"] == 2
    assert m["pace"]["applied_7d"] == 2
    assert m["pace"]["median_days_to_apply"] == 3.0     # 4 days and 2 days
    assert m["scores"]["avg_applied"] == 86


def test_unskipping_an_old_job_does_not_date_it_as_new():
    old = app("o", "matched", 77,
              history=[("discovered", iso(40)), ("matched", iso(40))],
              transitions=[("rejected", ago(30), "skipped from matches"),
                           ("matched", ago(0, 2), "un-skipped from Done")])
    m, _ = user_stats.compute([old], None, BAR, NOW)
    assert m["pace"]["queued_7d"] == 0
    assert m["waiting"]["stale"] == 1          # it has been around for 40 days
    assert m["waiting"]["oldest_days"] == 40


def test_waiting_lanes_and_staleness_tone():
    apps = [app(f"w{i}", "matched", 80, queuedAt=ago(10)) for i in range(5)]
    apps += [app("r", "in_review", 80, queuedAt=ago(1)),
             app("n", "needs_human", 80, queuedAt=ago(2))]
    m, _ = user_stats.compute(apps, None, BAR, NOW)
    w = m["waiting"]
    assert (w["matches"], w["review"], w["ready"], w["total"]) == (5, 1, 1, 7)
    assert w["stale"] == 5 and w["tone"] == "fix"


def test_score_bands_show_what_the_user_actually_applies_to():
    decided = []
    for i in range(8):      # 70-79: skips all but one
        st = "submitted" if i == 0 else "rejected"
        decided.append(app(f"lo{i}", st, 72, queuedAt=ago(20),
                           transitions=[(st, ago(19), "skipped from matches")]))
    for i in range(4):      # 90+: applies to all
        decided.append(app(f"hi{i}", "submitted", 93, queuedAt=ago(20),
                           transitions=[("submitted", ago(19), "")]))
    m, _ = user_stats.compute(decided, None, BAR, NOW)
    bands = {b["label"]: b for b in m["scores"]["bands"]}
    assert bands["70\u201379"] == {"label": "70\u201379", "applied": 1, "decided": 8, "pct": 12}
    assert bands["90+"]["pct"] == 100
    titles = [r["title"] for r in user_stats.rules_advice(m)]
    assert "Your score bar may be too low" in titles


def test_weekly_buckets_start_on_monday():
    apps = [app("t", "submitted", 80, queuedAt=ago(0, 3),          # this week
                transitions=[("submitted", ago(0, 1), "")]),
            app("l", "matched", 80, queuedAt=ago(1, 1))]           # last week (Sunday)
    m, _ = user_stats.compute(apps, None, BAR, NOW)
    assert len(m["weekly"]) == user_stats.WEEKS
    assert m["weekly"][-1] == {"week": "2026-12-28", "queued": 1, "applied": 1}
    assert m["weekly"][-2] == {"week": "2026-12-21", "queued": 1, "applied": 0}


def test_weakest_rubric_dimension_is_the_only_one_flagged():
    apps = [gate_rejected(f"r{i}", 62, match={"rubric": {
        "skills": 8, "seniority": 7, "domain": 4, "logistics": 9}}) for i in range(12)]
    m, _ = user_stats.compute(apps, None, BAR, NOW)
    tones = {d["key"]: d["tone"] for d in m["rubric"]["dims"]}
    assert m["rubric"]["weakest"] == "domain" and m["rubric"]["basis"] == "reach"
    assert tones == {"skills": "none", "seniority": "none",
                     "domain": "fix", "logistics": "none"}


def test_engine_funnel_passes_through():
    m, _ = user_stats.compute([], {"seen": 25335, "prefiltered": 20922,
                                   "scored": 4239, "matched": 125}, BAR, NOW)
    e = m["engine"]
    assert (e["seen"], e["filtered_out"], e["passed_filter"]) == (25335, 20922, 4413)
    assert (e["scored"], e["matched"], e["cleared_bar_pct"]) == (4239, 125, 3)


# --- gap topics and the coach ------------------------------------------------

def flagged(id, score, *flags):
    return gate_rejected(id, score, match={"red_flags": [
        f if isinstance(f, str) else {"topic": f[0], "detail": f[1],
                                      "severity": f[2] if len(f) > 2 else "concern"}
        for f in flags]})


def gap_fixture():
    return [
        flagged("j1", 66, ("LMS admin", "No LMS administration shown.")),
        flagged("j2", 64, ("LMS Admin", "Posting wants Canvas admin."),
                ("Canvas experience", "No Canvas listed.")),
        flagged("j3", 61, ("Canvas experience", "No Canvas listed.")),
        flagged("j4", 60, "No people management experience on the resume"),  # legacy string
        flagged("j5", 30, ("Unrelated", "Wrong field entirely.")),          # out of reach
    ]


def test_gap_topics_merge_case_and_ignore_jobs_out_of_reach():
    m, private = user_stats.compute(gap_fixture(), None, BAR, NOW)
    topics = {t["topic"].lower(): t["jobs"] for t in private["gap_topics"]}
    assert topics["lms admin"] == 2            # "LMS admin" and "LMS Admin"
    assert topics["canvas experience"] == 2
    assert "unrelated" not in topics           # scored 30: not within reach
    assert m["gaps"]["jobs_considered"] == 4
    assert any(t["topic"].startswith("No people management") for t in private["gap_topics"])


def test_a_theme_counts_distinct_jobs_not_the_sum_of_its_topics():
    """j2 raised both topics. Merged into one theme it is one job: the
    theme covers j1, j2, j3 = 3 jobs, not 2 + 2 = 4."""
    m, private = user_stats.compute(gap_fixture(), None, BAR, NOW)
    ids = {t["topic"].lower(): t["id"] for t in private["gap_topics"]}
    coaching = coach.Coaching(headline="x", gap_themes=[coach.GapTheme(
        label="LMS administration",
        topic_ids=[ids["lms admin"], ids["canvas experience"], 999, ids["lms admin"]])])
    themes = coach._themes(coaching, private)
    assert themes == [{"label": "LMS administration", "jobs": 3, "advice": ""}]


def test_a_topic_cannot_be_counted_in_two_themes():
    m, private = user_stats.compute(gap_fixture(), None, BAR, NOW)
    ids = {t["topic"].lower(): t["id"] for t in private["gap_topics"]}
    coaching = coach.Coaching(headline="x", gap_themes=[
        coach.GapTheme(label="LMS", topic_ids=[ids["lms admin"]]),
        coach.GapTheme(label="LMS again", topic_ids=[ids["lms admin"]]),
    ])
    assert [t["label"] for t in coach._themes(coaching, private)] == ["LMS"]


@pytest.mark.parametrize("text,ok", [
    ("12 of your 30 skips (40%) were Wrong location.", True),
    ("You skipped 13 jobs for location.", False),              # 13 is nowhere
    ("Roughly 45% of skips.", False),                          # invented percentage
    ("Jobs scoring 70\u201379 rarely get an application.", True),
    ("Employers ask for K-12 and 3D experience.", True),       # names, not figures
    ("Nothing in the last 7 days.", True),
    ("No numbers at all here.", True),
])
def test_the_coach_may_only_quote_numbers_that_are_in_the_metrics(text, ok):
    metrics = {"bar": 70, "skips": [{"reason": "Wrong location", "jobs": 12, "pct": 40}],
               "totals": {"skipped": 30}, "waiting": {"stale_days": 7},
               "scores": {"bands": [{"label": "70\u201379"}]}}
    assert coach._numbers_ok(text, coach._allowed_numbers(metrics)) is ok


def _metrics():
    apps = gap_fixture() + [app(f"w{i}", "matched", 80, queuedAt=ago(10)) for i in range(6)]
    return user_stats.compute(apps, None, BAR, NOW)


def test_advice_falls_back_to_rules_when_the_model_is_unavailable(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("provider down")
    monkeypatch.setattr(coach, "generate_structured", boom)
    m, private = _metrics()
    out = coach.advise(m, private, {})
    assert out["source"] == "rules"
    assert out["recommendations"] == user_stats.rules_advice(m)
    assert out["recommendations"][0]["title"] == "Jobs are going stale in your queue"


def test_a_recommendation_with_an_invented_number_is_dropped(monkeypatch):
    m, private = _metrics()
    good = coach.Recommendation(
        tone="fix", title="Clear the backlog",
        evidence="6 jobs have waited more than 7 days.", action="Apply or skip.",
        link="queue")
    invented = coach.Recommendation(
        tone="improve", title="Lower your bar",
        evidence="A lower bar would add 41 jobs.", action="Change it in Settings.")
    monkeypatch.setattr(coach, "generate_structured", lambda *a, **k: coach.Coaching(
        headline="6 jobs are waiting.", recommendations=[invented, good]))
    out = coach.advise(m, private, {})
    assert out["source"] == "ai"
    assert [r["title"] for r in out["recommendations"]] == ["Clear the backlog"]


def test_if_nothing_the_model_said_survives_the_page_says_rules(monkeypatch):
    m, private = _metrics()
    invented = coach.Recommendation(
        tone="fix", title="x", evidence="You have 999 jobs waiting.", action="y")
    monkeypatch.setattr(coach, "generate_structured", lambda *a, **k: coach.Coaching(
        headline="999 jobs.", recommendations=[invented]))
    out = coach.advise(m, private, {})
    assert out["source"] == "rules"
    assert out["headline"] == user_stats.rules_headline(m)
