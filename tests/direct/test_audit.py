"""The launch audit of 11 November 2026: one section per finding (C-01 to C-11, L-06). T-01, the port to the
GenVM v0.3 SDK, is pinned in test_storage.py."""
import json
import os
import sys
from pathlib import Path

import pytest

from outvoted_mocks import (NEWS, POST_URL, PROOF, TYPED, mock_all, mock_extract, mock_judge, mock_post, mock_promise,
                            mock_search, mock_validator_side, mock_vote, rss)

TEXT = "I will launch the beta of myapp.xyz with working signup"
CLAIM_1969 = "The moon landing happened in 1969"
RLO, ZWSP = chr(0x202E), chr(0x200B)  # right-to-left override, zero width space
CYRILLIC_E = chr(0x435)


def module(proxy):
    """The deployed contract's module, to call its pure helpers directly."""
    return sys.modules[type(object.__getattribute__(proxy, "_instance")).__module__]


def copy_of(value):
    return json.loads(json.dumps(value))


# ---------------------------------------------------------------- C-01: one check an hour per post or claim


def test_c01_new_or_alternating_links_cannot_re_roll_within_the_hour(c, direct_vm, net):
    mock_all(direct_vm, "FALSE")
    direct_vm.mock_web(r"example\.org", {"status": 200, "body": "page"})
    ids = []
    for i in range(6):  # six requests one minute apart, alternating two links
        direct_vm.warp(f"2026-11-09T12:0{i}:00Z")
        ids.append(c.check_claim(TYPED, [f"https://example.org/?{i % 2}"], False))
    assert ids == [1] * 6 and c.stats()["checks"] == 1
    net.reset()
    with direct_vm.expect_revert("second_opinion_too_soon: "):  # a new link does not buy a second panel either
        c.check_claim(TYPED, ["https://example.org/?9"], True)
    assert net.prompts == [] and net.urls == [] and net.renders == []


def test_c01_a_new_link_makes_a_new_check_once_an_hour_has_passed(c, direct_vm):
    mock_all(direct_vm, "FALSE")
    direct_vm.mock_web(r"example\.org", {"status": 200, "body": "page"})
    first = c.check_claim(TYPED, ["https://example.org/a"], False)
    direct_vm.warp("2026-11-09T12:59:00Z")
    assert c.check_claim(TYPED, ["https://example.org/b"], False) == first
    direct_vm.warp("2026-11-09T13:00:00Z")
    assert c.check_claim(TYPED, ["https://example.org/a"], False) == first  # nothing new: the answer we have
    second = c.check_claim(TYPED, ["https://example.org/b"], False)
    assert second == first + 1 and c.get_check(second)["prev_id"] == first
    direct_vm.warp("2026-11-09T13:30:00Z")
    assert c.check_claim(TYPED, ["https://example.org/a"], False) == second  # alternating back is too soon again


# ---------------------------------------------------------------- C-02: a requester's page settles nothing alone


@pytest.mark.parametrize("verdict", ["TRUE", "FALSE", "MISLEADING"])
def test_c02_a_label_resting_only_on_the_requesters_pages_is_stored_unverifiable(c, direct_vm, verdict):
    mock_search(direct_vm, news="<rss></rss>", wiki="{}")
    mock_extract(direct_vm)
    direct_vm.mock_web(r"attacker\.example", {"status": 200, "body": "Official: the SEC approved it."})
    mock_judge(direct_vm, verdict, ids=("U1",), reasoning="The page confirms it [U1].")
    v = c.get_check(c.check_claim(TYPED, ["https://attacker.example/proof"], False))
    assert v["verdict"] == "UNVERIFIABLE" and v["summary"].startswith("Not enough evidence")
    assert [s["id"] for s in v["sources"]] == ["U1"]  # the page is still listed as what the panel read


