"""The two kinds of promise. ONCE: something to do by the deadline (ship, launch, publish), KEPT as soon as it is
done. ONGOING: something that must stay true until or through the deadline (keep online, stay free, not raise
prices), which can never be KEPT before the deadline: it stays OPEN and the stored reasoning says why.

Seen live on 18 November 2026: "I will keep the Outvoted how it works page online through 31 December 2026" was
settled KEPT 43 days early. The first test is that case."""
import json
import os

import pytest

from outvoted_mocks import PROOF, mock_promise
from test_maker_proof import Relay, address, key, warp  # noqa: F401
from test_maker_proof import relay  # noqa: F401  (fixture)

pytestmark = pytest.mark.skipif(os.environ.get("OUTVOTED_BUILD") == "checks", reason="the checks build has no promises")

NOTE = ("This promise is about something that must stay true until its deadline, so it can only be judged once the "
        "deadline has passed.")
LIVE_TEXT = "I will keep the Outvoted how it works page online through 31 December 2026"
LIVE_PROOF = "https://outvoted.xyz/how"
LIVE_DEADLINE = "2026-12-31"
ONLINE = "The page is online and explains how Outvoted works."
SHIP_TEXT = "I will ship version 1.0 of myapp as a GitHub release"
MIXED_TEXT = "I will launch the status page of myapp and keep it online until 30 November 2026"


def answer(vm, status, kind="ONGOING", confidence="high", reasoning=ONLINE):
    """The model's answer for a promise whose proof page is the live one."""
    out = {"status": status, "confidence": confidence, "reasoning": reasoning}
    if kind is not None:
        out["kind"] = kind
    vm.mock_web(r"outvoted\.xyz/how", {"status": 200, "body": "How it works. Paste a post, the validators vote."})
    vm.mock_llm(r"kept a public promise", json.dumps(out))


def live(c, vm, day="2026-11-18T10:00:00Z"):
    pid = c.make_promise("", LIVE_TEXT, LIVE_PROOF, LIVE_DEADLINE)
    vm.warp(day)
    return pid


def counts(c):
    return c.stats()["promise_status"]


# ---------------------------------------------------------------- the live case


def test_the_live_case_stays_open_before_the_deadline_and_says_why(c, direct_vm, vote):
    pid = live(c, direct_vm)
    answer(direct_vm, "KEPT")  # the page is online today, and that is all the model can know on 18 November
    assert c.settle_promise(pid, []) == "NOT_YET"
    p = c.get_promise(pid)
    assert p["status"] == "OPEN" and p["settled_at"] == "" and p["last_result"] == "NOT_YET"
    assert p["last_try_at"] == "2026-11-18T10:00:00+00:00"
    assert p["reasoning"] == f"{NOTE} {ONLINE}"
    assert "only be judged once the deadline has passed" in p["reasoning"]
    assert p["extra"] == {"kind": "ONGOING"}
    assert counts(c) == {"OPEN": 1, "KEPT": 0, "BROKEN": 0, "UNCLEAR": 0}
    assert vote() is True  # a validator with the same answer agrees with the proposal


def test_the_live_case_can_be_asked_again_and_never_settles_early(c, direct_vm):
    pid = live(c, direct_vm)
    answer(direct_vm, "KEPT")
    for day in ("2026-11-18T10:00:00Z", "2026-12-01T10:00:00Z", "2026-12-31T23:59:00Z"):  # the deadline day too
        direct_vm.warp(day)
        assert c.settle_promise(pid, []) == "NOT_YET"
        assert c.get_promise(pid)["status"] == "OPEN"
    assert counts(c)["KEPT"] == 0


@pytest.mark.parametrize("status,final", [("KEPT", "KEPT"), ("BROKEN", "BROKEN"), ("UNCLEAR", "OPEN")])
def test_after_the_deadline_an_ongoing_promise_is_judged_as_before(c, direct_vm, vote, status, final):
    pid = live(c, direct_vm)
    answer(direct_vm, "KEPT")
    assert c.settle_promise(pid, []) == "NOT_YET"
    direct_vm.warp("2027-01-01T09:00:00Z")
    direct_vm.clear_mocks()
    answer(direct_vm, status, kind=None, reasoning="Judged after the deadline.")  # no kind is asked or needed now
    assert c.settle_promise(pid, []) == status
    p = c.get_promise(pid)
    assert p["status"] == final and p["reasoning"] == "Judged after the deadline."  # no note after the deadline
    assert p["extra"] == {"kind": "ONGOING"}  # what the validators agreed on before the deadline stays
    assert vote() is True
    if status == "UNCLEAR":  # final 14 days after the deadline, as for every promise
        direct_vm.warp("2027-01-15T00:00:00Z")
        assert c.settle_promise(pid, []) == "UNCLEAR" and c.get_promise(pid)["status"] == "UNCLEAR"


