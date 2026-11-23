"""The maker proof (docs/relay-design.md 1.3 and 2): a relay sends the transaction, the maker's own key signs who
the maker is, and the promises contract recovers the signer itself with plain Python secp256k1 and Keccak-256.

Nothing here is signed or hashed with the contract's own code. Signatures come from eth_account, hashes from
eth_hash and hashlib, recovered addresses are compared with eth_keys, and the two fixed vectors are the ones of
section 1.4 of the design (eth_account and viem gave the same bytes).
"""
import hashlib
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest
from eth_account import Account
from eth_account.messages import encode_defunct
from eth_hash.auto import keccak
from eth_keys import keys

from outvoted_mocks import PROOF, hex_of, mock_promise

# The checks contract has no promise side at all, so there is nothing of this file to run against it.
pytestmark = pytest.mark.skipif(os.environ.get("OUTVOTED_BUILD") == "checks",
                                reason="the checks build has no promises and no maker proof")

CHAIN = 4221
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
P = 2**256 - 2**32 - 977
TEXT = "I will launch the beta of myapp.xyz with working signup"
DEADLINE = "2026-11-30"
MORE = "https://example.org/more"

# Section 1.4 of the design.
V_KEY = "0x" + "11" * 32
V_ADDRESS = "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A"
V_CONTRACT = "0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a"
V1_ARGS = ["jack", "I will publish the source code under an open licence", "https://example.org/proof", "2026-12-31"]
V1_AT = 1794480000000
V1_MESSAGE = ("Outvoted maker proof 1\nchain 4221\ncontract 0x8da927f27db06371c078b4aba32dcb33ca3e437a\n"
              "method make_promise\nargs c16a075d740f15c7e9652a082454ec8a101baf82e3587f38cb221191995cca0e\n"
              "at 1794480000000")
V1_SIG = ("0x92e3bc1c5acd902c47238536952d42195c8501dd3e962b47808fb505ff7300500c71880dcdfdf16f3e4b3179f449b420936f"
          "7965fb14e9e5f521e3966b4e1eb01c")
V1_PROOF = f"0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a:{V1_AT}:{V1_SIG}"
V2_ARGS = ["100001", "https://example.org/more"]
V2_AT = 1794480000001
V2_MESSAGE = ("Outvoted maker proof 1\nchain 4221\ncontract 0x8da927f27db06371c078b4aba32dcb33ca3e437a\n"
              "method settle_promise\nargs 2959014ac2ace9a8afed9589a297c7b8ab4947ea3c824cbb66bacd7dcdfd733c\n"
              "at 1794480000001")
V2_SIG = ("0xbcc2f59207d84bdf370fe6f0aa804a2b90b10184147d85482697adc3bb55707b15ff70f53ae83177adc9f60b6db4af47440f"
          "6b4ffdc6adfd985355463b2c3c8e1c")


# ---------------------------------------------------------------- independent signing


def key(i: int) -> str:
    """A fixed test key: nothing here holds funds anywhere."""
    return "0x" + hashlib.sha256(f"outvoted test key {i}".encode()).hexdigest()


def address(k: str) -> str:
    return Account.from_key(k).address


