"""BN-08: header, ids that start at start_id, paging, no duplicate checks, and a free second panel."""
from pathlib import Path

import pytest

from outvoted_mocks import CLAIM, POST_ID, POST_URL, TYPED, mock_all, mock_post

from twin import SOURCE, V2_HEADER, V3_HEADER, build, twin_source

CONTRACT = build()  # the GenVM v0.2.16 twin the tests run (tests/direct/twin.py)
CHECK_KEYS = ["id", "post_id", "post_url", "author", "lang", "claim", "query", "verdict", "confidence", "summary",
              "reasoning", "sources", "evidence_count", "flags", "prev_id", "requested_by", "created_at", "extra"]
PROMISE_KEYS = ["id", "maker", "handle", "handle_verified", "text", "proof_url", "deadline", "status", "reasoning",
                "evidence_urls", "created_at", "last_try_at", "last_result", "settled_at", "extra"]


def test_bn08_header_lines():
    # T-01: Bradbury refuses the v0.2.16 header and runner. Since its Phase 3 redeploy (24 November 2026, GenVM
    # v0.4) it also refuses the v0.3 runner (py-genlayer:babwp9t3...: "invalid_contract runner malformed"), so the
    # source carries the v0.4 header and the runner hash that live Phase 3 contracts use (docs/testnet.md).
    lines = SOURCE.read_text(encoding="utf-8").split("\n")
    assert lines[0] == "# v0.4.0"
    assert lines[1] == '# { "Depends": "py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0" }'
    assert not lines[2].startswith("#")  # a comment right after the Depends line is rejected
    twin = CONTRACT.read_text(encoding="utf-8").split("\n")
    assert twin[0] == "# v0.2.16"
    assert twin[1] == '# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }'
    assert not twin[2].startswith("#")  # studionet rejects a comment right after the Depends line


def test_t01_the_source_uses_the_v03_sdk_and_the_twin_differs_only_in_sdk_plumbing():
    src = SOURCE.read_text(encoding="utf-8")
    assert "from genlayer import *" not in src and "run_nondet_unsafe" not in src and "(gl.Contract)" not in src
    assert "import genlayer as gl\n" in src and "class Outvoted(gl.contract.Contract):" in src
    assert src.count("gl.vm.run_nondet(") == 3
    twin = twin_source(src)
    assert twin == CONTRACT.read_text(encoding="utf-8")
    a, b = src.split("\n"), twin.split("\n")
    assert len(a) == len(b) + 2  # the import block is 3 lines in the source and 1 in the twin
    changed = [x for x, y in zip(a[:4], b[:4]) if x != y] + [x for x, y in zip(a[6:], b[4:]) if x != y]
    # 2 header lines, the first import line, the class line and the 3 consensus calls: nothing else differs
    assert len(changed) == 7
    assert sum("gl.vm.run_nondet(" in x for x in changed) == 3 and sum("gl.contract.Contract" in x for x in changed) == 1
    with pytest.raises(ValueError):
        twin_source(src.replace("gl.vm.run_nondet(", "gl.vm.run_nondet_default(", 1))
    with pytest.raises(ValueError):
        twin_source(src.replace(V3_HEADER, V2_HEADER))


def test_bn08_contract_source_is_plain_ascii():
    # The test loader reads the header with the machine's locale codec (a Windows code page here). Plain ASCII
    # reads the same in every code page; the contract builds special characters from code points.
    SOURCE.read_bytes().decode("ascii")
    CONTRACT.read_bytes().decode("ascii")


def test_bn08_ids_start_at_start_id(deploy, direct_vm):
    c = deploy(1001)
    assert c.stats()["first_id"] == 1001 and c.stats()["checks"] == 0 and c.stats()["latest_check_id"] == 0
    mock_all(direct_vm)
    assert c.check_claim(TYPED, [], False) == 1001
    assert c.make_promise("alice", "I will launch the beta of myapp.xyz", "https://myapp.xyz", "2026-11-30") == 1001
    assert c.verify_code(1001).startswith("outvoted-1001-")
    with direct_vm.expect_revert("no_such_check: "):
        c.get_check(1000)
    with direct_vm.expect_revert("no_such_promise: "):
        c.get_promise(1000)
    s = c.stats()
    assert (s["checks"], s["promises"], s["latest_check_id"], s["latest_promise_id"]) == (1, 1, 1001, 1001)


