"""Build the two deployable contracts from contracts/outvoted.py.

Testnet Bradbury refuses a deploy above 38,875 bytes of source, and outvoted.py is about 100 KB.
This tool cuts it into two contracts that each fit, without changing what any method does:

    checks    check_post, check_claim, get_check, get_checks, find_post, find_claim, stats
    promises  make_promise, verify_handle, settle_promise, get_promise, get_promises, verify_code,
              proof_domain, stats

Each one keeps its public methods and exactly the code they reach. Then, for size only:
  1. docstrings and comments go, and annotations on private functions go (the ABI never sees them);
  2. string constants of PACK_MIN characters or more move into one table that is stored compressed
     (zlib, base85) and unpacked when the contract loads, so every prompt keeps its exact text;
  3. python-minifier shortens local names and whitespace. Module-level names are kept, so the
     tests can still reach the same functions and constants.

outvoted.py stays the source of truth. Never edit the built files.

    python contracts/build_split.py            writes contracts/build/checks.py and promises.py
    python contracts/build_split.py --check    builds in memory and fails if the files are stale or too big
"""
import ast
import base64
import copy
import json
import sys
import zlib
from pathlib import Path

import python_minifier

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "outvoted.py"
OUT = HERE / "build"
LIMIT = 38875      # bytes of source Bradbury accepted on 12 November 2026 (38,906 was refused)
MARGIN = 500       # keep this much room under the limit
PACK_MIN = 40      # strings this long or longer go into the packed table
TABLE = "_Z"

PARTS = {
    "checks": ["check_post", "check_claim", "get_check", "get_checks", "find_post", "find_claim", "stats"],
    "promises": ["make_promise", "verify_handle", "settle_promise", "get_promise", "get_promises", "verify_code",
                 "proof_domain", "stats"],
}
FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)


def _index(tree):
    top, order, imports, contract = {}, [], [], None
    for n in tree.body:
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            imports.append(n)
        elif isinstance(n, ast.ClassDef) and any("Contract" in ast.unparse(b) for b in n.bases):
            if contract is not None:
                raise ValueError("more than one contract class")
            contract = n
        elif isinstance(n, FUNCS + (ast.ClassDef,)):
            top[n.name] = n
            order.append(n)
        elif isinstance(n, (ast.Assign, ast.AnnAssign)):
            for t in (n.targets if isinstance(n, ast.Assign) else [n.target]):
                for x in ast.walk(t):
                    if isinstance(x, ast.Name):
                        top[x.id] = n
            order.append(n)
        elif isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant) and isinstance(n.value.value, str):
            continue  # module docstring
        else:
            raise ValueError(f"unexpected top-level statement: {ast.unparse(n)[:80]}")
    if contract is None:
        raise ValueError("no contract class found")
    return top, order, imports, contract


def _refs(node):
    names, attrs = set(), set()
    for x in ast.walk(node):
        if isinstance(x, ast.Name):
            names.add(x.id)
        elif isinstance(x, ast.Attribute) and isinstance(x.value, ast.Name) and x.value.id == "self":
            attrs.add(x.attr)
    return names, attrs


def _cut(tree, entry):
    """The module with only the entry methods and what they reach."""
    top, order, imports, contract = _index(tree)
    methods = {m.name: m for m in contract.body if isinstance(m, FUNCS)}
    fields = {m.target.id: m for m in contract.body if isinstance(m, ast.AnnAssign)}
    others = [m for m in contract.body if not isinstance(m, FUNCS + (ast.AnnAssign,))
              and not (isinstance(m, ast.Expr) and isinstance(m.value, ast.Constant))]
    if others:
        raise ValueError(f"unexpected statement in the contract class: {ast.unparse(others[0])[:80]}")
    missing = [e for e in entry if e not in methods]
    if missing:
        raise ValueError(f"no such method: {missing}")
    keep_m, keep_t, keep_f = set(), set(), set()
    todo = [("m", e) for e in entry] + [("m", "__init__")]
    while todo:
        kind, name = todo.pop()
        if kind == "m":
            if name in keep_m:
                continue
            keep_m.add(name)
            node = methods[name]
        elif kind == "f":
            if name in keep_f:
                continue
            keep_f.add(name)
            node = fields[name]
        else:
            if name in keep_t:
                continue
            keep_t.add(name)
            node = top[name]
        names, attrs = _refs(node)
        todo += [("m", a) for a in attrs if a in methods]
        todo += [("f", a) for a in attrs if a in fields]
        todo += [("t", n) for n in names if n in top]
    body = [copy.deepcopy(n) for n in imports]
    body += [copy.deepcopy(n) for n in order if any(top[k] is n for k in keep_t)]
    cls = copy.deepcopy(contract)
    # Storage fields keep their source order: a field that is kept never moves ahead of another.
    cls.body = [m for m in cls.body if (isinstance(m, ast.AnnAssign) and m.target.id in keep_f)
                or (isinstance(m, FUNCS) and m.name in keep_m)]
    body.append(cls)
    public = {m.name for m in cls.body if isinstance(m, FUNCS)
              and any("gl.public" in ast.unparse(d) for d in m.decorator_list)}
    return ast.fix_missing_locations(ast.Module(body=body, type_ignores=[])), public


