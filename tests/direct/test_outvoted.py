"""End-to-end flows of the v2 contract. Topic files: test_identity (BN-03), test_evidence (BN-04),
test_storage and test_layout_compat (BN-08), test_consensus (BN-09), test_promises (BN-09, BN-17)."""
import hashlib
import sys

import pytest

from outvoted_mocks import (CLAIM, POST_ID, TYPED, hex_of, mock_all, mock_extract, mock_judge, mock_post,
                            mock_search, mock_validator_side, mock_vote, rss)


def test_check_post_end_to_end(c, direct_vm, direct_alice, leader_out, vote):
    text = "BREAKING: SEC just approved the SOL ETF &amp; it's over"
    mock_post(direct_vm, "jack", text)
    mock_all(direct_vm)
    cid = c.check_post("https://twitter.com/CryptoGuy/status/1853000000000000000?s=20", [], False)
    assert cid == 1
    v = c.get_check(cid)
    assert v == {
        "id": 1, "post_id": POST_ID, "post_url": f"https://x.com/i/status/{POST_ID}", "author": "jack",
        "lang": "en", "claim": CLAIM, "query": "SEC spot SOL ETF", "verdict": "FALSE", "confidence": "high",
        "summary": "False: the SEC rejected it on 3 November", "reasoning": "Reuters reports a rejection [N1].",
        "sources": [
            {"id": "N1", "title": "SEC rejects spot ETF application", "outlet": "Reuters",
             "url": "https://news.google.com/rss/articles/AAA?oc=5"},
            {"id": "W1", "title": "Wikipedia: Spot ETF", "outlet": "Wikipedia", "url": "https://en.wikipedia.org/wiki/Spot_ETF"}],
        "evidence_count": 4, "flags": {"has_media": False, "truncated": False}, "prev_id": 0,
        "requested_by": hex_of(direct_alice), "created_at": "2026-11-09T12:00:00+00:00", "extra": {},
    }
    assert leader_out()["text_hash"] == hashlib.sha256(
        "BREAKING: SEC just approved the SOL ETF & it's over".encode()).hexdigest()
    direct_vm.clear_mocks()
    mock_post(direct_vm, "jack", text)
    mock_validator_side(direct_vm, "MISLEADING", post=False)
    assert vote() is True


def test_check_claim_typed_with_a_user_page(c, direct_vm, net):
    mock_search(direct_vm)
    direct_vm.mock_web(r"blog\.example", {"status": 200, "body": "My blog says the ETF was approved."})
    mock_extract(direct_vm)
    mock_judge(direct_vm, "MISLEADING", short="only a blog says so", ids=("U1", "N1"))
    v = c.get_check(c.check_claim(TYPED, ["https://blog.example/post"], False))
    assert v["verdict"] == "MISLEADING" and v["post_id"] == "" and v["post_url"] == "" and v["author"] == ""
    assert v["claim"] == TYPED
    assert v["sources"][0] == {"id": "U1", "title": "Page given by the requester", "outlet": "blog.example",
                               "url": "https://blog.example/post"}
    assert v["extra"] == {"source_urls": ["https://blog.example/post"]}
    assert net.renders == ["https://blog.example/post"]


def test_a_typed_claim_with_a_link_still_gets_a_clean_query(c, direct_vm, leader_out, vote):
    mock_search(direct_vm)
    mock_extract(direct_vm, query="")  # the model wrote no query: the claim itself is used, without links
    mock_judge(direct_vm)
    typed = "The SEC approved it, says https://news.example/sec-etf today"
    c.check_claim(typed, [], False)  # C-08: the claim is stored without the link too
    assert leader_out()["claim"] == "The SEC approved it, says today"
    assert leader_out()["query"] == "The SEC approved it, says today"
    direct_vm.clear_mocks()
    mock_search(direct_vm)
    mock_vote(direct_vm, "FALSE")
    assert vote() is True


def test_a_typed_claim_that_is_only_a_link_is_not_checkable(c, direct_vm, net):
    mock_extract(direct_vm, query="")
    with direct_vm.expect_revert("too_short: "):  # C-08: links are left out before anything else, so nothing is left
        c.check_claim("https://news.example/some-article-about-the-sec", [], False)
    assert net.prompts == []
    m = sys.modules[type(object.__getattribute__(c, "_instance")).__module__]
    # The extraction keeps its own guard for a claim whose query would be empty.
    assert m._norm_extract({"checkable": True, "query": ""}, "https://news.example/some-article") == {
        "error": "not_checkable"}