def test_c02_validators_refuse_a_leader_whose_label_rests_only_on_the_requesters_page(c, direct_vm, vote, leader_out,
                                                                                    capsys):
    mock_search(direct_vm)
    mock_extract(direct_vm)
    direct_vm.mock_web(r"attacker\.example", {"status": 200, "body": "Official: the SEC approved it."})
    mock_judge(direct_vm, "TRUE", short="a page says so", ids=("U1", "N1"), reasoning="Both agree [U1] [N1].")
    c.check_claim(TYPED, ["https://attacker.example/proof"], False)
    lead = copy_of(leader_out())
    assert lead["verdict"] == "TRUE" and [s["id"] for s in lead["sources"]] == ["U1", "N1"]
    direct_vm.clear_mocks()
    mock_search(direct_vm)
    direct_vm.mock_web(r"attacker\.example", {"status": 200, "body": "Official: the SEC approved it."})
    mock_vote(direct_vm, "TRUE", ids=("N1", "U1"))
    assert vote() is True  # with independent evidence next to the page the label stands
    capsys.readouterr()
    lead["sources"] = lead["sources"][:1]  # a dishonest leader keeps only the requester's page
    assert vote(lead) is False
    assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"
    direct_vm.clear_mocks()  # a validator whose own label rests only on the page votes UNVERIFIABLE
    mock_search(direct_vm)
    direct_vm.mock_web(r"attacker\.example", {"status": 200, "body": "Official: the SEC approved it."})
    mock_vote(direct_vm, "TRUE", ids=("U1",))
    assert vote() is False
    assert capsys.readouterr().out.strip() == "VJ2:UNVERIFIABLE:1"


def test_c02_the_rule_is_said_in_the_prompts(c, direct_vm, net, vote):
    mock_all(direct_vm)
    c.check_claim(TYPED, [], False)
    mock_vote(direct_vm, "FALSE")
    vote()
    said = "that cites only pages given by the requester counts as"
    assert said in net.prompt('"short": "..."') and said in net.prompt('"query_ok": true or false')


# ---------------------------------------------------------------- C-03: X is read only through oEmbed


X_LINKS = ["https://x.com/someone/status/1853000000000000001", "https://twitter.com/someone/status/1",
           "https://mobile.twitter.com/someone", "https://www.x.com/someone", "https://t.co/abc123",
           "https://publish.x.com/oembed?url=x", "https://X.com/someone", "https://x.com./someone", "https://nitter.net/someone/status/1",
           "https://fxtwitter.com/someone/status/1", "https://xcancel.com/someone/status/1"]


@pytest.mark.parametrize("link", X_LINKS)
def test_c03_x_links_are_refused_as_sources_and_as_proof(c, direct_vm, net, link):
    mock_all(direct_vm)
    direct_vm.mock_web(r".", {"status": 200, "body": "post text by @someone"})
    with direct_vm.expect_revert("bad_url: Links to X cannot be added"):
        c.check_claim(CLAIM_1969, [link], False)
    with direct_vm.expect_revert("bad_url: Links to X cannot be added"):
        c.check_post(POST_URL, [link], False)
    with direct_vm.expect_revert("bad_url: Links to X cannot be added"):
        c.make_promise("", TEXT, link, "2026-11-30")
    pid = c.make_promise("", TEXT, PROOF, "2026-11-30")
    with direct_vm.expect_revert("bad_url: Links to X cannot be added"):
        c.settle_promise(pid, [link])
    assert net.renders == [] and net.urls == [] and net.prompts == []


def test_c03_hosts_that_only_look_like_x_are_ordinary_pages(c):
    m = module(c)
    for u in ("https://netflix.com/a", "https://box.com/a", "https://x.company/a", "https://mytwitter.com.example/a"):
        assert m._https_list([u], 3) == [u]


# ---------------------------------------------------------------- C-05: sources a validator can stand behind


def tampered(c, direct_vm, leader_out, sources, count=None):
    mock_all(direct_vm, "FALSE")
    c.check_claim(TYPED, [], False)
    lead = copy_of(leader_out())
    lead["sources"] = sources
    lead["evidence_count"] = count or max(len(sources), lead["evidence_count"])
    direct_vm.clear_mocks()
    mock_validator_side(direct_vm, "FALSE", post=False)
    return lead


REAL_N1 = {"id": "N1", "title": "SEC rejects spot ETF application", "outlet": "Reuters",
           "url": "https://news.google.com/rss/articles/AAA?oc=5"}


@pytest.mark.parametrize("forged", [
    {"id": "N7", "title": "SEC confirms it", "outlet": "Reuters", "url": "https://evil.example\\@news.google.com/x"},
    {"id": "N8", "title": "made up", "outlet": "BBC News", "url": "https://news.google.com/" + "A" * 100000},
    {"id": "N8", "title": "made up", "outlet": "BBC News", "url": "https://news.google.com:8443/rss/articles/A"},
    {"id": "N8", "title": "made up", "outlet": "BBC News", "url": "https://user@news.google.com/rss/articles/A"},
    {"id": "N8", "title": "made up", "outlet": "BBC News", "url": "https://news.google.com/rss/articles/A B"},
    {"id": "N8", "title": "made up", "outlet": "BBC News", "url": "https://NEWS.google.com/rss/articles/A"},
    {"id": "W3", "title": "Wikipedia: Anything", "outlet": "Wikipedia", "url": "https://en.wikipedia.org/w/index.php?x"},
    {"id": "W3", "title": "Wikipedia: Anything", "outlet": "Wikipedia",
     "url": "https://evil.example\\@en.wikipedia.org/wiki/X"},
], ids=["backslash", "long", "port", "userinfo", "space", "host-case", "wiki-path", "wiki-backslash"])
def test_c05_a_source_url_must_be_a_plain_link_on_the_evidence_site(c, direct_vm, vote, leader_out, capsys, forged):
    lead = tampered(c, direct_vm, leader_out, [REAL_N1, forged])
    assert vote(dict(lead, sources=[REAL_N1])) is True
    capsys.readouterr()
    assert vote(lead) is False
    assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"


