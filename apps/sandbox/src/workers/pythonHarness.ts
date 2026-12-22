// The Python side of the Python runner: stdlib `unittest`, reporting each test as JSON
// (spec/10 §10.5). It is loaded once into a fresh interpreter and called once; the worker is then
// thrown away, so nothing here needs to clean up after itself.
//
// `__pace_run(spec_json, emit)`:
//   spec = { source, tests: [{ id, kind: 'expression', expr, expect } | { id, kind: 'output', stdin, expect_stdout }], outputBytes }
//   For a level's project of several files only, also `project: { files: [{ name, content }], entry }`:
//   the files are written into the interpreter's in-memory file system, and `source` is the entry file's text.
//   emit(kind, json) is called with ('out', {stream, text}), ('truncated', {}) and ('test', {...result}).
export const PYTHON_HARNESS = String.raw`
import io as _io, json as _json, math as _math, sys as _sys, traceback as _traceback, unittest as _unittest


def __pace_block():
    # Grading runs get no bridge to JavaScript and no network helpers (spec/10 §10.5).
    for name in ("js", "pyodide_js", "pyodide.http", "pyodide.code", "pyodide.ffi", "micropip", "_pyodide_core", "ctypes", "_ctypes"):
        _sys.modules[name] = None
    # Taking a name out of that table would let Pyodide's own finder load the bridge again, so the finder goes too.
    _sys.meta_path[:] = [f for f in _sys.meta_path if type(f).__name__ != "JsFinder"]


class _Capped(_io.TextIOBase):
    """A text stream that keeps at most a fixed number of bytes and passes them on in pieces.

    It is handed two callables that can only pass on printed text and say that text was cut.
    Nothing on this object reports a test verdict: the code under test holds a reference to it.
    """

    def __init__(self, send, cut, cap):
        self._send, self._say_cut, self._left = send, cut, cap
        self._buf, self._size, self._cut = [], 0, False

    def writable(self):
        return True

    def write(self, s):
        if not isinstance(s, str):
            raise TypeError("write() argument must be str")
        n = len(s)
        if self._left <= 0:
            self._truncate()
            return n
        piece = s if n <= self._left else s[: self._left]
        size = len(piece.encode("utf-8", "replace"))
        if size > self._left:
            piece = piece.encode("utf-8", "replace")[: self._left].decode("utf-8", "ignore")
            size = len(piece.encode("utf-8", "replace"))
        self._left -= size
        self._buf.append(piece)
        self._size += len(piece)
        if len(piece) < n:
            self._truncate()
        if self._size >= 4096:
            self.flush()
        return n

    def flush(self):
        if self._buf:
            text = "".join(self._buf)
            self._buf, self._size = [], 0
            self._send(text)

    def _truncate(self):
        if not self._cut:
            self._cut = True
            self._say_cut()


class _Tee(_io.TextIOBase):
    """Writes to the capped stream and keeps a copy (itself capped) for one test to compare."""

    def __init__(self, main, cap):
        self._main, self._copy, self._left = main, [], cap
        # True once anything was printed past what is kept. A comparison is then impossible, not passed.
        self.overflow = False

    def writable(self):
        return True

    def write(self, s):
        if len(s) <= self._left:
            self._copy.append(s)
            self._left -= len(s)
        else:
            if self._left > 0:
                self._copy.append(s[: self._left])
            self._left = 0
            self.overflow = True
        return self._main.write(s)

    def flush(self):
        self._main.flush()

    def text(self):
        return "".join(self._copy)


def _clip(text, limit=600):
    text = str(text)
    return text if len(text) <= limit else text[:limit] + "…"


def _show(value):
    try:
        return _clip(repr(value))
    except Exception as e:  # a broken __repr__ is the learner's code too
        return "<" + type(value).__name__ + " (repr failed: " + type(e).__name__ + ")>"


def _same(a, b):
    """Equality that forgives floating-point rounding, inside lists, tuples and dicts too."""
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and (isinstance(a, float) or isinstance(b, float)):
        return a == b or _math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-9)
    if isinstance(a, (list, tuple)) and type(a) is type(b):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    return a == b


def _norm(text):
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    while lines and not lines[-1]:
        lines.pop()
    return "\n".join(lines)


# The learner's own files, by the name an error carries, with the name to show for each. One file is
# "solution.py" and is shown by its line alone, as it always was. The files of a project are shown by name.
_FILES = {"solution.py": ""}
_PROJECT_DIR = "/pace_project"


def _at(filename, lineno):
    label = _FILES[filename]
    return " (" + (label + ", " if label else "") + "line " + str(lineno) + ")"


def _where(exc):
    """The line of the learner's file an error came from, if any."""
    for frame in reversed(_traceback.extract_tb(exc.__traceback__)):
        if frame.filename in _FILES:
            return _at(frame.filename, frame.lineno)
    return ""


def __pace_files(project):
    """Puts a project's files side by side in the interpreter's own in-memory file system.

    Their folder goes first on the import path, so "import helpers" in one file loads helpers.py
    exactly as Python does on a disk. The worker is thrown away after the run, and its file system
    with it. Returns (the name the entry file is compiled under, why the files cannot be run or None).
    """
    import importlib as _importlib, os as _os

    _os.makedirs(_PROJECT_DIR, exist_ok=True)
    clash = None
    for f in project["files"]:
        path = _PROJECT_DIR + "/" + f["name"]
        with open(path, "w", encoding="utf-8", newline="") as handle:
            handle.write(f["content"])
        _FILES[path] = f["name"]
        stem = f["name"].rsplit(".", 1)[0]
        # A file named after a module of Python's own would be confused with it: one already loaded would win over
        # the file, and one not yet loaded would lose to it. Either way the program would not mean what it says.
        if clash is None and (stem in _sys.stdlib_module_names or stem in _sys.modules):
            clash = f["name"]
    _sys.path.insert(0, _PROJECT_DIR)
    _os.chdir(_PROJECT_DIR)
    _importlib.invalidate_caches()
    broken = None
    if clash is not None:
        broken = 'The file "' + clash + '" has the name of a module that Python has of its own ("' + clash.rsplit(".", 1)[0] + '"), so the two would be confused. Give the file another name.'
    return _PROJECT_DIR + "/" + project["entry"], broken


def _error_text(exc):
    if isinstance(exc, SyntaxError) and exc.filename in _FILES:
        return "SyntaxError: " + str(exc.msg) + _at(exc.filename, exc.lineno)
    if isinstance(exc, RecursionError):
        return "RecursionError: the code called itself too many times" + _where(exc)
    if isinstance(exc, MemoryError):
        return "MemoryError: the code asked for too much memory" + _where(exc)
    return _clip(type(exc).__name__ + ": " + str(exc)) + _where(exc)


class _Wrong(AssertionError):
    pass


def __pace_run(spec_json, emit):
    spec = _json.loads(spec_json)
    source, tests, cap = spec["source"], spec["tests"], spec["outputBytes"]
    def sender(stream):
        return lambda text: emit("out", _json.dumps({"stream": stream, "text": text}))

    def cut():
        emit("truncated", "{}")

    out, err = _Capped(sender("stdout"), cut, cap), _Capped(sender("stderr"), cut, cap)
    old = (_sys.stdout, _sys.stderr, _sys.stdin)
    _sys.stdout, _sys.stderr, _sys.stdin = out, err, _io.StringIO("")
    __pace_block()

    # A level's project of several files: the files are written side by side first, and the run starts in the entry file.
    project = spec.get("project")
    entry, unusable = ("solution.py", None) if not project else __pace_files(project)
    try:
        code, broken = compile(source, entry, "exec"), None
    except BaseException as e:
        code, broken = None, _error_text(e)
    if unusable is not None:
        code, broken = None, unusable

    seen = {}

    class Case(_unittest.TestCase):
        pass

    def make(t):
        def run(self):
            if code is None:
                raise SyntaxError(broken)
            if t["kind"] == "expression":
                scope = {"__name__": "solution"}
                exec(code, scope)
                actual = eval(compile(t["expr"], "<test>", "eval"), scope)
                expected = eval(compile(t["expect"], "<expected>", "eval"), scope)
                seen[t["id"]] = (_show(expected), _show(actual))
                if not _same(actual, expected):
                    raise _Wrong()
            else:
                tee = _Tee(out, cap)
                _sys.stdin, _sys.stdout = _io.StringIO(t["stdin"]), tee
                try:
                    exec(code, {"__name__": "__main__", "__file__": entry} if project else {"__name__": "__main__"})
                except SystemExit:
                    pass
                finally:
                    _sys.stdout, _sys.stdin = out, _io.StringIO("")
                expected, actual = _norm(t["expect_stdout"]), _norm(tee.text())
                seen[t["id"]] = (_clip(_json.dumps(expected)), _clip(_json.dumps(actual)))
                if tee.overflow:
                    # More was printed than is kept. What was dropped cannot be compared, so this cannot pass.
                    seen[t["id"]] = (_clip(_json.dumps(expected)), "more output than can be compared")
                    raise _Wrong()
                if actual != expected:
                    raise _Wrong()

        return run

    names = {}
    for i, t in enumerate(tests):
        name = "test_%03d" % i
        names[name] = t
        setattr(Case, name, make(t))

    class Result(_unittest.TestResult):
        def _report(self, test, reason, exc=None):
            t = names[test._testMethodName]
            expected, actual = seen.get(t["id"], (None, None))
            message = None
            if reason == "error":
                message = broken if code is None else _error_text(exc)
                expected = actual = None
            emit("test", _json.dumps({"id": t["id"], "passed": reason == "pass", "reason": reason, "expected": expected, "actual": actual, "message": message, "rows": None}))

        def addSuccess(self, test):
            self._report(test, "pass")

        def addFailure(self, test, err):
            self._report(test, "wrong")

        def addError(self, test, err):
            self._report(test, "error", err[1])

    try:
        for name in names:
            result = Result()
            Case(name).run(result)
            out.flush()
            err.flush()
    finally:
        out.flush()
        err.flush()
        _sys.stdout, _sys.stderr, _sys.stdin = old
`;
