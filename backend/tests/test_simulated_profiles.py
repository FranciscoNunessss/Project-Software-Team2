"""Simulated profiles that react to the Educator (KR2.2).

KR2.2: "For at least two simulated profiles, the user's own choice matches the recommended
tier more often over time." Each profile is a closed loop through the real API:

1. the simulated user keeps a habit (over- or under-provisioning) for every task;
2. after each choice it reads My progress (``/api/progress/dashboard``), which shows the same
   verdict the Educator receives;
3. only once its own habit shows as "detected" does it follow the advice and confirm the
   recommended model from then on.

The KR counts a profile when its agreement (My progress, ``/api/progress``) is higher at the
end than when the advice arrived. If the rule never detects the habit, the profile never
changes and the test fails, so a pass depends on the product, not on the script. The control
profile already follows the recommendations: it must never be told about a pattern.

These are simulations, not real users: they show that the Educator's verdict is reached and
that My progress reports the improvement, not that people change their behaviour.
"""

from dataclasses import dataclass

import pytest
from app.main import create_app
from app.providers import Settings
from test_usage_histories import account, choose

TASKS = 24


@dataclass(frozen=True)
class Profile:
    name: str
    habit: str  # "over", "under" or "match"
    pattern: str | None  # the usage pattern the habit should trigger


PROFILES = [
    Profile("profile_over_provisioner", "over", "over_provisioning"),
    Profile("profile_under_provisioner", "under", "under_provisioning"),
]
CONTROL = Profile("control_profile_follows_recommendation", "match", None)


def detected(client, pattern):
    patterns = client.get("/api/progress/dashboard").json()["patterns"]
    return patterns[pattern]["status"] == "detected"


def agreement(client):
    return client.get("/api/progress").json()["agreement"]


@pytest.mark.parametrize("profile", PROFILES, ids=lambda p: p.name)
def test_a_profile_follows_the_advice_once_its_pattern_is_detected(profile):
    app = create_app(Settings(_env_file=None))
    client = account(app, email=f"{profile.name}@example.com")

    advised_at = None
    for task in range(TASKS):
        kind = profile.habit if advised_at is None else "match"
        choose(app, client, kind)
        if advised_at is None and detected(client, profile.pattern):
            advised_at = (task + 1, agreement(client))

    assert advised_at is not None, f"My progress never showed {profile.pattern} in {TASKS} tasks"
    tasks_before_advice, agreement_at_advice = advised_at
    assert tasks_before_advice < TASKS, "the advice came too late to change anything"
    final = agreement(client)
    assert final > agreement_at_advice, (
        f"agreement did not rise after the advice ({agreement_at_advice} -> {final})"
    )
    # Following the advice for long enough clears the pattern again.
    assert not detected(client, profile.pattern)


def test_a_profile_that_already_follows_the_recommendation_is_never_told_about_a_pattern():
    app = create_app(Settings(_env_file=None))
    client = account(app, email=f"{CONTROL.name}@example.com")
    for _ in range(TASKS):
        choose(app, client, CONTROL.habit)
        assert not detected(client, "over_provisioning")
        assert not detected(client, "under_provisioning")
    assert agreement(client) == 100
