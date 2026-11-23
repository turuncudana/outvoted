"""REVIEWER (integration lens). Not product code.

The contract side of the cross-check. web/test/reviewer-int-crosscheck.test.mjs runs the site's own code
(src/chain.js, src/relay.js, src/write.js with genlayer-js 1.1.8) against the real Worker routes and saves the
exact argument lists the Worker hands to the network. This file feeds those lists to the contract.
The web test writes web/test/.out/reviewer-int-crosscheck.json (git-ignored, new on every run). When that
file is there it is used, so run the web test first to check today's code on both sides; otherwise the
committed copy of one run, web/test/fixtures/reviewer-int-crosscheck.json, is used. The clock is set from
the file's made_at_ms, so neither goes stale.
"""
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

from outvoted_mocks import mock_promise

_TEST = Path(__file__).resolve().parents[2] / "web" / "test"
_FRESH = _TEST / ".out" / "reviewer-int-crosscheck.json"
FIXTURE = _FRESH if _FRESH.exists() else _TEST / "fixtures" / "reviewer-int-crosscheck.json"

pytestmark = pytest.mark.skipif(os.environ.get("OUTVOTED_BUILD") == "checks" or not FIXTURE.exists(),
                                reason="needs the promises side and the fixture written by the web test")


def test_what_the_site_signs_and_the_worker_forwards_is_accepted_by_the_contract(deploy, direct_vm, direct_bob):
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    direct_vm._chain_id = data["chain_id"]
    c = deploy(100001)
    from genlayer.py.types import Address
    gl = sys.modules["genlayer.gl"]
    gl.message = gl.message._replace(contract_address=Address(bytes.fromhex(data["contract"][2:])))
    direct_vm.sender = direct_bob  # the relay
    now = datetime.fromtimestamp(data["made_at_ms"] // 1000 + 90, tz=timezone.utc)  # 90 s later: a check's wait
    direct_vm.warp(now.strftime("%Y-%m-%dT%H:%M:%SZ"))
    assert c.proof_domain() == f"{data['chain_id']}:{data['contract'].lower()}"

    make, settle, settle_bare = data["sends"]
    assert make["method"] == "make_promise" and settle["method"] == "settle_promise"
    pid = c.make_promise(*make["args"])
    p = c.get_promise(pid)
    assert pid == 100001 and p["maker"] == data["maker"]
    assert c.verify_code(pid) == f"outvoted-100001-{data['maker'][2:8].lower()}"

    mock_promise(direct_vm, "NOT_YET")
    with direct_vm.expect_revert("maker_only: "):
        c.settle_promise(settle["args"][0], settle["args"][1], "")
    assert c.settle_promise(*settle["args"]) == "NOT_YET"
    assert c.get_promise(pid)["evidence_urls"][-1] == "https://example.org/more"
    # The maker's second request skips the cooldown.
    assert c.settle_promise(*settle_bare["args"]) == "NOT_YET"
