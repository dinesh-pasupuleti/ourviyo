"""Shared by the owner-run tools: the database connection of backup.py (password typed at a hidden prompt)."""
import importlib.util, pathlib, re, sys

_spec = importlib.util.spec_from_file_location("ourviyo_backup", pathlib.Path(__file__).with_name("backup.py"))
backup = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(backup)

stop, psql = backup.stop, backup.psql


def project(ref):
    if not re.fullmatch(r"[a-z]{20}", ref or ""):
        stop("the first argument is the 20-letter project ref")
    return ref


def uuid_arg(value):
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", value or ""):
        stop("that is not an id")
    return value
