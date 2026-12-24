"""The questions the model is never shown.

answer_form_fields() lets the extension ask the engine about form labels
no rule could match. Demographic, legal and consent questions are
dropped before the model sees them: those answers already travel a
verified path from the profile (fill.js matches them by category with
polarity checks), and a consent is the applicant's to give. A model must
never be the thing that produces one.

The regex is lifted from functions/main.py; importing that module needs
firebase_functions, which the suite deliberately does not install.
"""
import re

import pytest

NEVER_ANSWER = re.compile(
    r"veteran|disab|gender|\brace\b|ethnic|hispanic|latino|citizen"
    r"|sponsor|visa|clearance|criminal|convict|felony"
    r"|i (?:agree|consent|certify|acknowledge)|terms and conditions"
    r"|privacy policy|e-?verify|drug (?:test|screen)", re.I)


@pytest.mark.parametrize("label", [
    "Are you a protected veteran?",
    "Do you have a disability?",
    "What is your gender?",
    "Race / Ethnicity",
    "Are you Hispanic or Latino?",
    "Are you a US citizen?",
    "Will you require visa sponsorship?",
    "Do you hold an active security clearance?",
    "Have you been convicted of a felony?",
    "I agree to the terms and conditions",
    "I certify that the above is true and complete",
    "Do you consent to a drug screen?",
    "I acknowledge the privacy policy",
])
def test_these_never_reach_the_model(label):
    assert NEVER_ANSWER.search(label)


@pytest.mark.parametrize("label", [
    "Relevant certifications & licensure",
    "Language Proficiencies",
    "Why do you want to work here?",
    "Where do you currently reside and plan to work from?",
    "How many years of Python experience do you have?",
    "What is your notice period?",
    "Describe a project you are proud of",
])
def test_ordinary_questions_still_get_through(label):
    assert not NEVER_ANSWER.search(label)


def test_the_regex_matches_the_one_in_main():
    """If main.py's pattern is edited, this test should be updated with
    it — otherwise the suite is guarding a copy that no longer runs."""
    from pathlib import Path
    src = Path(__file__).resolve().parent.parent / "functions" / "main.py"
    text = src.read_text()
    assert "_NEVER_ANSWER = re.compile(" in text
    for fragment in ("veteran|disab|gender", "i (?:agree|consent|certify",
                     "e-?verify|drug (?:test|screen)"):
        assert fragment in text, f"main.py no longer contains {fragment!r}"
