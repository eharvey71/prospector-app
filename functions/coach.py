"""The coach: a model reads the user's numbers and says what to do.

user_stats.compute() produces the figures. This module asks a model two
things about them, in one call:

  1. Given these numbers, what are the few things this person should do
     next, most valuable first?
  2. Here are the gap topics employers raised, in the scorer's own loose
     words ("No LMS admin", "LMS experience", "Canvas/Brightspace").
     Which of them are the same thing?

The model never supplies a number. Every figure it quotes must already
be in the metrics, and a recommendation quoting one that is not is
dropped (see _numbers_ok). Themes are counted here, by distinct job,
from the model's grouping; its arithmetic is not used. If the call
fails, is over budget, or nothing it says survives the check, the page
falls back to the plain rules in user_stats. advise() never raises.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Literal

from pydantic import BaseModel, Field, field_validator

import user_stats
from llm import generate_structured

log = logging.getLogger(__name__)

MAX_RECS = 3
MAX_THEMES = 6


class Recommendation(BaseModel):
    tone: Literal["fix", "improve", "keep"] = Field(
        description=(
            "'fix': this is actively costing them applications, do it first. "
            "'improve': worth doing, not urgent. 'keep': something that is "
            "working and should not change. At most one 'keep'."
        ))
    title: str = Field(description="What to do or what is true, under 9 words, plain.")
    evidence: str = Field(
        description=(
            "ONE sentence stating the numbers from METRICS that justify this. "
            "Copy numbers exactly as they appear. Never calculate a new one."
        ))
    action: str = Field(
        description=(
            "ONE sentence: a concrete step they can take this week, naming "
            "where in the app when it applies (Settings, Profile, Queue)."
        ))
    link: Literal["settings", "profile", "queue", "none"] = Field(
        default="none", description="The page where the action is taken.")


class GapTheme(BaseModel):
    label: str = Field(description="2-5 plain words naming the gap, e.g. 'LMS administration'.")
    topic_ids: list[int] = Field(
        description="ids from GAP TOPICS that are this same gap. Each id in at most one theme.")
    advice: str = Field(
        default="",
        description=(
            "ONE sentence on what the candidate could do about it. If it can "
            "only be fixed by having the experience, say so plainly."
        ))


class Coaching(BaseModel):
    headline: str = Field(
        description=(
            "ONE sentence: the single most important thing these numbers say. "
            "If there is too little history to conclude anything, say that."
        ))
    recommendations: list[Recommendation] = Field(default_factory=list)
    gap_themes: list[GapTheme] = Field(default_factory=list)

    @field_validator("recommendations", "gap_themes", mode="before")
    @classmethod
    def _cap(cls, v: object) -> object:
        return v[:8] if isinstance(v, list) else v


SYSTEM = """You are a job-search coach reading one person's activity in \
Prospector, an app that finds job postings, scores each against their \
profile from 0 to 100, and helps them apply.

How the app works, so your advice names real controls:
- Settings: target job titles, places and work mode, the score bar \
(jobs scoring under it are turned away), excluded companies.
- Profile: skills, work history, salary target, writing samples.
- Queue: Matches (new jobs), Review (letter drafted), Ready to apply, Done.
- Each job is scored on four dimensions rated 0 to 10: skills, seniority, \
domain, logistics (location and work mode).

Rules:
- Every number you write must appear in METRICS. Copy it exactly. Do not \
add, subtract, average or estimate. If you cannot make the point with a \
number that is there, make it without one.
- The app does not know whether an application got a reply or an \
interview. Never claim or imply response rates or outcomes.
- Never suggest adding anything to a profile that is not true. Say "if \
you have it".
- No promises about results. No filler, no praise, no exclamation marks.
- Give at most 3 recommendations, the most valuable first. Fewer is \
better than padding. With little history, give one or none.
- Prefer the recommendation that removes the most wasted effort: a \
recurring skip reason that a setting would filter, a bar set where the \
person never applies, jobs left waiting until they close.
- Write to the person as "you". Plain words, short sentences.