def test_bn08_start_id_must_be_positive(direct_vm, direct_deploy):
    with direct_vm.expect_revert("bad_start_id: "):
        direct_deploy(str(CONTRACT), 0)


def test_bn08_get_checks_paging_stops_at_first_id(deploy, direct_vm):
    c = deploy(101)
    mock_all(direct_vm)
    for i in range(3):
        direct_vm.warp(f"2026-11-09T12:{i}0:00Z")  # C-06: one promise every 10 minutes per maker
        c.check_claim(f"The SEC approved the SOL ETF on day {i + 1}", [], False)
        c.make_promise("", f"I will ship release {i + 1} of myapp.xyz", "https://myapp.xyz", "2026-11-30")
    ids = lambda rows: [r["id"] for r in rows]  # noqa: E731
    assert ids(c.get_checks(0, 10)) == [103, 102, 101]
    assert ids(c.get_checks(102, 10)) == [102, 101]
    assert ids(c.get_checks(0, 2)) == [103, 102]
    assert ids(c.get_checks(500, 1)) == [103]
    assert ids(c.get_checks(0, 0)) == [103]
    assert c.get_checks(100, 10) == [] and c.get_checks(1, 10) == []
    assert ids(c.get_promises(0, 50)) == [103, 102, 101] and c.get_promises(100, 5) == []


def test_bn08_get_checks_returns_at_most_50(c, direct_vm):
    mock_all(direct_vm)
    for i in range(52):
        c.check_claim(f"Claim number {i} about the SOL ETF approval", [], False)
    page = c.get_checks(0, 500)
    assert len(page) == 50 and page[0]["id"] == 52 and page[-1]["id"] == 3


def test_bn08_dedup_returns_the_same_id_without_a_model_call(c, direct_vm, net):
    mock_post(direct_vm)
    mock_all(direct_vm)
    assert c.check_post(POST_URL, [], False) == 1
    direct_vm.clear_mocks()  # no mocks now: any fetch or model call would show up below
    net.reset()
    validators = len(direct_vm._captured_validators)
    assert c.check_post(f"https://twitter.com/someone/status/{POST_ID}?s=20", [], False) == 1
    assert net.urls == [] and net.prompts == [] and len(direct_vm._captured_validators) == validators
    assert c.stats()["checks"] == 1


def test_bn08_the_same_typed_claim_is_answered_from_storage(c, direct_vm, net):
    mock_all(direct_vm)
    cid = c.check_claim(TYPED, [], False)
    net.reset()
    assert c.check_claim("  the sec APPROVED the SOL ETF yesterday. ", [], False) == cid
    assert net.prompts == []
    assert c.find_claim("The SEC approved the SOL ETF yesterday!")["id"] == cid
    assert c.find_claim("Some claim nobody checked yet") == {}


def test_bn08_new_source_links_make_a_new_linked_check(c, direct_vm):
    mock_all(direct_vm)
    direct_vm.mock_web(r"blog\.example", {"status": 200, "body": "A blog post."})
    first = c.check_claim(TYPED, ["https://blog.example/a"], False)
    assert c.check_claim(TYPED, ["https://blog.example/a"], False) == first  # nothing new
    assert c.check_claim(TYPED, [], False) == first
    # C-01: within the hour a new link is answered from storage too (test_audit.py)
    assert c.check_claim(TYPED, ["https://blog.example/a", "https://blog.example/b"], False) == first
    direct_vm.warp("2026-11-09T13:00:00Z")
    assert c.check_claim(TYPED, ["https://blog.example/a"], False) == first  # still nothing new
    second = c.check_claim(TYPED, ["https://blog.example/a", "https://blog.example/b"], False)
    assert second == first + 1 and c.get_check(second)["prev_id"] == first
    assert c.find_claim(TYPED)["id"] == second


