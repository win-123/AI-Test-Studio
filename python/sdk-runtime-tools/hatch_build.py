from __future__ import annotations

import json
import os
import platform
from pathlib import Path

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


def _platforms() -> dict[str, str]:
    path = Path(__file__).with_name("platforms.json")
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or not payload:
        raise RuntimeError(f"{path} must contain platform tags")
    result: dict[str, str] = {}
    for key, value in payload.items():
        if not isinstance(key, str) or not isinstance(value, dict) or set(value) != {"tag"} or not isinstance(value["tag"], str):
            raise RuntimeError(f"invalid runtime-tools platform entry: {key!r}")
        result[key] = value["tag"]
    return result


PLATFORMS = _platforms()


def _host_tag() -> str:
    machine = platform.machine().lower()
    arch = "arm64" if machine in {"arm64", "aarch64"} else "x64" if machine in {"x86_64", "amd64"} else machine
    system = platform.system().lower()
    prefix = {"linux": "linux", "darwin": "macos", "windows": "win"}.get(system)
    key = f"{prefix}-{arch}" if prefix else system
    try:
        return PLATFORMS[key]
    except KeyError as error:
        raise RuntimeError(f"unsupported runtime-tools build platform: {key}") from error


class RuntimeToolsBuildHook(BuildHookInterface):
    def initialize(self, version: str, build_data: dict[str, object]) -> None:
        if version == "editable":
            return
        if self.target_name == "sdist":
            raise RuntimeError("deepseek-harness-runtime-tools is wheel-only")
        tag = os.environ.get("DSH_RUNTIME_TOOLS_PLATFORM_TAG") or _host_tag()
        if tag not in PLATFORMS.values():
            raise RuntimeError(f"unsupported DSH_RUNTIME_TOOLS_PLATFORM_TAG {tag!r}")
        binary = Path(self.root) / "src" / "deepseek_harness_runtime_tools" / "bin"
        expected = "rg.exe" if tag == "win_amd64" else "rg"
        entries = sorted(path.name for path in binary.iterdir()) if binary.is_dir() else []
        if entries != [expected]:
            raise RuntimeError(f"runtime-tools wheel {tag} must contain only {expected}; found {entries}")
        path = binary / expected
        if not path.is_file():
            raise RuntimeError(f"ripgrep executable is missing: {path}")
        if tag != "win_amd64" and path.stat().st_mode & 0o100 == 0:
            raise RuntimeError(f"ripgrep executable is not executable: {path}")
        build_data["pure_python"] = False
        build_data["infer_tag"] = False
        build_data["tag"] = f"py3-none-{tag}"