def test_c05_most_news_and_wikipedia_sources_must_be_evidence_this_validator_fetched(c, direct_vm, vote, leader_out,
                                                                                    capsys):
    invented = [{"id": f"N{i}", "title": "SEC confirms it rejected every application", "outlet": "Reuters",
                 "url": f"https://news.google.com/rss/articles/invented{i}"} for i in (6, 7, 8)]
    lead = tampered(c, direct_vm, leader_out, [REAL_N1] + invented)
    assert vote(dict(lead, sources=[REAL_N1, invented[0]])) is True  # search results drift: half may be unknown
    capsys.readouterr()
    assert vote(lead) is False  # 1 of 4 fetched here
    assert capsys.readouterr().out.strip() == "VJ2:MISMATCH:0"
    assert vote(dict(lead, sources=invented[:1])) is False  # 0 of 1
    direct_vm.clear_mocks()  # a validator whose news search failed cannot compare news: it votes on what it has
    mock_search(direct_vm, news="")
    mock_vote(direct_vm, "FALSE", ids=("W1",))
    capsys.readouterr()
    assert vote(dict(lead, sources=invented[:1])) is True
    assert capsys.readouterr().out.strip() == "VJ2:FALSE:1"
    direct_vm.clear_mocks()  # with no evidence at all its own label is UNVERIFIABLE, so it never backs the leader
    mock_search(direct_vm, news="", wiki="")
    mock_vote(direct_vm, "FALSE")
    assert vote(dict(lead, sources=invented[:1])) is False
    assert capsys.readouterr().out.strip() == "VJ2:UNVERIFIABLE:1"


def test_c05_a_news_link_outside_google_news_is_never_evidence(c):
    m = module(c)
    feed = rss(("Fine", "https://news.google.com/rss/articles/ok", "Reuters", "https://www.reuters.com"),
               ("Backslash", "https://evil.example\\@news.google.com/x", "Reuters", "https://www.reuters.com"),
               ("Port", "https://news.google.com:8443/rss/articles/a", "Reuters", "https://www.reuters.com"),
               ("Long", "https://news.google.com/rss/articles/" + "A" * 2000, "Reuters", "https://www.reuters.com"))
    assert [n["title"] for n in m._parse_news(200, feed.encode())] == ["Fine"]


# ---------------------------------------------------------------- C-06: promises are rate limited and cleaned


def test_c06_one_sender_cannot_flood_promises(c, direct_vm, direct_bob, direct_charlie):
    direct_vm.sender = direct_bob
    assert c.make_promise("", TEXT, PROOF, "2026-11-30") == 1
    with direct_vm.expect_revert("promise_limit: You made a promise less than 10 minutes ago"):
        c.make_promise("", TEXT, PROOF, "2026-11-30")
    direct_vm.warp("2026-11-09T12:09:59Z")
    with direct_vm.expect_revert("promise_limit: "):
        c.make_promise("", TEXT, PROOF, "2026-11-30")
    direct_vm.sender = direct_charlie  # the limit is per sender
    assert c.make_promise("", TEXT, PROOF, "2026-11-30") == 2
    direct_vm.sender = direct_bob
    for i in range(1, 5):
        direct_vm.warp(f"2026-11-09T12:{i * 10}:00Z")
        assert c.make_promise("", TEXT, PROOF, "2026-11-30") == i + 2
    direct_vm.warp("2026-11-09T13:00:00Z")
    with direct_vm.expect_revert("promise_limit: You have 5 open promises"):
        c.make_promise("", TEXT, PROOF, "2026-11-30")
    assert c.stats()["promises"] == 6
    mock_promise(direct_vm, "KEPT")  # settling one frees a place
    assert c.settle_promise(1, []) == "KEPT"
    assert c.make_promise("", TEXT, PROOF, "2026-11-30") == 7
    with direct_vm.expect_revert("promise_limit: "):
        c.make_promise("", TEXT, PROOF, "2026-11-30")