def test_after_the_deadline_the_kind_changes_nothing(c, direct_vm, vote):
    """A kind the model adds on its own after the deadline is ignored: it is not stored and not voted on."""
    pid = live(c, direct_vm, "2027-01-01T09:00:00Z")
    answer(direct_vm, "KEPT", kind="ONGOING")
    assert c.settle_promise(pid, []) == "KEPT"
    p = c.get_promise(pid)
    assert p["status"] == "KEPT" and p["reasoning"] == ONLINE and p["extra"] == {}
    direct_vm.clear_mocks()
    answer(direct_vm, "KEPT", kind="ONCE")
    assert vote() is True
    direct_vm.clear_mocks()
    answer(direct_vm, "KEPT", kind="junk")
    assert vote() is True


# ---------------------------------------------------------------- something to do by the deadline


def test_an_achievement_is_still_kept_as_soon_as_it_is_done(c, direct_vm, vote):
    pid = c.make_promise("", SHIP_TEXT, PROOF, "2026-12-31")
    mock_promise(direct_vm, "KEPT", kind="ONCE", reasoning="The releases page lists version 1.0, published today.")
    assert c.settle_promise(pid, []) == "KEPT"
    p = c.get_promise(pid)
    assert p["status"] == "KEPT" and p["settled_at"] == "2026-11-09T12:00:00+00:00"
    assert p["reasoning"] == "The releases page lists version 1.0, published today."
    assert p["extra"] == {"kind": "ONCE"}
    assert counts(c) == {"OPEN": 0, "KEPT": 1, "BROKEN": 0, "UNCLEAR": 0}
    assert vote() is True


def test_an_achievement_that_is_not_done_yet_stays_open_without_the_note(c, direct_vm):
    pid = c.make_promise("", SHIP_TEXT, PROOF, "2026-12-31")
    mock_promise(direct_vm, "NOT_YET", kind="ONCE", reasoning="The releases page is empty.")
    assert c.settle_promise(pid, []) == "NOT_YET"
    p = c.get_promise(pid)
    assert p["status"] == "OPEN" and p["reasoning"] == "The releases page is empty." and p["extra"] == {"kind": "ONCE"}


# ---------------------------------------------------------------- what the proposer may say


@pytest.mark.parametrize("status", ["KEPT", "NOT_YET"])
def test_kept_plus_ongoing_before_the_deadline_gives_open(c, direct_vm, leader_out, status):
    pid = live(c, direct_vm)
    answer(direct_vm, status)
    assert c.settle_promise(pid, []) == "NOT_YET"
    assert leader_out()["status"] == "NOT_YET" and leader_out()["kind"] == "ONGOING"  # what the validators vote on
    p = c.get_promise(pid)
    assert p["status"] == "OPEN" and p["reasoning"].startswith(NOTE)


def test_a_mixed_promise_is_ongoing(c, direct_vm, net, vote):
    """Launch it and keep it online: the launch can be done early, the rest cannot, so the whole is ONGOING. The
    prompt says so, and the contract then keeps it open however sure the model is that the launch happened."""
    pid = c.make_promise("", MIXED_TEXT, PROOF, "2026-11-30")
    mock_promise(direct_vm, "KEPT", kind="ONGOING", reasoning="The status page is live.")
    assert c.settle_promise(pid, []) == "NOT_YET"
    prompt = net.prompt("kept a public promise")
    assert "A promise with one such part is ONGOING as a whole." in prompt
    p = c.get_promise(pid)
    assert p["status"] == "OPEN" and p["reasoning"] == f"{NOTE} The status page is live."
    assert vote() is True
    direct_vm.warp("2026-12-01T09:00:00Z")
    assert c.settle_promise(pid, []) == "KEPT" and c.get_promise(pid)["status"] == "KEPT"