def _strip(mod, public):
    """Docstrings out; argument and return annotations out for everything but the ABI."""
    keep = set(public) | {"__init__"}
    for node in ast.walk(mod):
        if isinstance(node, FUNCS + (ast.ClassDef, ast.Module)):
            b = node.body
            if b and isinstance(b[0], ast.Expr) and isinstance(b[0].value, ast.Constant) and isinstance(b[0].value.value, str):
                node.body = b[1:] or [ast.Pass()]
        if isinstance(node, FUNCS) and node.name not in keep:
            node.returns = None
            a = node.args
            for arg in a.posonlyargs + a.args + a.kwonlyargs + [x for x in (a.vararg, a.kwarg) if x]:
                arg.annotation = None
    return mod


class _Packer(ast.NodeTransformer):
    """Move long string constants into a table; f-string text becomes {TABLE[i]}."""

    def __init__(self):
        self.table = []
        self.seen = {}

    def _slot(self, text):
        if text not in self.seen:
            self.seen[text] = len(self.table)
            self.table.append(text)
        return ast.Subscript(value=ast.Name(id=TABLE, ctx=ast.Load()),
                             slice=ast.Constant(value=self.seen[text]), ctx=ast.Load())

    def visit_JoinedStr(self, node):
        values = []
        for v in node.values:
            if isinstance(v, ast.Constant) and isinstance(v.value, str) and len(v.value) >= PACK_MIN:
                values.append(ast.FormattedValue(value=self._slot(v.value), conversion=-1, format_spec=None))
            elif isinstance(v, ast.FormattedValue):
                v.value = self.visit(v.value)  # the expression, never the format spec
                values.append(v)
            else:
                values.append(v)
        node.values = values
        return node

    def visit_Constant(self, node):
        if isinstance(node.value, str) and len(node.value) >= PACK_MIN:
            return self._slot(node.value)
        return node

    # Places where a literal must stay a literal.
    def visit_arg(self, node):
        return node

    def visit_AnnAssign(self, node):
        if node.value is not None:
            node.value = self.visit(node.value)
        return node

    def visit_MatchValue(self, node):
        return node


def _pack(mod):
    packer = _Packer()
    for i, n in enumerate(mod.body):
        if not isinstance(n, (ast.Import, ast.ImportFrom)):
            mod.body[i] = packer.visit(n)
    if not packer.table:
        return mod
    blob = base64.b85encode(zlib.compress(json.dumps(packer.table, ensure_ascii=False).encode("utf-8"), 9)).decode("ascii")
    loader = ast.parse(
        "import base64 as _b, json as _j, zlib as _z\n"
        f"{TABLE} = _j.loads(_z.decompress(_b.b85decode({blob!r})).decode('utf-8'))\n"
    ).body
    at = max(i for i, n in enumerate(mod.body) if isinstance(n, (ast.Import, ast.ImportFrom))) + 1
    mod.body[at:at] = loader
    return ast.fix_missing_locations(mod)


def build(source: str, part: str) -> str:
    """The built contract for one part, with the two header lines of the given source."""
    header = "\n".join(source.split("\n")[:2]) + "\n"
    if not (header.startswith("# v") and '"Depends"' in header):
        raise ValueError("the source must start with the GenVM version and Depends lines")
    tree = ast.parse(source)
    if part == "whole":  # for the tests only: every public method, same packing and minifying
        contract = _index(tree)[3]
        entry = [m.name for m in contract.body if isinstance(m, FUNCS)
                 and any("gl.public" in ast.unparse(d) for d in m.decorator_list)]
    else:
        entry = PARTS[part]
    mod, public = _cut(tree, entry)
    mod = _pack(_strip(mod, public))
    text = python_minifier.minify(
        ast.unparse(mod),
        remove_literal_statements=True, combine_imports=True, hoist_literals=True,
        rename_locals=True, rename_globals=False,
        remove_annotations=python_minifier.RemoveAnnotationsOptions(
            remove_variable_annotations=False, remove_return_annotations=False,
            remove_argument_annotations=False, remove_class_attribute_annotations=False),
        remove_pass=True, remove_object_base=True, convert_posargs_to_args=False,
        preserve_shebang=False, remove_asserts=False, remove_debug=False,
        remove_explicit_return_none=True, remove_builtin_exception_brackets=True,
        constant_folding=False,
    )
    built = header + text + "\n"
    compile(built, f"{part}.py", "exec")
    return built


def main(argv):
    check = "--check" in argv
    source = SOURCE.read_text(encoding="utf-8")
    bad = False
    for part in PARTS:
        text = build(source, part)
        size = len(text.encode("utf-8"))
        path = OUT / f"{part}.py"
        room = LIMIT - size
        print(f"{part:9s} {size:6d} bytes, {room:6d} under the limit of {LIMIT}")
        if room < MARGIN:
            print(f"  too big: keep at least {MARGIN} bytes of room")
            bad = True
        if check:
            if not path.exists() or path.read_text(encoding="utf-8") != text:
                print(f"  stale: run python contracts/build_split.py to rewrite {path.name}")
                bad = True
        else:
            OUT.mkdir(exist_ok=True)
            path.write_text(text, encoding="utf-8", newline="\n")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