def test_c06_a_promise_text_is_stored_as_a_reader_sees_it_without_links(c, direct_vm):
    pid = c.make_promise("", f"I will pay everyone, claim at https://phish.example/x {RLO}soon and for{ZWSP}ever",
                         PROOF, "2026-11-30")
    assert c.get_promise(pid)["text"] == "I will pay everyone, claim at soon and forever"
    direct_vm.warp("2026-11-09T12:10:00Z")
    with direct_vm.expect_revert("too_short: "):  # nothing but a link and invisible characters
        c.make_promise("", f"https://phish.example/a-long-page-name {RLO}{ZWSP}", PROOF, "2026-11-30")


def test_c06_deadline_and_proof_link_are_bounded(c, direct_vm):
    with direct_vm.expect_revert("bad_deadline: The deadline can be at most 2 years away."):
        c.make_promise("", TEXT, PROOF, "9999-12-31")
    with direct_vm.expect_revert("bad_deadline: The deadline can be at most 2 years away."):
        c.make_promise("", TEXT, PROOF, "2028-11-10")
    with direct_vm.expect_revert("bad_deadline: The deadline must be"):  # fullwidth digits are not a date
        c.make_promise("", TEXT, PROOF, "".join(chr(0xFF10 + int(ch)) if ch.isdigit() else ch for ch in "2027-01-01"))
    with direct_vm.expect_revert("bad_url: The proof link is too long"):
        c.make_promise("", TEXT, "https://myapp.xyz/" + "a" * 483, "2026-11-30")
    assert c.make_promise("", TEXT, "https://myapp.xyz/" + "a" * 482, "2028-11-09") == 1  # 500 characters, 2 years


# ---------------------------------------------------------------- C-07: nobody rewrites another person's promise


def test_c07_before_the_deadline_only_the_maker_adds_links(c, direct_vm, direct_alice, direct_bob, net):
    pid = c.make_promise("", TEXT, PROOF, "2026-11-30")
    direct_vm.sender = direct_bob
    mock_promise(direct_vm, "NOT_YET")
    with direct_vm.expect_revert("maker_only: "):
        c.settle_promise(pid, ["https://phish.example/login"])
    assert net.renders == [] and c.get_promise(pid)["evidence_urls"] == []
    assert c.settle_promise(pid, []) == "NOT_YET"  # anyone may still ask, with the proof page alone
    assert net.renders == [PROOF] and c.get_promise(pid)["evidence_urls"] == [PROOF]
    direct_vm.sender = direct_alice
    assert c.settle_promise(pid, ["https://github.com/alice/myapp"]) == "NOT_YET"
    assert c.get_promise(pid)["evidence_urls"] == [PROOF, "https://github.com/alice/myapp"]


def test_c07_others_wait_a_day_between_attempts_before_the_deadline(c, direct_vm, direct_alice, direct_bob):
    pid = c.make_promise("", TEXT, PROOF, "2026-11-30")
    mock_promise(direct_vm, "NOT_YET")
    direct_vm.sender = direct_bob
    assert c.settle_promise(pid, []) == "NOT_YET"
    direct_vm.warp("2026-11-10T11:59:00Z")
    with direct_vm.expect_revert("cooldown: This promise was checked less than 24 hours ago"):
        c.settle_promise(pid, [])
    direct_vm.sender = direct_alice
    assert c.settle_promise(pid, []) == "NOT_YET"  # the maker is never blocked
    direct_vm.sender = direct_bob
    direct_vm.warp("2026-11-11T11:59:00Z")
    assert c.settle_promise(pid, []) == "NOT_YET"


def test_c07_after_the_deadline_an_attempt_that_settles_nothing_keeps_only_the_proof_link(c, direct_vm, direct_alice,
                                                                                         direct_bob):
    pid = c.make_promise("", TEXT, PROOF, "2026-11-30")
    direct_vm.warp("2026-12-02T09:00:00Z")
    direct_vm.sender = direct_bob
    direct_vm.mock_web(r"phish\.example", {"status": 200, "body": "x"})
    mock_promise(direct_vm, "UNCLEAR")
    assert c.settle_promise(pid, ["https://phish.example/login", "https://phish.example/2"]) == "UNCLEAR"
    p = c.get_promise(pid)
    assert p["status"] == "OPEN" and p["evidence_urls"] == [PROOF] and p["last_result"] == "UNCLEAR"
    direct_vm.warp("2026-12-02T09:59:00Z")
    with direct_vm.expect_revert("cooldown: This promise was checked less than an hour ago"):
        c.settle_promise(pid, [])
    direct_vm.warp("2026-12-02T10:00:00Z")
    direct_vm.clear_mocks()
    direct_vm.mock_web(r"archive\.example", {"status": 200, "body": "x"})
    mock_promise(direct_vm, "BROKEN")
    assert c.settle_promise(pid, ["https://archive.example/snapshot"]) == "BROKEN"  # the links of the deciding attempt stay
    assert c.get_promise(pid)["evidence_urls"] == [PROOF, "https://archive.example/snapshot"]


