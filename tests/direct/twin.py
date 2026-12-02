"""The GenVM v0.2.16 twin of contracts/outvoted.py, for the direct tests and for studionet.

contracts/outvoted.py is written for the GenVM v0.3/v0.4 SDK (one API for this contract). Testnet Bradbury
runs GenVM v0.4 since its Phase 3 redeploy and accepts only the v0.4 runner the source's header names
(docs/testnet.md); it refuses the v0.2.16 header. The installed test tool (genlayer-test 0.29.2) can only load the v0.2.16 SDK, and studionet
still runs GenVM v0.2.16. The two SDKs differ for this contract in exactly four places, all of them outside
its logic: the two header lines, the import lines, the contract base class and the name of the consensus
call. twin_source() swaps those four and refuses to build when any of them is not found exactly as expected,
so the tests always run the logic of the real source (tests/direct/test_storage.py pins the swap).

    python tests/direct/twin.py [out.py]    writes the twin (default: the path the tests use) and prints it

Use the printed file for the linter's SDK validation and for a studionet schema check or deploy:
    PYTHONUTF8=1 .venv/Scripts/genvm-lint check <twin>
    node scripts/schema.mjs <twin>          (from web/)
"""
import os
import sys
import tempfile
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[2] / "contracts" / "outvoted.py"

V3_HEADER = ('# v0.4.0\n'
             '# { "Depends": "py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0" }\n')
V2_HEADER = ('# v0.2.16\n'
             '# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }\n')
# (v0.3 text, v0.2.16 text, how many times the v0.3 text must appear in the source)
SWAPS = (
    (V3_HEADER, V2_HEADER, 1),
    ("import genlayer as gl\nfrom genlayer.types import *\nfrom genlayer.storage import TreeMap, allow as allow_storage\n",
     "from genlayer import *\n", 1),
    ("class Outvoted(gl.contract.Contract):", "class Outvoted(gl.Contract):", 1),
    ("gl.vm.run_nondet(", "gl.vm.run_nondet_unsafe(", 3),
)


def twin_source(source: str) -> str:
    if not source.startswith(V3_HEADER):
        raise ValueError("contracts/outvoted.py must start with the GenVM v0.4 header lines")
    for new, old, times in SWAPS:
        if source.count(new) != times:
            raise ValueError(f"expected {times} of {new!r} in contracts/outvoted.py, found {source.count(new)}")
        source = source.replace(new, old)
    return source


def build(out: Path = None) -> Path:
    """Write the twin and return its path. The default folder is per user and outside the project."""
    part = os.environ.get("OUTVOTED_BUILD", "")
    out = Path(out) if out else Path(tempfile.gettempdir()) / "outvoted-direct" / f"outvoted{'-' + part if part else ''}.py"
    text = twin_source(SOURCE.read_text(encoding="utf-8"))
    if part:
        # OUTVOTED_BUILD=checks|promises: test the twin of a built contract (contracts/build_split.py),
        # the same cut, packing and minifying as the file that is deployed.
        sys.path.insert(0, str(SOURCE.parent))
        import build_split
        text = build_split.build(text, part)
    out.parent.mkdir(parents=True, exist_ok=True)
    if not out.exists() or out.read_text(encoding="utf-8") != text:
        out.write_text(text, encoding="utf-8", newline="\n")
    return out


if __name__ == "__main__":
    print(build(sys.argv[1] if len(sys.argv) > 1 else None))