For gap_themes: group the GAP TOPICS that describe the same missing \
thing. Leave out topics that are one-offs or are not about the \
candidate (for example a posting being vague). At most 6 themes, the \
ones raised by the most jobs."""

# A number standing on its own. "K-12" and "3D" are names, not figures.
_NUMBER = re.compile(r"(?<![A-Za-z\-\u2013])\d[\d,]*(?:\.\d+)?(?![A-Za-z])")


def _allowed_numbers(metrics: dict) -> set[float]:
    """Every figure the coach may quote: all numbers in the metrics, and
    the constants its definitions are written in."""
    found: set[float] = set()

    def walk(v: object) -> None:
        if isinstance(v, bool):
            return
        if isinstance(v, (int, float)):
            found.add(round(float(v), 1))
        elif isinstance(v, str):
            for tok in _NUMBER.findall(v):
                found.add(round(float(tok.replace(",", "")), 1))
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, (list, tuple)):
            for x in v:
                walk(x)

    walk(metrics)
    found.update(float(n) for n in (0, 1, 2, 3, 10, 24, 100))
    return found


def _numbers_ok(text: str, allowed: set[float]) -> bool:
    return all(round(float(tok.replace(",", "")), 1) in allowed
               for tok in _NUMBER.findall(text or ""))


def _themes(coaching: Coaching, private: dict) -> list[dict]:
    """Count each theme by the distinct jobs behind its topics. A job that
    raised two topics in one theme is one job, which is why the model's
    grouping is used and its counting is not."""
    topic_jobs = private["topic_jobs"]
    used: set[int] = set()
    out = []
    for theme in coaching.gap_themes:
        ids = [i for i in dict.fromkeys(theme.topic_ids)
               if 0 <= i < len(topic_jobs) and i not in used]
        if not ids or not theme.label.strip():
            continue
        used.update(ids)
        jobs = set().union(*(topic_jobs[i] for i in ids))
        out.append({"label": theme.label.strip()[:60], "jobs": len(jobs),
                    "advice": theme.advice.strip()[:240]})
    out.sort(key=lambda t: -t["jobs"])
    return out[:MAX_THEMES]


def _raw_themes(private: dict) -> list[dict]:
    """No model: the most common topics as the scorer worded them."""
    return [{"label": t["topic"], "jobs": t["jobs"], "advice": ""}
            for t in private["gap_topics"][:MAX_THEMES]]


def _prompt(metrics: dict, private: dict, profile: dict) -> str:
    prefs = profile.get("preferences") or {}
    about = {
        "target_titles": (prefs.get("titles") or [])[:12],
        "places": (prefs.get("locations") or [])[:8],
        "work_mode": prefs.get("work_mode"),
        "career_stage": profile.get("career_stage"),
        "skills_listed": (profile.get("skills") or [])[:40],
        "salary_target_set": bool(profile.get("salary_target")),
    }
    topics = "\n".join(
        f"{t['id']} | {t['topic']} | {t['jobs']} jobs | {t['example']}"
        for t in private["gap_topics"]) or "(none)"
    return (
        "METRICS (the only source of numbers):\n"
        + json.dumps(metrics, separators=(",", ":"))
        + "\n\nGlossary: bar = the score a job must reach to enter the queue. "
        "near_miss = jobs turned away within near_points of the bar. "
        "lower_bar.adds = jobs a lower bar would have let in. "
        "bands = of jobs the person decided on, how many they applied to, by "
        "score range. rubric.dims = average rating per dimension among jobs "
        "within reach of the bar. waiting.stale = jobs waiting longer than "
        "stale_days. sources.added = jobs the person added by URL themselves."
        "\n\nABOUT THE PERSON:\n" + json.dumps(about, separators=(",", ":"))
        + "\n\nGAP TOPICS (id | topic | jobs raising it | one example), from "
        f"{metrics['gaps']['jobs_considered']} jobs within reach of the bar:\n"
        + topics
    )


def advise(metrics: dict, private: dict, profile: dict) -> dict:
    """{'source': 'ai'|'rules', 'headline', 'recommendations', 'gap_themes'}."""
    rules = {
        "source": "rules",
        "headline": user_stats.rules_headline(metrics),
        "recommendations": user_stats.rules_advice(metrics),
        "gap_themes": _raw_themes(private),
        "themes_source": "rules",
    }
    if not metrics["totals"]["scored"]:
        return rules      # nothing to read; do not pay a model to say so
    try:
        coaching = generate_structured(
            _prompt(metrics, private, profile), Coaching,
            system=SYSTEM, max_tokens=1800, role="coach")
    except Exception as exc:
        log.warning("coach unavailable, using rules: %s: %s",
                    type(exc).__name__, exc)
        return rules

    allowed = _allowed_numbers(metrics)
    recs, keeps = [], 0
    for r in coaching.recommendations:
        if not (r.title.strip() and r.evidence.strip() and r.action.strip()):
            continue
        if not _numbers_ok(r.evidence, allowed) or not _numbers_ok(r.title, allowed):
            log.warning("coach quoted a number not in the metrics; dropped: %r",
                        r.evidence[:200])
            continue
        if r.tone == "keep":
            keeps += 1
            if keeps > 1:
                continue
        recs.append(r.model_dump())
        if len(recs) == MAX_RECS:
            break

    headline = coaching.headline.strip()
    themes = _themes(coaching, private)
    return {
        # 'ai' only if what is shown came from the model. A page labelled as
        # written by AI must not be showing the rules underneath.
        "source": "ai" if recs else "rules",
        "headline": (headline if headline and _numbers_ok(headline, allowed)
                     and recs else rules["headline"]),
        "recommendations": recs or rules["recommendations"],
        "gap_themes": themes or rules["gap_themes"],
        "themes_source": "ai" if themes else "rules",
    }