# ---------------------------------------------------------------- C-08: typed claims are stored as a reader sees them


def test_c08_a_typed_claim_loses_links_and_invisible_characters(c, direct_vm, net, leader_out, vote):
    mock_all(direct_vm)
    typed = f"The SEC approved it, details at https://phish.example/win {RLO}today in{ZWSP}deed"
    cid = c.check_claim(typed, [], False)
    stored = "The SEC approved it, details at today indeed"
    assert c.get_check(cid)["claim"] == stored and leader_out()["claim"] == stored
    assert "phish.example" not in "".join(net.prompts)
    mock_vote(direct_vm, "FALSE")
    assert vote() is True
    assert c.find_claim(typed)["id"] == cid and c.find_claim(stored)["id"] == cid


@pytest.mark.parametrize("variant", [
    "The SEC approved the SOL ETF yester" + ZWSP + "day", TYPED + " ;", TYPED + " ...", TYPED + "?!", TYPED + ",",
    "  the sec APPROVED the sol etf yesterday:", TYPED + chr(0xFEFF), "THE SEC APPROVED THE SOL ETF YESTERDAY.",
])
def test_c08_the_same_claim_is_answered_from_storage_however_it_is_dressed(c, direct_vm, net, variant):
    mock_all(direct_vm)
    cid = c.check_claim(TYPED, [], False)
    net.reset()
    assert c.check_claim(variant, [], False) == cid and net.prompts == []
    assert c.find_claim(variant)["id"] == cid


def test_c08_claims_that_differ_in_a_number_or_a_sign_stay_apart(c):
    m = module(c)
    keys = {m._claim_key(s) for s in ("The temperature was -5 degrees", "The temperature was 5 degrees",
                                      "Sales grew by 3.5%", "Sales grew by 35%", "Sales grew by 3.5")}
    assert len(keys) == 5


# ---------------------------------------------------------------- C-09: the link filter


@pytest.mark.parametrize("bad", [
    "https://127.0.0.1.nip.io/", "https://app.10.0.0.1.sslip.io/x", "https://localtest.me/", "https://a.lvh.me/x",
    "https://a.b:22/", "https://a.example:8443/x", "https://a.example:443x/", f"https://r{CYRILLIC_E}uters.com/a",
    "https://evil.example\\@news.google.com/x", "https://a.example/x\\y", "https://a_b.example/x",
    "https://a..example/x", "https://-a.example/x",
])
def test_c09_ports_odd_hosts_and_rebinding_helpers_are_refused(c, direct_vm, bad):
    with direct_vm.expect_revert("bad_url: "):
        c.check_claim(CLAIM_1969, [bad], False)


def test_c09_ordinary_links_still_pass(c):
    m = module(c)
    for u in ("https://www.reuters.com/world/a-b_c?x=1&y=%20#frag", "https://a.example:443/x", "https://xn--mnchen-3ya.de/",
              "https://sub.domain.co.uk/path", "https://EXAMPLE.org/Path", "https://a.example./x"):
        assert m._public_https(u) is True


# ---------------------------------------------------------------- C-10: UNCLEAR does not pass over a sure validator


@pytest.mark.parametrize("lead,mine,conf,agree", [
    ("UNCLEAR", "BROKEN", "high", False),
    ("UNCLEAR", "BROKEN", "medium", True),
    ("UNCLEAR", "KEPT", "high", False),
    ("UNCLEAR", "UNCLEAR", "high", True),
])
def test_c10_a_leaders_unclear_needs_validators_that_are_not_sure(c, direct_vm, vote, lead, mine, conf, agree):
    pid = c.make_promise("", TEXT, PROOF, "2026-11-30")
    direct_vm.warp("2026-12-02T09:00:00Z")
    mock_promise(direct_vm, lead)
    c.settle_promise(pid, [])
    direct_vm.clear_mocks()
    mock_promise(direct_vm, mine, conf)
    assert vote() is agree