def test_search_failure_still_produces_an_honest_verdict(c, direct_vm):
    direct_vm.mock_web(r"news\.google\.com", {"status": 503, "body": ""})
    direct_vm.mock_web(r"wikipedia\.org", {"status": 500, "body": ""})
    mock_extract(direct_vm)
    mock_judge(direct_vm, "FALSE", ids=("N1",))  # cites evidence that was never fetched
    v = c.get_check(c.check_claim(TYPED, [], False))
    assert v["verdict"] == "UNVERIFIABLE" and v["sources"] == [] and v["evidence_count"] == 0
    assert v["summary"] == "Not enough evidence: the SEC rejected it on 3 November"


def test_input_errors_carry_codes(c, direct_vm):
    for bad in ("https://example.com/a/status/1", "x.com/a/status/1", "https://x.com/a", ""):
        with direct_vm.expect_revert("bad_url: "):
            c.check_post(bad, [], False)
    with direct_vm.expect_revert("too_short: "):
        c.check_claim("BTC up", [], False)
    with direct_vm.expect_revert("bad_url: Links must be public https:// pages."):
        c.check_claim("The moon landing happened in 1969", ["http://insecure.example"], False)
    with direct_vm.expect_revert("bad_url: At most 3 links"):
        c.check_claim("The moon landing happened in 1969", [f"https://e.example/{i}" for i in range(4)], False)


@pytest.mark.parametrize("bad", [
    "https://127.0.0.1/x", "https://localhost/x", "https://printer.local/x", "http://a.example/x",
    "https://10.0.0.1/admin", "https://127.1/x", "https://[::1]/x", "https://user:pw@a.example/x",
    "https://a.example/" + "x" * 2001,
    "https://localhost./x", "https://printer.local./x", "https://127.0.0.1./x",  # a trailing dot is the same host
])
def test_private_or_odd_links_are_rejected(c, direct_vm, bad):
    with direct_vm.expect_revert("bad_url: "):
        c.check_claim("The moon landing happened in 1969", [bad], False)


def test_missing_ids(c, direct_vm):
    for bad in (0, 1, -1, 10**80):
        with direct_vm.expect_revert("no_such_check: "):
            c.get_check(bad)
    for bad in (0, 7):
        with direct_vm.expect_revert("no_such_promise: "):
            c.get_promise(bad)
        with direct_vm.expect_revert("no_such_promise: "):
            c.verify_code(bad)


def test_get_checks_newest_first(c, direct_vm):
    mock_all(direct_vm)
    for i in range(3):
        c.check_claim(f"The SEC approved the SOL ETF on day {i + 1}", [], False)
    assert [x["id"] for x in c.get_checks(0, 10)] == [3, 2, 1]
    assert [x["id"] for x in c.get_checks(2, 1)] == [2]
    assert [x["id"] for x in c.get_checks(9, 2)] == [3, 2]
    assert c.get_checks(0, 10)[0]["verdict"] == "FALSE"


def test_stats_after_activity(c, direct_vm):
    mock_all(direct_vm)
    c.check_claim(TYPED, [], False)
    c.make_promise("", "I will launch the beta of myapp.xyz with signup", "https://myapp.xyz", "2026-11-30")
    assert c.stats() == {
        "first_id": 1, "checks": 1, "promises": 1, "latest_check_id": 1, "latest_promise_id": 1,
        "verdicts": {"TRUE": 0, "FALSE": 1, "MISLEADING": 0, "UNVERIFIABLE": 0},
        "promise_status": {"OPEN": 1, "KEPT": 0, "BROKEN": 0, "UNCLEAR": 0},
    }


def test_more_than_eight_news_items_are_capped_and_ids_follow(c, direct_vm):
    items = [(f"Story {i}", f"https://news.google.com/rss/articles/S{i}", "Outlet", "https://outlet.example") for i in range(12)]
    mock_search(direct_vm, news=rss(*items))
    mock_extract(direct_vm)
    mock_judge(direct_vm, ids=("N8", "N9", "W3"), reasoning="Story 7 says so [N8], [N9] and [W3] do not exist.")
    v = c.get_check(c.check_claim(TYPED, [], False))
    assert [s["id"] for s in v["sources"]] == ["N8"]  # N9 and W3 were never evidence
    assert v["sources"][0]["url"] == "https://news.google.com/rss/articles/S7"
    assert v["evidence_count"] == 8 + 2
