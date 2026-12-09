"""Locate the platform-specific ripgrep executable shipped with this wheel."""

from __future__ import annotations

import platform
import sys
from pathlib import Path


def bundled_ripgrep_path() -> Path:
    """Return the absolute path to the installed platform ripgrep executable."""
    system = sys.platform
    machine = platform.machine().lower()
    arch = "arm64" if machine in {"arm64", "aarch64"} else "x64" if machine in {"x86_64", "amd64"} else machine
    if system == "win32" and arch == "x64":
        name = "rg.exe"
    elif system in {"linux", "darwin"} and arch in {"x64", "arm64"}:
        name = "rg"
    else:
        raise FileNotFoundError(
            f"deepseek-harness-runtime-tools does not support this platform "
            f"(sys.platform={system!r}, machine={machine!r})"
        )
    path = Path(__file__).resolve().parent / "bin" / name
    if not path.is_file():
        raise FileNotFoundError(f"deepseek-harness-runtime-tools is missing its executable: {path}")
    if system != "win32" and not path.stat().st_mode & 0o111:
        raise FileNotFoundError(f"deepseek-harness-runtime-tools executable is not executable: {path}")
    return path


__all__ = ["bundled_ripgrep_path"]