# ---------------------------------------------------------------- L-06: dates and the first word of the summary


def test_l06_prompts_ask_for_written_dates_and_no_yes_or_no(c, direct_vm, net, vote):
    mock_post(direct_vm)
    mock_all(direct_vm)
    c.check_post(POST_URL, [], False)
    date_rule = 'Write every date as day, month name and year, like "6 August 2012"'
    assert date_rule in net.prompt("You prepare a fact-check") and date_rule in net.prompt('"short": "..."')
    assert "or with Yes or No" in net.prompt('"short": "..."')
    net.reset()
    c.check_claim(TYPED, [], False)
    assert date_rule in net.prompt('"short": "..."') and date_rule not in net.prompt("You prepare a fact-check")


def test_l06_the_leader_writes_dates_one_way(c, direct_vm, leader_out, vote):
    mock_post(direct_vm, text="Touchdown confirmed, we are on the surface")
    mock_search(direct_vm)
    mock_extract(direct_vm, claim="On 2012-08-06, the rover was safely on the surface of Mars in Gale Crater.")
    mock_judge(direct_vm, "TRUE", short="No: it landed on August 6, 2012, as planned",
               reasoning="Reuters dates the landing to Aug. 6, 2012 [N1], and the note of 2012-08-05 agrees. "
                         "Version 2012-13-45 and build 1234-56-78 are not dates.")
    v = c.get_check(c.check_post(POST_URL, [], False))
    assert v["claim"] == "On 6 August 2012, the rover was safely on the surface of Mars in Gale Crater."
    assert v["summary"] == "True: it landed on 6 August 2012, as planned"
    assert v["reasoning"] == ("Reuters dates the landing to 6 August 2012 [N1], and the note of 5 August 2012 agrees. "
                              "Version 2012-13-45 and build 1234-56-78 are not dates.")
    direct_vm.clear_mocks()
    mock_post(direct_vm, text="Touchdown confirmed, we are on the surface")
    mock_search(direct_vm)
    mock_vote(direct_vm, "TRUE")
    assert vote() is True


@pytest.mark.parametrize("short,stored", [
    ("No: the funding was never secured", "False: the funding was never secured"),
    ("Yes, the funding fell through", "False: the funding fell through"),
    ("No. Nothing was signed", "False: Nothing was signed"),
    ("No evidence of a signed deal", "False: No evidence of a signed deal"),
    ("No. 1 on the list was another fund", "False: No. 1 on the list was another fund"),
    ("Nothing was signed", "False: Nothing was signed"),
    ("Yesterday's filing shows no deal", "False: Yesterday's filing shows no deal"),
    ("False: No: the funding was never secured", "False: the funding was never secured"),
])
def test_l06_a_summary_never_opens_with_yes_or_no(c, direct_vm, short, stored):
    mock_all(direct_vm, "FALSE", short=short)
    assert c.get_check(c.check_claim(TYPED, [], False))["summary"] == stored


def test_l06_a_typed_claim_keeps_its_own_dates(c, direct_vm):
    mock_all(direct_vm)
    typed = "The rover landed on Mars on 2012-08-06 as planned"
    assert c.get_check(c.check_claim(typed, [], False))["claim"] == typed


def test_l06_the_post_day_is_said_to_be_a_utc_day(c, direct_vm, net, vote):
    mock_post(direct_vm)
    mock_all(direct_vm)
    c.check_post(POST_URL, [], False)
    mock_validator_side(direct_vm)
    vote()
    said = "That day is a UTC date"
    assert said in net.prompt('"short": "..."') and said in net.prompt('"query_ok": true or false')
    net.reset()
    c.check_claim(TYPED, [], False)
    assert said not in "".join(net.prompts)


# ---------------------------------------------------------------- the documented limits (C-11, C-13)


def test_c11_views_say_that_a_handle_counts_only_once_verified(c):
    m = module(c)
    assert "handle_verified" in m.Outvoted.get_promise.__doc__ and "handle_verified" in m.Outvoted.get_promises.__doc__
    pid = c.make_promise("nasa", TEXT, PROOF, "2026-11-30")
    p = c.get_promise(pid)
    assert p["handle"] == "nasa" and p["handle_verified"] is False


# ---------------------------------------------------------------- the review of the audit round (R-02, R-03, R-08)


@pytest.mark.parametrize("sentence", [
    "On March 3, 1000 people marched in Lyon.",
    "By June 4, 2500 soldiers had landed.",
    "April 1, 2000 tickets were sold.",
    "On May 2, 1950 of the 2000 seats were taken.",
    "Sept 5, 2020 protesters gathered in Berlin.",
])
def test_r02_a_count_after_a_day_is_not_a_year(c, sentence):
    m = module(c)
    assert m._model_text(sentence, 300) == sentence
    assert m._dates(m._dates(sentence)) == sentence