def test_bn08_rechecks_after_24_hours(c, direct_vm):
    mock_post(direct_vm)
    mock_all(direct_vm)
    assert c.check_post(POST_URL, [], False) == 1
    direct_vm.warp("2026-11-10T11:59:00Z")
    assert c.check_post(POST_URL, [], False) == 1
    direct_vm.warp("2026-11-10T12:00:00Z")
    assert c.check_post(POST_URL, [], False) == 2
    v = c.find_post(POST_URL)
    assert v["id"] == 2 and v["prev_id"] == 1


def test_bn08_an_unverifiable_answer_can_be_rechecked_after_an_hour(c, direct_vm):
    mock_all(direct_vm, "UNVERIFIABLE", ids=())
    first = c.check_claim(TYPED, [], False)
    direct_vm.warp("2026-11-09T12:59:00Z")
    assert c.check_claim(TYPED, [], False) == first
    direct_vm.warp("2026-11-09T13:00:00Z")
    direct_vm.clear_mocks()
    mock_all(direct_vm, "FALSE")
    second = c.check_claim(TYPED, [], False)
    assert second == first + 1 and c.get_check(second)["prev_id"] == first
    assert c.stats()["verdicts"] == {"TRUE": 0, "FALSE": 1, "MISLEADING": 0, "UNVERIFIABLE": 1}


def test_bn08_second_opinion_within_an_hour_is_refused(c, direct_vm, net):
    mock_post(direct_vm)
    mock_all(direct_vm)
    assert c.check_post(POST_URL, [], False) == 1
    direct_vm.warp("2026-11-09T12:30:00Z")
    net.reset()
    with direct_vm.expect_revert("second_opinion_too_soon: "):
        c.check_post(POST_URL, [], True)
    assert net.prompts == []
    direct_vm.warp("2026-11-09T13:05:00Z")
    direct_vm.clear_mocks()
    mock_post(direct_vm)
    mock_all(direct_vm, "MISLEADING")
    assert c.check_post(POST_URL, [], False) == 1  # without second_opinion: still the answer we have
    assert c.check_post(POST_URL, [], True) == 2  # a second panel, linked to the first
    assert c.get_check(2)["prev_id"] == 1 and c.get_check(2)["verdict"] == "MISLEADING"
    with direct_vm.expect_revert("second_opinion_too_soon: "):
        c.check_post(POST_URL, [], True)


def test_bn08_find_post_and_find_claim_answer_empty_when_unknown(c):
    assert c.find_post(POST_URL) == {}
    assert c.find_claim(CLAIM) == {}


def test_bn08_check_dict_keys_in_order(c, direct_vm):
    mock_post(direct_vm)
    mock_all(direct_vm)
    assert list(c.get_check(c.check_post(POST_URL, [], False))) == CHECK_KEYS
    assert list(c.get_checks(0, 1)[0]) == CHECK_KEYS
    assert list(c.find_post(POST_URL)) == CHECK_KEYS


def test_bn08_promise_dict_keys_in_order(c):
    pid = c.make_promise("@alice", "I will launch the beta of myapp.xyz", "https://myapp.xyz", "2026-11-30")
    p = c.get_promise(pid)
    assert list(p) == PROMISE_KEYS
    assert (p["handle"], p["handle_verified"], p["status"], p["last_result"], p["extra"]) == ("alice", False, "OPEN", "", {})
    assert list(c.get_promises(0, 1)[0]) == PROMISE_KEYS


def test_bn08_stats_shape(c):
    assert c.stats() == {
        "first_id": 1, "checks": 0, "promises": 0, "latest_check_id": 0, "latest_promise_id": 0,
        "verdicts": {"TRUE": 0, "FALSE": 0, "MISLEADING": 0, "UNVERIFIABLE": 0},
        "promise_status": {"OPEN": 0, "KEPT": 0, "BROKEN": 0, "UNCLEAR": 0},
    }


@pytest.mark.parametrize("label", ["TRUE", "FALSE", "MISLEADING"])
def test_bn08_verdict_counts_follow_the_stored_label(c, direct_vm, label):
    mock_all(direct_vm, label)
    c.check_claim(TYPED, [], False)
    assert c.stats()["verdicts"] == {k: int(k == label) for k in ("TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE")}