@pytest.mark.parametrize("kind", [None, "", "BOTH", "maybe", 7, ["ONCE"], {"kind": "ONCE"}, True])
@pytest.mark.parametrize("status", ["KEPT", "NOT_YET"])
def test_a_missing_or_junk_kind_before_the_deadline_settles_nothing(c, direct_vm, status, kind):
    pid = c.make_promise("", SHIP_TEXT, PROOF, "2026-12-31")
    mock_promise(direct_vm, status, kind=kind)
    with direct_vm.expect_revert("model_error: "):  # as for a status outside the allowed set: the leader rotates
        c.settle_promise(pid, [])
    p = c.get_promise(pid)
    assert p["status"] == "OPEN" and p["last_try_at"] == "" and p["reasoning"] == "" and p["extra"] == {}
    assert counts(c)["KEPT"] == 0


@pytest.mark.parametrize("kind", [" once ", "Ongoing"])
def test_the_kind_is_read_like_the_status_whatever_its_case(c, direct_vm, leader_out, kind):
    pid = c.make_promise("", SHIP_TEXT, PROOF, "2026-12-31")
    mock_promise(direct_vm, "NOT_YET", kind=kind)
    assert c.settle_promise(pid, []) == "NOT_YET"
    assert leader_out()["kind"] == kind.strip().upper()


# ---------------------------------------------------------------- what the validators vote on


@pytest.mark.parametrize("lead,mine,conf,agree", [
    (("KEPT", "ONCE"), ("KEPT", "ONCE"), "high", True),
    (("KEPT", "ONCE"), ("KEPT", "ONGOING"), "high", False),  # the defect: one validator sees a promise to stay true
    (("KEPT", "ONCE"), ("KEPT", "ONGOING"), "low", False),
    (("KEPT", "ONCE"), ("NOT_YET", "ONGOING"), "low", False),
    (("KEPT", "ONGOING"), ("KEPT", "ONGOING"), "high", True),  # both read KEPT as NOT_YET
    (("KEPT", "ONGOING"), ("NOT_YET", "ONGOING"), "high", True),
    (("NOT_YET", "ONGOING"), ("KEPT", "ONGOING"), "high", True),
    (("KEPT", "ONGOING"), ("KEPT", "ONCE"), "high", False),  # a validator sure of ONCE and KEPT refuses NOT_YET
    (("NOT_YET", "ONGOING"), ("KEPT", "ONCE"), "high", False),
    (("KEPT", "ONGOING"), ("KEPT", "ONCE"), "low", True),  # not sure: the cautious answer stands, as for ONCE below
    (("NOT_YET", "ONGOING"), ("NOT_YET", "ONCE"), "high", True),  # open either way: the kind alone never splits it
    (("NOT_YET", "ONCE"), ("NOT_YET", "ONGOING"), "medium", True),
    (("NOT_YET", "ONCE"), ("NOT_YET", "ONGOING"), "high", True),
    (("NOT_YET", "ONCE"), ("KEPT", "ONGOING"), "high", True),  # mine reads as NOT_YET
    (("NOT_YET", "ONCE"), ("KEPT", "ONCE"), "medium", True),  # unchanged: the cautious answer stands
    (("NOT_YET", "ONCE"), ("KEPT", "ONCE"), "high", False),
])
def test_what_validators_agree_to_before_the_deadline(c, direct_vm, vote, lead, mine, conf, agree):
    pid = live(c, direct_vm)
    answer(direct_vm, lead[0], kind=lead[1])
    c.settle_promise(pid, [])
    direct_vm.clear_mocks()
    answer(direct_vm, mine[0], kind=mine[1], confidence=conf, reasoning="Another way to say what the page shows.")
    assert vote() is agree  # the wording of the reasoning never splits the vote


@pytest.mark.parametrize("kind", [None, "", "BOTH", 3])
def test_a_validator_without_a_kind_of_its_own_does_not_agree(c, direct_vm, vote, capsys, kind):
    pid = live(c, direct_vm)
    answer(direct_vm, "NOT_YET")
    c.settle_promise(pid, [])
    direct_vm.clear_mocks()
    answer(direct_vm, "NOT_YET", kind=kind)
    capsys.readouterr()
    assert vote() is False
    assert capsys.readouterr().out == "VJ2:ERR\n"