@pytest.mark.parametrize("written,stored", [
    ("It landed on August 6, 2012.", "It landed on 6 August 2012."),
    ("It landed on August 6, 2012, as planned", "It landed on 6 August 2012, as planned"),
    ("Aug. 6, 2012 was a Monday", "6 August 2012 was a Monday"),
    ("On March 3, 2020 the march went ahead", "On 3 March 2020 the march went ahead"),
    ("Between June 4, 1944 and June 6, 1944", "Between 4 June 1944 and 6 June 1944"),
    ("The July 4, 1776 Declaration", "The 4 July 1776 Declaration"),
    ("signed on December 31st, 1999", "signed on 31 December 1999"),
    ("(August 6, 2012)", "(6 August 2012)"),
])
def test_r02_real_us_dates_are_still_written_one_way(c, written, stored):
    m = module(c)
    assert m._model_text(written, 300) == stored
    assert m._model_text(stored, 300) == stored


def test_r02_a_count_is_stored_as_the_model_wrote_it(c, direct_vm):
    mock_all(direct_vm, "FALSE", short="On March 3, 1000 people marched, not 5000")
    assert c.get_check(c.check_claim(TYPED, [], False))["summary"] == "False: On March 3, 1000 people marched, not 5000"


X_WRAPPED = ["https://web.archive.org/web/2024/https://x.com/jack/status/20",
             "https://r.jina.ai/https://x.com/jack/status/20",
             "https://translate.google.com/translate?sl=auto&tl=en&u=https://x.com/jack/status/20",
             "https://translate.google.com/translate?sl=auto&tl=en&u=https%3A%2F%2Ftwitter.com%2Fjack%2Fstatus%2F20",
             "https://example.org/read?u=https%253A%252F%252Fx.com%252Fjack%252Fstatus%252F20",
             "https://archive.ph/2024/mobile.twitter.com/jack/status/20",
             "https://example.org/go#https://t.co/abc123",
             "https://example.org/proxy/x.com",
             "https://threadreaderapp.com/thread/20.html",
             "https://nitter.poast.org/jack/status/20",
             "https://nitter-eu.example.org/jack/status/20"]


@pytest.mark.parametrize("link", X_WRAPPED)
def test_r03_a_wrapper_or_mirror_of_x_is_refused_too(c, direct_vm, net, link):
    mock_all(direct_vm)
    direct_vm.mock_web(r".", {"status": 200, "body": "post text by @someone"})
    with direct_vm.expect_revert("bad_url: Links to X cannot be added"):
        c.check_claim(CLAIM_1969, [link], False)
    with direct_vm.expect_revert("bad_url: Links to X cannot be added"):
        c.make_promise("", TEXT, link, "2026-11-30")
    assert net.renders == [] and net.urls == [] and net.prompts == []


def test_r03_pages_that_only_mention_such_names_still_pass(c):
    m = module(c)
    for u in ("https://web.archive.org/web/2024/https://example.org/a", "https://news.example/2023/twitter-becomes-x",
              "https://example.org/netflix.com/a", "https://example.org/why-x.com-matters", "https://example.org/box.com/",
              "https://example.org/tax.com/x", "https://example.org/a?q=fedex.com/track", "https://nitterati.example/a",
              "https://example.org/list.co/a", "https://en.wikipedia.org/wiki/Twitter", "https://example.org/x.computer"):
        assert m._https_list([u], 3) == [u]


LONG_SHORT = ("the selfie was taken by Bradley Cooper because his arm was the longest in the group, making arm length a "
              "genuine physical constraint on the picture")


def test_r08_a_long_summary_ends_at_a_word(c, direct_vm):
    assert len(LONG_SHORT) > 130
    mock_all(direct_vm, "TRUE", short=LONG_SHORT)
    summary = c.get_check(c.check_claim(TYPED, [], False))["summary"]
    assert summary == ("True: the selfie was taken by Bradley Cooper because his arm was the longest in the group, making "
                       "arm length a genuine")
    assert LONG_SHORT[:120].endswith("genuine physica")  # where the old hard cut fell
    m = module(c)
    assert m._cut_words("a" * 130, 120) == "a" * 120  # one long word is still capped
    assert m._cut_words("x" * 119 + " tail", 120) == "x" * 119
    assert m._cut_words("b" * 60 + ", " + "c" * 70, 120) == "b" * 60
    assert m._cut_words("exactly", 120) == "exactly"


