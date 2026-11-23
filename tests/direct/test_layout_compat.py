"""BN-08 (5): stored records are frozen once a contract is deployed.

Ported from research/tools/layout_experiment.py. Storage is written with the deployed schema below,
then the same bytes are read back through the candidate classes in contracts/outvoted.py, the way an
in-place code upgrade would read them. Any change to the Check or Promise fields (added, removed,
renamed, retyped or reordered) fails here. Contract-level fields may only be appended.

After launch, never edit the DEPLOYED_* tables to make this pass: put new per-item data in the "extra"
JSON field or in a new TreeMap keyed by id, appended after the existing contract fields.
"""
import dataclasses
import sys
import typing
from pathlib import Path

import pytest

from twin import build

CONTRACT = str(build())  # the GenVM v0.2.16 twin of contracts/outvoted.py: same classes, same field order

DEPLOYED_CHECK = (
    ("id", "u256"), ("post_id", "str"), ("author", "str"), ("lang", "str"), ("claim", "str"), ("query", "str"),
    ("verdict", "str"), ("confidence", "str"), ("summary", "str"), ("reasoning", "str"), ("sources", "str"),
    ("evidence_count", "u256"), ("flags", "str"), ("prev_id", "u256"), ("requested_by", "str"),
    ("created_at", "str"), ("extra", "str"),
)
DEPLOYED_PROMISE = (
    ("id", "u256"), ("maker", "str"), ("handle", "str"), ("handle_verified", "bool"), ("text", "str"),
    ("proof_url", "str"), ("deadline", "str"), ("status", "str"), ("reasoning", "str"), ("evidence_urls", "str"),
    ("created_at", "str"), ("last_try_at", "str"), ("settled_at", "str"), ("extra", "str"),
)
DEPLOYED_ROOT = (
    ("first_id", "u256"), ("last_check_id", "u256"), ("last_promise_id", "u256"),
    ("checks", "TreeMap[u256, Check]"), ("promises", "TreeMap[u256, Promise]"), ("latest", "TreeMap[str, u256]"),
    ("verdict_counts", "TreeMap[str, u256]"), ("status_counts", "TreeMap[str, u256]"),
    ("makers", "TreeMap[str, str]"),  # appended in generation s3, 11 November 2026
    ("proof_at", "TreeMap[str, u256]"),  # appended for the relay, November 2026
)


def type_name(t) -> str:
    origin = typing.get_origin(t)
    if origin is not None:
        return f"{origin.__name__}[{', '.join(type_name(a) for a in typing.get_args(t))}]"
    return getattr(t, "__name__", repr(t))


@pytest.fixture
def mod(direct_vm, direct_deploy):
    """The candidate contract module, loaded with the exact std lib its Depends line names."""
    proxy = direct_deploy(CONTRACT, 1)
    return sys.modules[type(object.__getattribute__(proxy, "_instance")).__module__]


def test_record_fields_match_the_deployed_schema(mod):
    assert tuple((f.name, type_name(f.type)) for f in dataclasses.fields(mod.Check)) == DEPLOYED_CHECK
    assert tuple((f.name, type_name(f.type)) for f in dataclasses.fields(mod.Promise)) == DEPLOYED_PROMISE


def test_contract_fields_are_only_ever_appended(mod):
    fields = tuple((name, type_name(t)) for name, t in mod.Outvoted.__annotations__.items())
    assert fields[:len(DEPLOYED_ROOT)] == DEPLOYED_ROOT


def test_deployed_bytes_read_back_through_the_candidate_classes(mod):
    from genlayer.py.storage import ROOT_SLOT_ID, InmemManager, TreeMap, allow_storage
    from genlayer.py.storage._internal.generate import _storage_build
    from genlayer.py.types import u256

    base = {"u256": u256, "str": str, "bool": bool}
    Check = allow_storage(dataclasses.make_dataclass("Check", [(n, base[t]) for n, t in DEPLOYED_CHECK]))
    Promise = allow_storage(dataclasses.make_dataclass("Promise", [(n, base[t]) for n, t in DEPLOYED_PROMISE]))
    kinds = {**base, "TreeMap[u256, Check]": TreeMap[u256, Check], "TreeMap[u256, Promise]": TreeMap[u256, Promise],
             "TreeMap[str, u256]": TreeMap[str, u256], "TreeMap[str, str]": TreeMap[str, str]}
    Deployed = allow_storage(type("Deployed", (), {"__annotations__": {n: kinds[t] for n, t in DEPLOYED_ROOT}}))

    def sample(fields, i):
        values = {}
        for n, t in fields:
            if t == "u256":
                values[n] = u256(i * 1_000_003 + len(n))
            elif t == "bool":
                values[n] = bool((i + len(n)) % 2)
            else:  # lengths and letters vary per record, so a shifted read cannot match by luck
                values[n] = f"{n}-{i}-" + "é€ñ" * i + "x" * (i * 37 % 300)
        return values

    man = InmemManager()
    old = _storage_build(Deployed, {}).get(man.get_store_slot(ROOT_SLOT_ID), 0)
    old.first_id, old.last_check_id, old.last_promise_id = u256(101), u256(105), u256(103)
    checks = {i: sample(DEPLOYED_CHECK, i) for i in range(101, 106)}
    promises = {i: sample(DEPLOYED_PROMISE, i) for i in range(101, 104)}
    for i, v in checks.items():
        old.checks[u256(i)] = Check(**v)
    for i, v in promises.items():
        old.promises[u256(i)] = Promise(**v)
    old.latest["p:20"], old.latest["c:" + "ab" * 32] = u256(105), u256(102)
    old.verdict_counts["FALSE"], old.status_counts["OPEN"] = u256(4), u256(3)

    new = _storage_build(mod.Outvoted, {}).get(man.get_store_slot(ROOT_SLOT_ID), 0)
    assert (int(new.first_id), int(new.last_check_id), int(new.last_promise_id)) == (101, 105, 103)
    for i, v in checks.items():
        rec = new.checks[u256(i)]
        assert {n: getattr(rec, n) for n, _ in DEPLOYED_CHECK} == v
    for i, v in promises.items():
        rec = new.promises[u256(i)]
        assert {n: getattr(rec, n) for n, _ in DEPLOYED_PROMISE} == v
    assert dict(new.latest.items()) == {"p:20": 105, "c:" + "ab" * 32: 102}
    assert int(new.verdict_counts["FALSE"]) == 4 and int(new.status_counts["OPEN"]) == 3