@pytest.mark.parametrize("proposal", [
    {"status": "KEPT", "confidence": "high", "reasoning": "Online."},  # no kind at all
    {"status": "KEPT", "kind": "", "confidence": "high", "reasoning": "Online."},
    {"status": "KEPT", "kind": "BOTH", "confidence": "high", "reasoning": "Online."},
    {"status": "KEPT", "kind": "once", "confidence": "high", "reasoning": "Online."},  # not as the contract writes it
    {"status": "KEPT", "kind": ["ONCE"], "confidence": "high", "reasoning": "Online."},
    {"status": "NOT_YET", "kind": None, "confidence": "high", "reasoning": "Online."},
    {"status": "KEPT", "kind": "ONGOING", "confidence": "high", "reasoning": "Online."},  # never KEPT early
])
def test_validators_refuse_a_proposal_whose_kind_is_missing_junk_or_kept_early(c, direct_vm, vote, capsys, proposal):
    """A proposer that does not run this contract's code cannot get KEPT through without a kind, or with ONGOING."""
    pid = c.make_promise("", SHIP_TEXT, PROOF, "2026-12-31")
    mock_promise(direct_vm, "KEPT", kind="ONCE")
    c.settle_promise(pid, [])
    direct_vm.clear_mocks()
    mock_promise(direct_vm, proposal["status"], kind="ONGOING" if proposal.get("kind") == "ONGOING" else "ONCE")
    capsys.readouterr()
    assert vote(proposal) is False
    assert capsys.readouterr().out == "VJ2:MISMATCH:0\n"


def test_the_prompt_asks_for_the_kind_only_before_the_deadline(c, direct_vm, net):
    pid = live(c, direct_vm)
    answer(direct_vm, "NOT_YET")
    c.settle_promise(pid, [])
    before = net.prompt("kept a public promise")
    assert '{"kind": "ONCE" | "ONGOING", "status": "KEPT" | "NOT_YET", "confidence": ' in before  # the kind first
    assert "could anything that happens between today and the deadline still undo it?" in before
    assert "- ONGOING: yes, or you are not sure." in before  # in doubt it is ONGOING
    for hint in ("keep online", "will not delete", "every week until", "will be or still be true on that date"):
        assert hint in before
    assert "- ONCE: no. It is a thing to do that is finished for good once it is done" in before
    assert "- KEPT: the kind is ONCE and the pages already clearly show the promise fulfilled." in before
    assert "- NOT_YET: the kind is ONGOING, the pages do not show it yet" in before
    assert 'For an ONGOING promise describe in "reasoning" only what the pages show today.' in before
    assert "once the deadline has passed" not in before  # the contract adds that sentence itself
    assert before.index('First decide the "kind"') < before.index('Then choose the "status"') < before.index("- KEPT")
    assert "Choose one:" not in before
    assert chr(0x2014) not in before
    direct_vm.warp("2027-01-01T09:00:00Z")
    direct_vm.clear_mocks()
    answer(direct_vm, "KEPT", kind=None)
    c.settle_promise(pid, [])
    after = net.prompt("kept a public promise")
    assert "kind" not in after and "ONGOING" not in after and "ONCE" not in after
    # The choices after the deadline are true for a thing to do and for a thing that had to stay true.
    assert "Choose one:\n- KEPT: the pages clearly show the promise was fulfilled: a thing to do was done, with " in after
    assert "or a thing that had to stay true still holds and nothing shows that it stopped before the deadline." in after
    assert "- BROKEN: the pages were readable and do not show it fulfilled by the deadline, or show that a thing " in after
    assert "- UNCLEAR: the pages could not be read, do not show when a thing to do was done, or are too" in after
    assert '{"status": "KEPT" | "BROKEN" | "UNCLEAR", "confidence": ' in after
    assert chr(0x2014) not in after


# ---------------------------------------------------------------- the stored reasoning


def test_the_note_and_the_reasoning_fit_the_stored_length(c, direct_vm):
    pid = live(c, direct_vm)
    answer(direct_vm, "KEPT", reasoning=" ".join(["online"] * 100))  # 699 characters, the longest the model may give
    c.settle_promise(pid, [])
    reasoning = c.get_promise(pid)["reasoning"]
    assert reasoning.startswith(NOTE + " online online") and reasoning.endswith(" online")
    assert 690 < len(reasoning) <= 700