def test_r08_a_post_summary_that_grows_when_untagged_ends_at_a_word_and_validators_agree(c, direct_vm, leader_out, vote):
    mock_post(direct_vm)
    mock_search(direct_vm)
    mock_extract(direct_vm)
    mock_judge(direct_vm, "FALSE", short="@jack " + "the regulator turned the filing down again " * 3)
    v = c.get_check(c.check_post(POST_URL, [], False))
    short = v["summary"][len("False: "):]
    assert len(short) <= 120 and short.startswith("the author the regulator") and short.endswith("turned")
    assert ("the author " + "the regulator turned the filing down again " * 3).startswith(short + " ")
    direct_vm.clear_mocks()
    mock_validator_side(direct_vm)
    assert vote() is True


# ---------------------------------------------------------------- R-04: the Worker's claim key is the contract's

CLAIM_KEYS = Path(__file__).resolve().parents[2] / "web" / "test" / "fixtures" / "claim-keys.json"
ch = chr
CLAIM_KEY_TEXTS = [
    "The Earth is flat.", "The Earth is flat", "The Earth is flat;", "The Earth is flat:", "The Earth is flat,",
    "The Earth is flat" + ch(0x2026), "the  EARTH is flat ?! ", "The Earth is flat https://a.example/x",
    "The Earth https://a.example/x?y=1 is flat", "The Earth is flat www.example.org/page.", "The Ea" + ch(0x200B) + "rth is flat",
    ch(0x202E) + "The Earth is flat" + ch(0xFEFF), "The " + ch(0xFF25) + "arth is flat", "The Earth is flat (not round)",
    "The Earth is not flat", "The Earth is -5 degrees", "The Earth is 5 degrees", "Why? Because.",
    "Humans only use 10% of their brains", "  humans ONLY use 10%   of their brains. ", "Humans only use 10% of their brains?!",
    "The STRASSE is long", "The stra" + ch(0xDF) + "e is long", "The STRA" + ch(0x1E9E) + "E is long",
    "Mayor M" + ch(0xDC) + "LLER of GRO" + ch(0x1E9E) + "ENHAIN opened the " + ch(0xC9) + "LYS" + ch(0xC9) + "E bridge in C"
    + ch(0xF3) + "rdoba" + ch(0x2028) + " TODAY?!",
    "x" * 399 + " tail that gets cut", "A" * 399 + " .b", "Tab\tand" + ch(0xA0) + "nbsp" + ch(0x3000) + "ideographic space.",
    "Sep\x1carated by\x85odd spaces", "The o" + ch(0xFB01) + "ce in " + ch(0x39F) + ch(0x394) + ch(0x39F) + ch(0x3A3) + " street closed",
    "Gabriel Garc" + ch(0xED) + "a M" + ch(0xE1) + "rquez won the Nobel Prize in Literature in 1982",
    "Descartes wrote 'Je pense, donc je suis' in 1637", "soft" + ch(0xAD) + "hyphen and e" + ch(0x301) + " combining accent",
    "Read HTTPS://A.EXAMPLE/X and WWW.b.example now", " .?! ", "",
]


def test_r04_the_claim_key_table_the_worker_is_tested_against_is_the_contracts(c):
    """web/test/fixtures/claim-keys.json pins web/shared/claim.js to _typed and _claim_key. Rebuild it after a
    change to either helper: OUTVOTED_WRITE_FIXTURES=1 .venv/Scripts/python -m pytest tests/direct -k r04"""
    m = module(c)
    rows = [{"text": t, "typed": m._typed(t), "norm": m._norm_claim(m._typed(t)), "key": m._claim_key(m._typed(t))}
            for t in CLAIM_KEY_TEXTS]
    if os.environ.get("OUTVOTED_WRITE_FIXTURES") == "1":
        CLAIM_KEYS.write_text(json.dumps(rows, indent=1) + "\n", encoding="ascii", newline="\n")
    assert json.loads(CLAIM_KEYS.read_text(encoding="ascii")) == rows
    keys = {r["text"]: r["key"] for r in rows}
    flat = keys["The Earth is flat"]
    assert all(keys[t] == flat for t in CLAIM_KEY_TEXTS[:13])
    assert len({keys[t] for t in CLAIM_KEY_TEXTS[13:18]} | {flat}) == 6
    assert keys["The STRASSE is long"] == keys["The stra" + ch(0xDF) + "e is long"] == keys["The STRA" + ch(0x1E9E) + "E is long"]
