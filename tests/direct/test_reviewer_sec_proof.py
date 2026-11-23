"""Independent security review (reviewer file, not part of the product suite).
1. Random vectors: the contract's _keccak256 and _recover against eth_hash / eth_keys / eth_account.
2. Edge inputs for _recover.
3. A settle proof signed for "no extra links" must not authorise links.
"""
import os
import random

import pytest
from eth_account import Account
from eth_hash.auto import keccak
from eth_keys import keys

from outvoted_mocks import PROOF, mock_promise
from test_maker_proof import MORE, N, P, Relay, address, key, mod, relay, warp  # noqa: F401

pytestmark = pytest.mark.skipif(os.environ.get("OUTVOTED_BUILD") == "checks", reason="no promises")


def test_keccak_random_lengths(mod):
    rnd = random.Random(7)
    for n in list(range(0, 300)) + [135, 136, 137, 271, 272, 273, 1000, 4096]:
        data = rnd.randbytes(n)
        assert mod._keccak256(data) == keccak(data), n


def test_recover_random_vectors(mod):
    rnd = random.Random(11)
    for i in range(150):
        pk = keys.PrivateKey(rnd.randbytes(32))
        d = rnd.randbytes(32)
        sig = pk.sign_msg_hash(d)
        raw = sig.r.to_bytes(32, "big") + sig.s.to_bytes(32, "big") + bytes([sig.v + (27 if i % 2 else 0)])
        want = pk.public_key.to_canonical_address()
        assert mod._recover(d, raw) == want
        # the malleable twin is refused
        twin = sig.r.to_bytes(32, "big") + (N - sig.s).to_bytes(32, "big") + bytes([1 - sig.v])
        assert mod._recover(d, twin) is None
        # wrong v gives another address or None, never the signer
        other = raw[:64] + bytes([1 - sig.v])
        assert mod._recover(d, other) != want


def test_recover_edges(mod):
    d = bytes(32)
    one = (1).to_bytes(32, "big")
    for sig in (b"", bytes(64), bytes(65), bytes(66), one + bytes(32) + b"\x00", bytes(32) + one + b"\x00",
                N.to_bytes(32, "big") + one + b"\x00", one + N.to_bytes(32, "big") + b"\x00",
                one + (N // 2 + 1).to_bytes(32, "big") + b"\x00", one + one + b"\x02", one + one + b"\x1d",
                one + one + b"\x1a", one + one + b"\xff", (5).to_bytes(32, "big") + one + b"\x00",
                (b"\xff" * 32) + one + b"\x00", one + (b"\xff" * 32) + b"\x00"):
        assert mod._recover(d, sig) is None, sig.hex()
    # digest zero, digest >= N, digest all ones: compare with eth_keys
    rnd = random.Random(3)
    for d in (bytes(32), N.to_bytes(32, "big"), (N + 5).to_bytes(32, "big"), b"\xff" * 32, (N - 1).to_bytes(32, "big")):
        pk = keys.PrivateKey(rnd.randbytes(32))
        sig = pk.sign_msg_hash(d)
        raw = sig.r.to_bytes(32, "big") + sig.s.to_bytes(32, "big") + bytes([sig.v])
        assert mod._recover(d, raw) == pk.public_key.to_canonical_address()
    # random garbage signatures: same answer as eth_keys (or None where eth_keys refuses / high s)
    for i in range(200):
        d = rnd.randbytes(32)
        r, s, v = rnd.randrange(1, N), rnd.randrange(1, N // 2 + 1), rnd.randrange(2)
        raw = r.to_bytes(32, "big") + s.to_bytes(32, "big") + bytes([v])
        try:
            want = keys.Signature(vrs=(v, r, s)).recover_public_key_from_msg_hash(d).to_canonical_address()
        except Exception:
            want = None
        assert mod._recover(d, raw) == want, i


def test_settle_proof_for_no_links_cannot_carry_links(relay, direct_vm):
    """A proof the maker signed for settle_promise(id, []) is used by someone else with links of their choice."""
    k = key(1)
    pid = relay.make(k)
    mock_promise(direct_vm, "NOT_YET")
    warp(direct_vm, minutes=1)
    bare = relay.proof(k, "settle_promise", [str(pid)])  # the maker signed: this id, no extra links
    evil = "https://example.org/attacker-page"
    try:
        out = relay.c.settle_promise(pid, {evil: 1}, bare)
    except Exception as e:  # the correct behaviour: refused
        assert "bad_proof" in str(e) or "bad_url" in str(e)
        return
    urls = relay.c.get_promise(pid)["evidence_urls"]
    pytest.fail(f"accepted ({out}); links now on the promise under the maker's authority: {urls}")


def test_contract_refuses_a_proof_with_a_byte_order_mark(relay, direct_vm):
    """The Worker's parseProof (JS trim) accepts U+FEFF around a proof and forwards it; the contract does not."""
    k = key(1)
    args = ["", "I will launch the beta of myapp.xyz with working signup", PROOF, "2026-11-30"]
    sig = relay.proof(k, "make_promise", args)
    with direct_vm.expect_revert("bad_proof: The maker signature cannot be read."):
        relay.c.make_promise(*args, "\ufeff" + sig)


@pytest.mark.parametrize("links", [
    {"https://example.org/attacker-page": 1},
    ("https://example.org/attacker-page",),
    "https://example.org/attacker-page",
    ["https://example.org/a", 7],
    None,
])
def test_a_proof_with_links_that_are_not_a_list_of_strings_is_refused(relay, direct_vm, links):
    """With a proof, the links the contract uses are exactly the links that were signed (fix of SEC-1)."""
    k = key(1)
    pid = relay.make(k)
    mock_promise(direct_vm, "NOT_YET")
    warp(direct_vm, minutes=1)
    bare = relay.proof(k, "settle_promise", [str(pid)])
    with direct_vm.expect_revert("bad_proof"):  # "does not cover these links", or no match where the VM made a list of it
        relay.c.settle_promise(pid, links, bare)
    assert relay.c.get_promise(pid)["evidence_urls"] == []


def test_a_signed_settle_with_a_list_still_works_and_binds_the_links(relay, direct_vm):
    k = key(1)
    pid = relay.make(k)
    mock_promise(direct_vm, "NOT_YET")
    warp(direct_vm, minutes=1)
    assert relay.c.settle_promise(pid, [MORE], relay.proof(k, "settle_promise", [str(pid), MORE])) == "NOT_YET"
    assert relay.c.get_promise(pid)["evidence_urls"] == [PROOF, MORE]
    warp(direct_vm, minutes=1)
    with direct_vm.expect_revert("bad_proof"):
        relay.c.settle_promise(pid, [MORE], relay.proof(k, "settle_promise", [str(pid)]))
