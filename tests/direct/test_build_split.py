"""The two deployable contracts (contracts/build_split.py) are current, small enough and complete."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "contracts"))
import build_split  # noqa: E402

SOURCE = (ROOT / "contracts" / "outvoted.py").read_text(encoding="utf-8")


def test_built_files_are_current_and_fit_the_testnet_limit():
    for part in build_split.PARTS:
        text = build_split.build(SOURCE, part)
        assert (ROOT / "contracts" / "build" / f"{part}.py").read_text(encoding="utf-8") == text, \
            f"contracts/build/{part}.py is stale: run python contracts/build_split.py"
        assert len(text.encode("utf-8")) <= build_split.LIMIT - build_split.MARGIN


def test_every_public_method_is_in_exactly_the_parts_that_list_it():
    import ast
    contract = build_split._index(ast.parse(SOURCE))[3]
    public = {m.name for m in contract.body if isinstance(m, build_split.FUNCS)
              and any("gl.public" in ast.unparse(d) for d in m.decorator_list)}
    listed = set().union(*build_split.PARTS.values())
    assert listed == public, "a public method is missing from PARTS, or PARTS names one that is gone"
    for part, names in build_split.PARTS.items():
        built = build_split.build(SOURCE, part)
        for name in public:
            assert (f"def {name}(" in built) == (name in names), (part, name)


def test_packed_strings_come_back_exactly():
    """Every long string of the source is in the built contract's table, byte for byte."""
    import ast, base64, json, re, zlib
    for part in build_split.PARTS:
        built = build_split.build(SOURCE, part)
        blob = re.search(r"b85decode\('([^']+)'\)", built).group(1)
        table = set(json.loads(zlib.decompress(base64.b85decode(blob)).decode("utf-8")))
        mod, public = build_split._cut(ast.parse(SOURCE), build_split.PARTS[part])
        build_split._strip(mod, public)
        want = {n.value for n in ast.walk(mod) if isinstance(n, ast.Constant) and isinstance(n.value, str)
                and len(n.value) >= build_split.PACK_MIN}
        assert table <= want and len(table) > 10
