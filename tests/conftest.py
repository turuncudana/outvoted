"""Test setup.

Windows workaround: gltest's direct mode deletes a temp file while it is still open
as stdin, which Windows refuses (WinError 32). Ignore that one case; the file is in
the temp folder and gets cleaned up by the OS later.
"""
import os
import sys
import tempfile

if sys.platform == "win32":
    _unlink = os.unlink
    _tmp = os.path.normcase(tempfile.gettempdir())

    def _safe_unlink(path, *args, **kwargs):
        try:
            return _unlink(path, *args, **kwargs)
        except PermissionError:
            if os.path.normcase(str(path)).startswith(_tmp):
                return None
            raise

    os.unlink = _safe_unlink