def sha(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def message(chain, contract, method, args, at) -> str:
    """The six lines of section 1.3, written here from the design, not taken from the contract."""
    return "\n".join(["Outvoted maker proof 1", f"chain {chain}", f"contract {contract.lower()}", f"method {method}",
                      f"args {sha(''.join(sha(a) for a in args))}", f"at {at}"])


def sign(k: str, text: str) -> str:
    return "0x" + bytes(Account.sign_message(encode_defunct(text=text), k).signature).hex()


def digest(text: str) -> bytes:
    body = text.encode("utf-8")
    return keccak(b"\x19Ethereum Signed Message:\n" + str(len(body)).encode() + body)


def other_form(sig: str) -> str:
    """The same signature in its high-s form: s becomes N - s and v flips. Mathematically valid, not canonical."""
    raw = bytes.fromhex(sig[2:])
    s = N - int.from_bytes(raw[32:64], "big")
    v = raw[64] - 27 if raw[64] >= 27 else raw[64]
    return "0x" + (raw[:32] + s.to_bytes(32, "big") + bytes([27 + (1 - v)])).hex()


def ms(vm) -> int:
    """The VM's clock in milliseconds since 1970."""
    return int(datetime.fromisoformat(vm._datetime.replace("Z", "+00:00")).timestamp() * 1000)


def warp(vm, **delta):
    now = datetime.fromisoformat(vm._datetime.replace("Z", "+00:00")) + timedelta(**delta)
    vm.warp(now.strftime("%Y-%m-%dT%H:%M:%SZ"))


class Relay:
    """A contract on chain 4221 whose transactions are all sent by one relay address (direct_bob)."""

    def __init__(self, c, vm, relay):
        self.c, self.vm, self.relay = c, vm, relay
        self.chain, self.contract = c.proof_domain().split(":")
        self.chain = int(self.chain)

    def proof(self, k, method, args, at=None, chain=None, contract=None, maker=None) -> str:
        at = ms(self.vm) if at is None else at
        text = message(self.chain if chain is None else chain, contract or self.contract, method, args, at)
        return f"{(maker or address(k)).lower()}:{at}:{sign(k, text)}"

    def make(self, k, handle="", text=TEXT, proof_url=PROOF, deadline=DEADLINE, **kw) -> int:
        sig = self.proof(k, "make_promise", [handle, text, proof_url, deadline], **kw)
        return self.c.make_promise(handle, text, proof_url, deadline, sig)

    def settle(self, k, pid, urls=(), **kw) -> str:
        sig = self.proof(k, "settle_promise", [str(pid), *urls], **kw)
        return self.c.settle_promise(pid, list(urls), sig)

    def makers(self, addr) -> str:
        inst = object.__getattribute__(self.c, "_instance")
        return inst.makers.get(addr.lower(), "")


@pytest.fixture
def relay(deploy, direct_vm, direct_bob):
    direct_vm._chain_id = CHAIN
    c = deploy(1)
    direct_vm.sender = direct_bob  # from here on every transaction comes from the relay
    return Relay(c, direct_vm, direct_bob)


@pytest.fixture
def mod(c):
    return sys.modules[type(object.__getattribute__(c, "_instance")).__module__]


# ---------------------------------------------------------------- 1. Keccak-256


@pytest.mark.parametrize("n", [0, 1, 55, 135, 136, 137, 272, 1000])
def test_keccak256_matches_eth_hash(mod, n):
    data = bytes((i * 31 + n) % 256 for i in range(n))
    assert mod._keccak256(data) == keccak(data)


def test_keccak256_is_not_sha3(mod):
    assert mod._keccak256(b"").hex() == "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
    assert mod._keccak256(b"") != hashlib.sha3_256(b"").digest()


# ---------------------------------------------------------------- 2. the vectors of the design


@pytest.mark.parametrize("method,args,at,text,sig", [
    ("make_promise", V1_ARGS, V1_AT, V1_MESSAGE, V1_SIG),
    ("settle_promise", V2_ARGS, V2_AT, V2_MESSAGE, V2_SIG),
])
def test_the_design_vectors(mod, method, args, at, text, sig):
    assert mod._proof_message(CHAIN, V_CONTRACT, method, args, at) == text
    assert mod._proof_digest(text) == digest(text)
    assert mod._recover(mod._proof_digest(text), bytes.fromhex(sig[2:])).hex() == V_ADDRESS[2:].lower()
    # The vectors are what two independent libraries produce for this key.
    assert address(V_KEY) == V_ADDRESS and sign(V_KEY, text) == sig
    assert message(CHAIN, V_CONTRACT, method, args, at) == text


def test_the_proof_pattern_reads_vector_1(mod):
    m = mod.PROOF_RE.match(V1_PROOF)
    assert m and m[1] == V_ADDRESS.lower() and int(m[2]) == V1_AT and "0x" + m[3] == V1_SIG
    assert mod.PROOF_PREFIX == "Outvoted maker proof 1"
    assert (mod.PROOF_MAX_AGE_MS, mod.PROOF_MAX_AHEAD_MS) == (30 * 60 * 1000, 10 * 60 * 1000)


def test_an_argument_list_never_shares_a_digest_with_another_split_of_the_same_text(mod):
    a = mod._proof_message(CHAIN, V_CONTRACT, "make_promise", ["ab", "c", "d", "e"], 1)
    b = mod._proof_message(CHAIN, V_CONTRACT, "make_promise", ["a", "bc", "d", "e"], 1)
    assert a != b


# ---------------------------------------------------------------- 3. random keys


def test_recover_agrees_with_eth_account_and_eth_keys_for_thirty_keys(mod):
    for i in range(30):
        k = key(i)
        text = message(CHAIN, V_CONTRACT, "make_promise", [f"h{i}", TEXT + str(i), PROOF, DEADLINE], V1_AT + i)
        sig = bytes.fromhex(sign(k, text)[2:])
        d = digest(text)
        got = mod._recover(d, sig)
        assert got.hex() == address(k)[2:].lower()
        vrs = keys.Signature(sig[:64] + bytes([sig[64] - 27]))
        assert got == vrs.recover_public_key_from_msg_hash(d).to_canonical_address()
        # v as 0 or 1 is the same signature.
        assert mod._recover(d, sig[:64] + bytes([sig[64] - 27])) == got
        # One flipped bit, in the digest or in the signature, never recovers to the key.
        flipped = bytearray(sig)
        flipped[(i * 7) % 64] ^= 1 << (i % 8)
        wrong = mod._recover(d, bytes(flipped))
        assert wrong is None or wrong.hex() != address(k)[2:].lower()
        d2 = bytearray(d)
        d2[i % 32] ^= 1 << (i % 8)
        assert mod._recover(bytes(d2), sig).hex() != address(k)[2:].lower()


# ---------------------------------------------------------------- 4. signatures that are refused


def test_recover_refuses_malformed_and_non_canonical_signatures(mod):
    d = digest(V1_MESSAGE)
    sig = bytes.fromhex(V1_SIG[2:])
    r, s, v = sig[:32], sig[32:64], sig[64]
    assert mod._recover(d, sig).hex() == V_ADDRESS[2:].lower()
    assert mod._recover(d, sig[:64]) is None  # 64 bytes
    assert mod._recover(d, sig + b"\x1b") is None  # 66 bytes
    assert mod._recover(d, b"") is None
    for bad_v in (2, 3, 26, 29, 30, 255):
        assert mod._recover(d, r + s + bytes([bad_v])) is None, bad_v
    zero = bytes(32)
    assert mod._recover(d, zero + s + bytes([v])) is None  # r = 0
    assert mod._recover(d, r + zero + bytes([v])) is None  # s = 0
    assert mod._recover(d, N.to_bytes(32, "big") + s + bytes([v])) is None  # r = N
    assert mod._recover(d, b"\xff" * 32 + s + bytes([v])) is None  # r above N
    assert mod._recover(d, r + N.to_bytes(32, "big") + bytes([v])) is None  # s = N
    # High s: the other form of the same signature. A library that accepts it recovers the same key.
    high = bytes.fromhex(other_form(V1_SIG)[2:])
    assert int.from_bytes(high[32:64], "big") > N // 2
    assert keys.Signature(high[:64] + bytes([high[64] - 27])).recover_public_key_from_msg_hash(d) \
        .to_checksum_address() == V_ADDRESS
    assert mod._recover(d, high) is None
    assert mod._recover(d, high[:64] + bytes([v])) is None  # high s with the original v
    # The largest s that is still accepted is N // 2.
    half = (N // 2).to_bytes(32, "big")
    assert mod._recover(d, r + half + bytes([v])) is not None
    assert mod._recover(d, r + (N // 2 + 1).to_bytes(32, "big") + bytes([v])) is None
    # An r that is not the x of any point on the curve.
    off = next(x for x in range(1, 50) if pow(pow(x, 3, P) + 7, (P - 1) // 2, P) != 1)
    assert mod._recover(d, off.to_bytes(32, "big") + s + bytes([v])) is None


# ---------------------------------------------------------------- 5. end to end through a relay


def test_proof_domain_names_the_chain_and_this_contract(relay, direct_vm):
    from genlayer.py.types import Address
    raw = direct_vm._contract_address
    want = Address(raw.as_bytes if hasattr(raw, "as_bytes") else bytes(raw)).as_hex.lower()
    assert relay.c.proof_domain() == f"{CHAIN}:{want}"
    assert relay.contract.startswith("0x") and len(relay.contract) == 42 and relay.contract == relay.contract.lower()


def test_a_signed_promise_belongs_to_the_signer_not_to_the_relay(relay, direct_bob):
    k = key(1)
    pid = relay.make(k, handle="@Alice")
    p = relay.c.get_promise(pid)
    assert p["maker"] == address(k)  # the same checksummed form as an unsigned promise
    assert p["maker"] != hex_of(direct_bob)
    assert (p["handle"], p["text"], p["proof_url"], p["deadline"], p["status"]) == ("alice", TEXT, PROOF, DEADLINE, "OPEN")
    assert relay.c.verify_code(pid) == f"outvoted-{pid}-{address(k)[2:8].lower()}"
    assert relay.makers(hex_of(direct_bob)) == ""  # the relay made nothing
    assert '"open":1' in relay.makers(address(k)).replace(" ", "")
    assert relay.c.stats()["promise_status"]["OPEN"] == 1


def test_the_proof_binds_the_arguments_as_sent_before_the_contract_cleans_them(relay):
    k = key(1)
    raw = "  I will launch   the beta of myapp.xyz with working signup https://spam.example  "
    pid = relay.make(k, handle="@Alice", text=raw, deadline=" 2026-11-30 ")
    p = relay.c.get_promise(pid)
    assert p["maker"] == address(k) and p["handle"] == "alice" and p["deadline"] == "2026-11-30"
    assert "spam.example" not in p["text"]


def test_an_unsigned_call_keeps_the_sender_as_maker(relay, direct_bob, direct_alice, direct_vm):
    pid = relay.c.make_promise("", TEXT, PROOF, DEADLINE)  # four arguments, as on studionet today
    assert relay.c.get_promise(pid)["maker"] == hex_of(direct_bob)
    direct_vm.sender = direct_alice
    pid2 = relay.c.make_promise("", TEXT, PROOF, DEADLINE, "")  # the full list of a fee network, without a proof
    assert relay.c.get_promise(pid2)["maker"] == hex_of(direct_alice)
    assert relay.c.verify_code(pid2) == f"outvoted-{pid2}-{hex_of(direct_alice)[2:8].lower()}"


def test_anyone_may_send_a_signed_request(relay, direct_vm, direct_charlie):
    k = key(1)
    direct_vm.sender = direct_charlie  # no caller is privileged: any sender can pass a proof on
    pid = relay.make(k)
    assert relay.c.get_promise(pid)["maker"] == address(k)


def test_uppercase_hex_and_v_0_or_1_are_accepted(relay):
    k = key(1)
    args = ["", TEXT, PROOF, DEADLINE]
    sig = relay.proof(k, "make_promise", args)
    maker, at, raw = sig.split(":")
    upper = f"0x{maker[2:].upper()}:{at}:0x{raw[2:].upper()}"
    assert upper != sig
    pid = relay.c.make_promise(*args, f"  {upper} ")
    assert relay.c.get_promise(pid)["maker"] == address(k)

    k2 = key(2)
    sig2 = relay.proof(k2, "make_promise", args)
    maker, at, raw = sig2.split(":")
    v01 = raw[:-2] + f"{int(raw[-2:], 16) - 27:02x}"
    assert v01[-2:] in ("00", "01")
    pid2 = relay.c.make_promise(*args, f"{maker}:{at}:{v01}")
    assert relay.c.get_promise(pid2)["maker"] == address(k2)


# ---------------------------------------------------------------- 6. refusals


def test_a_proof_works_once(relay, direct_vm):
    k = key(1)
    args = ["", TEXT, PROOF, DEADLINE]
    sig = relay.proof(k, "make_promise", args)
    relay.c.make_promise(*args, sig)
    with direct_vm.expect_revert("proof_used: This maker signature was used before."):
        relay.c.make_promise(*args, sig)
    warp(direct_vm, minutes=11)  # past the 10 minute rule, still inside the proof's 30 minutes
    with direct_vm.expect_revert("proof_used: "):
        relay.c.make_promise(*args, sig)
    assert relay.c.stats()["promises"] == 1


def test_an_older_proof_after_a_newer_one_is_refused(relay, direct_vm):
    k = key(1)
    args = ["", TEXT, PROOF, DEADLINE]
    older = relay.proof(k, "make_promise", args, at=ms(direct_vm) - 1)
    relay.make(k)  # at = now
    warp(direct_vm, minutes=11)
    with direct_vm.expect_revert("proof_used: "):
        relay.c.make_promise(*args, older)
    same = relay.proof(k, "make_promise", args, at=ms(direct_vm) - 11 * 60 * 1000)  # exactly the used "at"
    with direct_vm.expect_revert("proof_used: "):
        relay.c.make_promise(*args, same)
    # Another maker's clock is its own: an "at" below this maker's newest is fine for someone else.
    relay.make(key(2), at=ms(direct_vm) - 12 * 60 * 1000)
    relay.make(k)  # and a newer proof of the first maker works
    assert relay.c.stats()["promises"] == 3


@pytest.mark.parametrize("changed", [
    {"handle": "bob"}, {"text": TEXT + "!"}, {"proof_url": "https://myapp.xyz/other"}, {"deadline": "2026-12-01"},
])
def test_a_changed_argument_is_refused(relay, direct_vm, changed):
    k = key(1)
    sent = {"handle": "alice", "text": TEXT, "proof_url": PROOF, "deadline": DEADLINE}
    sig = relay.proof(k, "make_promise", list(sent.values()))
    with direct_vm.expect_revert("bad_proof: The maker signature does not match this request."):
        relay.c.make_promise(*{**sent, **changed}.values(), sig)
    assert relay.c.make_promise(*sent.values(), sig)  # and the untouched request passes with the same proof


def test_a_proof_for_another_method_contract_or_chain_is_refused(relay, direct_vm):
    k = key(1)
    args = ["", TEXT, PROOF, DEADLINE]
    for kw in ({"contract": V_CONTRACT}, {"contract": "0x" + "00" * 20}, {"chain": 1}, {"chain": 61999}):
        with direct_vm.expect_revert("bad_proof: The maker signature does not match this request."):
            relay.c.make_promise(*args, relay.proof(k, "make_promise", args, **kw))
    with direct_vm.expect_revert("bad_proof: "):
        relay.c.make_promise(*args, relay.proof(k, "settle_promise", args))
    assert relay.c.stats()["promises"] == 0


def test_the_proof_follows_the_chain_the_vm_reports(deploy, direct_vm, direct_bob):
    """The same contract code on another chain: a proof for chain 4221 is dead there, its own chain id works."""
    direct_vm._chain_id = 61999
    c = deploy(1)
    direct_vm.sender = direct_bob
    r = Relay(c, direct_vm, direct_bob)
    assert r.chain == 61999 and c.proof_domain().startswith("61999:0x")
    args = ["", TEXT, PROOF, DEADLINE]
    with direct_vm.expect_revert("bad_proof: The maker signature does not match this request."):
        c.make_promise(*args, r.proof(key(1), "make_promise", args, chain=CHAIN))
    assert c.get_promise(r.make(key(1)))["maker"] == address(key(1))


def test_the_design_vector_is_dead_on_any_other_contract(relay, direct_vm):
    """Vector 1 is a real signature for chain 4221 at its own time: this contract has another address."""
    direct_vm.warp("2026-11-12T10:40:00Z")
    assert ms(direct_vm) == V1_AT  # inside the window, so only the address is wrong
    with direct_vm.expect_revert("bad_proof: The maker signature does not match this request."):
        relay.c.make_promise(*V1_ARGS, V1_PROOF)


def test_the_design_vectors_end_to_end_at_their_own_address(deploy, direct_vm, direct_bob):
    """Vectors 1 and 2 as sent on Bradbury: chain 4221, the contract address of the vectors, ids from 100001.
    The signatures are the literal ones of the design, made by eth_account and by viem."""
    direct_vm._chain_id = CHAIN
    c = deploy(100001)
    from genlayer.py.types import Address
    gl = sys.modules["genlayer.gl"]
    gl.message = gl.message._replace(contract_address=Address(bytes.fromhex(V_CONTRACT[2:])))
    direct_vm.sender = direct_bob
    direct_vm.warp("2026-11-12T10:40:00Z")
    assert c.proof_domain() == f"4221:{V_CONTRACT.lower()}"
    pid = c.make_promise(*V1_ARGS, V1_PROOF)
    p = c.get_promise(pid)
    assert pid == 100001 and p["maker"] == V_ADDRESS and p["handle"] == "jack"
    assert c.verify_code(pid) == "outvoted-100001-19e7e3"
    mock_promise(direct_vm, "NOT_YET")
    v2 = f"{V_ADDRESS.lower()}:{V2_AT}:{V2_SIG}"
    with direct_vm.expect_revert("maker_only: "):
        c.settle_promise(100001, ["https://example.org/more"], "")
    assert c.settle_promise(100001, ["https://example.org/more"], v2) == "NOT_YET"
    assert c.get_promise(pid)["evidence_urls"] == ["https://example.org/proof", "https://example.org/more"]
    with direct_vm.expect_revert("proof_used: "):
        c.settle_promise(100001, ["https://example.org/more"], v2)
    with direct_vm.expect_revert("proof_used: "):  # vector 1 is older than vector 2 for the same maker
        c.make_promise(*V1_ARGS, V1_PROOF)


def test_a_proof_signed_by_another_key_than_the_named_maker_is_refused(relay, direct_vm):
    args = ["", TEXT, PROOF, DEADLINE]
    forged = relay.proof(key(2), "make_promise", args, maker=address(key(1)))  # key 2 signs, names key 1
    with direct_vm.expect_revert("bad_proof: The maker signature does not match this request."):
        relay.c.make_promise(*args, forged)
    assert relay.makers(address(key(1))) == ""


def test_the_time_window(relay, direct_vm):
    k = key(1)
    args = ["", TEXT, PROOF, DEADLINE]
    now = ms(direct_vm)
    for at in (now - 31 * 60 * 1000, now - 30 * 60 * 1000 - 1, now + 11 * 60 * 1000, now + 10 * 60 * 1000 + 1):
        with direct_vm.expect_revert("proof_expired: The maker signature is too old."):
            relay.c.make_promise(*args, relay.proof(k, "make_promise", args, at=at))
    assert relay.c.stats()["promises"] == 0
    relay.make(k, at=now - 30 * 60 * 1000)  # the edges are inside
    relay.make(key(2), at=now + 10 * 60 * 1000)
    # A proof that was fine when signed is dead 31 minutes later.
    sig = relay.proof(key(3), "make_promise", args)
    warp(direct_vm, minutes=31)
    with direct_vm.expect_revert("proof_expired: "):
        relay.c.make_promise(*args, sig)


def test_unreadable_proofs(relay, direct_vm):
    k = key(1)
    args = ["", TEXT, PROOF, DEADLINE]
    maker, at, raw = relay.proof(k, "make_promise", args).split(":")
    bad = [
        "garbage", "0x", ":", "::", " ", f"{maker}:{at}", f"{at}:{raw}", f"{maker}:{at}:{raw}:{raw}",
        f"{maker[2:]}:{at}:{raw}",  # no 0x on the maker
        f"{maker}:{at}:{raw[2:]}",  # no 0x on the signature
        f"{maker[:-1]}:{at}:{raw}",  # short address
        f"{maker}:{at}:{raw[:-2]}",  # 64 bytes
        f"{maker}:{at}:{raw}1b",  # 66 bytes
        f"{maker}:{at}:{raw[:-1]}g",  # not hex
        f"{maker}:0{at}:{raw}",  # leading zero
        f"{maker}:{at[:10]}:{raw}",  # seconds, not milliseconds
        f"{maker}:{at}0000:{raw}",  # 17 digits
        f"{maker}:-{at}:{raw}", f"{maker}:{at}.5:{raw}",
        f"{maker}:{at}:{raw}\n{maker}:{at}:{raw}",
        f"{maker};{at};{raw}",
    ]
    for sig in bad:
        with direct_vm.expect_revert("bad_proof: The maker signature cannot be read."):
            relay.c.make_promise(*args, sig)
    assert relay.c.stats()["promises"] == 0


def test_well_formed_but_invalid_signatures(relay, direct_vm):
    k = key(1)
    args = ["", TEXT, PROOF, DEADLINE]
    maker, at, raw = relay.proof(k, "make_promise", args).split(":")
    r, s, v = raw[2:66], raw[66:130], raw[130:]
    bad = [
        other_form(raw),  # high s
        "0x" + "00" * 65,  # r, s and v all zero
        "0x" + "00" * 32 + s + v,  # r = 0
        "0x" + r + "00" * 32 + v,  # s = 0
        "0x" + "ff" * 32 + s + v,  # r above the group order
        "0x" + r + s + "1d",  # v = 29
        "0x" + r + s + "02",  # v = 2
        "0x" + r + s + ("1c" if v == "1b" else "1b"),  # the other v: another key
        "0x" + s + r + v,  # r and s swapped
        "0x" + r + f"{int(s, 16) ^ 1:064x}" + v,  # one bit of s
    ]
    for sig in bad:
        with direct_vm.expect_revert("bad_proof: The maker signature does not match this request."):
            relay.c.make_promise(*args, f"{maker}:{at}:{sig}")
    assert relay.c.stats()["promises"] == 0
    assert relay.c.make_promise(*args, f"{maker}:{at}:{raw}")  # the real one still works afterwards


def test_input_errors_come_before_the_proof(relay, direct_vm):
    """All existing validation runs first and unchanged, so a bad request is told what is wrong with it."""
    k = key(1)
    with direct_vm.expect_revert("too_short: "):
        relay.c.make_promise("", "short", PROOF, DEADLINE, "garbage")
    with direct_vm.expect_revert("bad_deadline: "):
        relay.make(k, deadline="2020-01-01")
    with direct_vm.expect_revert("bad_url: "):
        relay.make(k, proof_url="http://myapp.xyz")


# ---------------------------------------------------------------- 7. limits follow the signer


def test_five_open_promises_per_signer_through_one_relay(relay, direct_vm):
    k, k2 = key(1), key(2)
    for _ in range(5):
        relay.make(k)
        warp(direct_vm, minutes=11)
    with direct_vm.expect_revert("promise_limit: You have 5 open promises"):
        relay.make(k)
    # Another key through the same relay has its own count, and so has the relay as a direct sender.
    for _ in range(5):
        relay.make(k2)
        warp(direct_vm, minutes=11)
    with direct_vm.expect_revert("promise_limit: You have 5 open promises"):
        relay.make(k2)
    assert relay.c.make_promise("", TEXT, PROOF, "2026-12-31")
    assert relay.c.stats()["promises"] == 11


def test_the_ten_minute_rule_is_per_signer(relay, direct_vm):
    k, k2 = key(1), key(2)
    relay.make(k)
    relay.make(k2)  # the same relay, the same minute, another maker
    warp(direct_vm, minutes=9)
    with direct_vm.expect_revert("promise_limit: You made a promise less than 10 minutes ago"):
        relay.make(k)
    warp(direct_vm, minutes=1)
    relay.make(k)
    assert relay.c.stats()["promises"] == 3


def test_a_signed_and_an_unsigned_promise_of_one_key_share_the_limits(deploy, direct_vm, direct_alice, direct_bob):
    """The maker entry is keyed by address, however the maker was established."""
    direct_vm._chain_id = CHAIN
    c = deploy(1)
    r = Relay(c, direct_vm, direct_bob)
    k = key(1)
    r.make(k)
    assert '"open":1' in r.makers(address(k)).replace(" ", "")
    assert r.makers(hex_of(direct_alice)) == ""


def test_settling_frees_a_slot_of_the_signer(relay, direct_vm):
    k = key(1)
    pids = []
    for _ in range(5):
        pids.append(relay.make(k))
        warp(direct_vm, minutes=11)
    mock_promise(direct_vm, "KEPT")
    assert relay.settle(k, pids[0]) == "KEPT"
    assert '"open":4' in relay.makers(address(k)).replace(" ", "")
    warp(direct_vm, seconds=1)  # a maker's next proof needs a later "at"
    relay.make(k)


# ---------------------------------------------------------------- 8. settle_promise


def test_before_the_deadline_the_relay_alone_cannot_add_links(relay, direct_vm):
    k = key(1)
    pid = relay.make(k)
    mock_promise(direct_vm, "NOT_YET")
    with direct_vm.expect_revert("maker_only: "):
        relay.c.settle_promise(pid, [MORE])
    with direct_vm.expect_revert("maker_only: "):
        relay.c.settle_promise(pid, [MORE], "")
    assert relay.c.settle_promise(pid, []) == "NOT_YET"  # without links anyone may ask
    assert relay.c.get_promise(pid)["evidence_urls"] == [PROOF]


def test_with_the_makers_proof_links_stay_and_the_cooldown_is_skipped(relay, direct_vm):
    k = key(1)
    pid = relay.make(k)
    mock_promise(direct_vm, "NOT_YET")
    assert relay.c.settle_promise(pid, [], "") == "NOT_YET"  # an attempt by someone else starts the cooldown
    warp(direct_vm, minutes=5)
    with direct_vm.expect_revert("cooldown: "):
        relay.c.settle_promise(pid, [])
    assert relay.settle(k, pid, [MORE]) == "NOT_YET"  # the maker is never blocked and may add links
    assert relay.c.get_promise(pid)["evidence_urls"] == [PROOF, MORE]
    warp(direct_vm, minutes=1)
    assert relay.settle(k, pid) == "NOT_YET"  # and again, with a new proof
    with direct_vm.expect_revert("cooldown: "):
        relay.c.settle_promise(pid, [], "")
    direct_vm.clear_mocks()
    mock_promise(direct_vm, "KEPT")
    warp(direct_vm, minutes=1)
    assert relay.settle(k, pid, [MORE]) == "KEPT"
    p = relay.c.get_promise(pid)
    assert p["status"] == "KEPT" and p["evidence_urls"] == [PROOF, MORE] and p["maker"] == address(k)


def test_a_valid_proof_from_another_key_is_refused(relay, direct_vm):
    k, k2 = key(1), key(2)
    pid = relay.make(k)
    mock_promise(direct_vm, "KEPT")
    with direct_vm.expect_revert("bad_proof: This maker signature is not from the person who made this promise."):
        relay.settle(k2, pid, [MORE])
    # The direct test VM keeps the storage of a refused call (GenVM rolls it back), so the next proof is later.
    warp(direct_vm, seconds=1)
    with direct_vm.expect_revert("bad_proof: This maker signature is not from the person who made this promise."):
        relay.settle(k2, pid)
    p = relay.c.get_promise(pid)
    assert p["status"] == "OPEN" and p["last_try_at"] == "" and p["evidence_urls"] == []


def test_a_settle_proof_binds_the_id_and_the_links(relay, direct_vm):
    k = key(1)
    pid = relay.make(k)
    warp(direct_vm, minutes=11)
    pid2 = relay.make(k)
    mock_promise(direct_vm, "NOT_YET")
    warp(direct_vm, minutes=1)
    for_more = relay.proof(k, "settle_promise", [str(pid), MORE])
    for sent in ([], ["https://example.org/else"], [MORE, "https://example.org/else"]):
        with direct_vm.expect_revert("bad_proof: The maker signature does not match this request."):
            relay.c.settle_promise(pid, sent, for_more)
    with direct_vm.expect_revert("bad_proof: The maker signature does not match this request."):
        relay.c.settle_promise(pid2, [MORE], for_more)  # the maker's other promise
    with direct_vm.expect_revert("bad_proof: "):  # a make_promise proof is not a settle proof
        relay.c.settle_promise(pid, [], relay.proof(k, "make_promise", [str(pid)]))
    assert relay.c.settle_promise(pid, [MORE], for_more) == "NOT_YET"
    with direct_vm.expect_revert("proof_used: "):
        relay.c.settle_promise(pid, [MORE], for_more)
    assert relay.c.get_promise(pid2)["last_try_at"] == ""


def test_a_settle_proof_for_no_links_cannot_carry_links(relay, direct_vm):
    k = key(1)
    pid = relay.make(k)
    mock_promise(direct_vm, "NOT_YET")
    warp(direct_vm, minutes=1)
    bare = relay.proof(k, "settle_promise", [str(pid)])
    with direct_vm.expect_revert("bad_proof: "):
        relay.c.settle_promise(pid, [MORE], bare)
    assert relay.c.settle_promise(pid, [], bare) == "NOT_YET"


def test_settle_refuses_expired_and_unreadable_proofs(relay, direct_vm):
    k = key(1)
    pid = relay.make(k)
    mock_promise(direct_vm, "NOT_YET")
    sig = relay.proof(k, "settle_promise", [str(pid)], at=ms(direct_vm) + 1)
    warp(direct_vm, minutes=31)
    with direct_vm.expect_revert("proof_expired: "):
        relay.c.settle_promise(pid, [], sig)
    with direct_vm.expect_revert("bad_proof: The maker signature cannot be read."):
        relay.c.settle_promise(pid, [], "garbage")
    with direct_vm.expect_revert("bad_proof: "):
        relay.c.settle_promise(pid, [], other_form(relay.proof(k, "settle_promise", [str(pid)]).split(":")[2]))


def test_a_direct_maker_still_settles_without_a_proof(deploy, direct_vm, direct_alice, direct_bob):
    """A promise made by a direct sender is managed by that sender, as on studionet, and by nobody's proof."""
    direct_vm._chain_id = CHAIN
    c = deploy(1)
    r = Relay(c, direct_vm, direct_bob)
    pid = c.make_promise("", TEXT, PROOF, DEADLINE)  # alice, unsigned
    mock_promise(direct_vm, "NOT_YET")
    assert c.settle_promise(pid, [MORE]) == "NOT_YET"
    assert c.get_promise(pid)["evidence_urls"] == [PROOF, MORE]
    direct_vm.sender = direct_bob
    with direct_vm.expect_revert("bad_proof: This maker signature is not from the person who made this promise."):
        r.settle(key(1), pid, [MORE])


def test_already_settled_comes_before_the_proof(relay, direct_vm):
    k = key(1)
    pid = relay.make(k)
    mock_promise(direct_vm, "KEPT")
    warp(direct_vm, minutes=1)
    assert relay.settle(k, pid) == "KEPT"
    with direct_vm.expect_revert("already_settled: "):
        relay.c.settle_promise(pid, [], "garbage")
    with direct_vm.expect_revert("no_such_promise: "):
        relay.c.settle_promise(pid + 1, [], "garbage")


# ---------------------------------------------------------------- shape


def test_the_signature_parameters_have_defaults_and_the_view_is_public(mod):
    import inspect
    make = inspect.signature(mod.Outvoted.make_promise)
    settle = inspect.signature(mod.Outvoted.settle_promise)
    assert list(make.parameters) == ["self", "handle", "text", "proof_url", "deadline", "sig"]
    assert list(settle.parameters) == ["self", "promise_id", "extra_urls", "sig"]
    assert make.parameters["sig"].default == "" and settle.parameters["sig"].default == ""
    assert hasattr(mod.Outvoted, "proof_domain")
    assert list(mod.Outvoted.__annotations__)[-1] == "proof_at"
