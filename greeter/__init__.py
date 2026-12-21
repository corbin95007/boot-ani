"""Ubuntu boot-ani backend package (pure Python 3 standard library)."""

from __future__ import annotations

import importlib
from typing import Any

__all__ = [
    "system_probe",
    "config_store",
]


def __getattr__(name: str) -> Any:
    """Lazy-load submodules without triggering RuntimeWarning on `python3 -m greeter.*`."""
    if name in __all__:
        mod = importlib.import_module(f".{name}", __name__)
        globals()[name] = mod
        return mod
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