def test_the_note_stands_alone_when_the_model_gives_no_reasoning(c, direct_vm):
    pid = live(c, direct_vm)
    answer(direct_vm, "KEPT", reasoning="")
    c.settle_promise(pid, [])
    assert c.get_promise(pid)["reasoning"] == NOTE


def test_the_note_is_plain_english_for_the_page(c):
    assert len(NOTE) < 140 and chr(0x2014) not in NOTE and "http" not in NOTE


def test_the_kind_follows_the_latest_early_attempt_and_keeps_other_extra_data(c, direct_vm):
    pid = c.make_promise("", MIXED_TEXT, PROOF, "2026-11-30")
    mock_promise(direct_vm, "NOT_YET", kind="ONCE")
    c.settle_promise(pid, [])
    assert c.get_promise(pid)["extra"] == {"kind": "ONCE"}
    direct_vm.clear_mocks()
    mock_promise(direct_vm, "KEPT", kind="ONGOING")
    assert c.settle_promise(pid, []) == "NOT_YET"  # the maker asks again: no cooldown
    assert c.get_promise(pid)["extra"] == {"kind": "ONGOING"}


# ---------------------------------------------------------------- who asks: the rules around the attempt are unchanged


def test_an_early_attempt_on_an_ongoing_promise_starts_the_cooldown_for_others(c, direct_vm, direct_bob, direct_alice):
    pid = live(c, direct_vm)  # made by alice
    answer(direct_vm, "KEPT")
    direct_vm.sender = direct_bob
    assert c.settle_promise(pid, []) == "NOT_YET"
    direct_vm.warp("2026-11-19T09:59:00Z")
    with direct_vm.expect_revert("cooldown: "):
        c.settle_promise(pid, [])
    direct_vm.warp("2026-11-19T10:00:00Z")
    with direct_vm.expect_revert("maker_only: "):  # and still only the maker adds links before the deadline
        c.settle_promise(pid, ["https://example.org/more"])
    assert c.settle_promise(pid, []) == "NOT_YET"  # 24 hours later anyone can ask again, with the same result
    direct_vm.sender = direct_alice
    direct_vm.warp("2026-11-19T10:05:00Z")
    assert c.settle_promise(pid, ["https://example.org/more"]) == "NOT_YET"  # the maker is never blocked
    p = c.get_promise(pid)
    assert p["status"] == "OPEN" and p["evidence_urls"] == [LIVE_PROOF, "https://example.org/more"]


def test_a_signed_settle_by_the_maker_cannot_keep_an_ongoing_promise_early(relay, direct_vm):  # noqa: F811
    k = key(1)
    pid = relay.make(k, text=LIVE_TEXT, proof_url=LIVE_PROOF, deadline=LIVE_DEADLINE)
    answer(direct_vm, "KEPT")
    assert relay.c.settle_promise(pid, [], "") == "NOT_YET"  # unsigned, sent by the relay for a visitor
    warp(direct_vm, minutes=5)
    assert relay.settle(k, pid) == "NOT_YET"  # signed by the maker: no cooldown, and still not KEPT
    p = relay.c.get_promise(pid)
    assert p["status"] == "OPEN" and p["maker"] == address(k) and p["reasoning"] == f"{NOTE} {ONLINE}"
    assert '"open":1' in relay.makers(address(k)).replace(" ", "")  # the slot is not freed
    direct_vm.warp("2027-01-01T09:00:00Z")
    assert relay.settle(k, pid) == "KEPT"
    assert relay.c.get_promise(pid)["status"] == "KEPT"
    assert '"open":0' in relay.makers(address(k)).replace(" ", "")


def test_a_signed_settle_of_an_achievement_is_kept_early(relay, direct_vm):  # noqa: F811
    k = key(1)
    pid = relay.make(k, text=SHIP_TEXT)
    warp(direct_vm, seconds=1)  # a maker's next proof needs a later "at"
    mock_promise(direct_vm, "KEPT", kind="ONCE")
    assert relay.settle(k, pid) == "KEPT"
    p = relay.c.get_promise(pid)
    assert p["status"] == "KEPT" and p["extra"] == {"kind": "ONCE"}
