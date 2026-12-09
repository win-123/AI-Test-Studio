#!/usr/bin/env python3
"""Stage and build one Python wheel at the repository version."""

from __future__ import annotations

import argparse
import email
import json
import os
import re
import runpy
import shutil
import stat
import subprocess
import tempfile
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SDK_DISTRIBUTION = "deepseek-harness-sdk"
RUNTIME_DISTRIBUTION = "deepseek-harness-runtime-bin"
RUNTIME_TOOLS_DISTRIBUTION = "deepseek-harness-runtime-tools"
TOOLS_PLATFORM_MANIFEST = ROOT / "python" / "sdk-runtime-tools" / "platforms.json"
PLATFORM_MANIFEST = ROOT / "python" / "sdk-runtime" / "platforms.json"


def load_platforms(path: Path = PLATFORM_MANIFEST) -> dict[str, tuple[str, str]]:
    """Load the release platform tag and executable pairs from the build manifest."""
    try:
        payload = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"could not read runtime platform manifest from {path}") from error
    if not isinstance(payload, dict) or not payload:
        raise ValueError(f"{path} must contain a non-empty platform object")
    platforms: dict[str, tuple[str, str]] = {}
    for name, raw in payload.items():
        if (
            not isinstance(name, str)
            or not isinstance(raw, dict)
            or set(raw) != {"tag", "executable"}
            or not isinstance(raw["tag"], str)
            or not isinstance(raw["executable"], str)
        ):
            raise ValueError(f"{path} platform entries must contain string tag and executable fields")
        platforms[name] = (raw["tag"], raw["executable"])
    return platforms


PLATFORMS = load_platforms()


def load_tools_platforms() -> dict[str, str]:
    payload = json.loads(TOOLS_PLATFORM_MANIFEST.read_text())
    return {name: value["tag"] for name, value in payload.items()}


def runtime_filenames(executable_name: str) -> tuple[str, ...]:
    """Return the exact platform payload names for one runtime executable."""
    names = (executable_name,)
    return (*names, f"{executable_name}-spawn-helper") if "-macos-" in executable_name else names


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", choices=("sdk", "runtime", "tools"), required=True)
    parser.add_argument(
        "--tag",
        help="optional python-v<repository-version> release tag; it must match package.json",
    )
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--platform", choices=tuple(PLATFORMS))
    parser.add_argument("--runtime-exe", type=Path)
    parser.add_argument("--runtime-rg", type=Path)
    args = parser.parse_args()
    version = repository_version()
    validate_release_tag(args.tag, version)
    # Wheels carry the PEP 440 spelling; the tag keeps the repository spelling.
    wheel_version = pep440_version(version)
    if args.package == "runtime" and (args.platform is None or args.runtime_exe is None or args.runtime_rg is not None):
        parser.error("runtime builds require --platform and --runtime-exe only")
    if args.package == "tools" and (args.platform is None or args.runtime_rg is None or args.runtime_exe is not None):
        parser.error("tools builds require --platform and --runtime-rg only")
    if args.package == "sdk" and (args.platform is not None or args.runtime_exe is not None or args.runtime_rg is not None):
        parser.error("SDK builds do not accept platform or runtime binary arguments")

    output_dir = args.output_dir.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="dsh-python-release-") as temporary:
        staging = Path(temporary) / args.package
        if args.package == "sdk":
            stage_sdk(staging, wheel_version)
            environment = None
            expected = output_dir / f"deepseek_harness_sdk-{wheel_version}-py3-none-any.whl"
        elif args.package == "runtime":
            platform_tag, executable_name = PLATFORMS[args.platform]
            stage_runtime(staging, wheel_version, args.runtime_exe.resolve(), executable_name)
            environment = {"DSH_RUNTIME_PLATFORM_TAG": platform_tag}
            expected = output_dir / f"deepseek_harness_runtime_bin-{wheel_version}-py3-none-{platform_tag}.whl"
        else:
            platform_tag = load_tools_platforms()[args.platform]
            stage_tools(staging, wheel_version, args.runtime_rg.resolve(), "rg.exe" if args.platform == "win-x64" else "rg")
            environment = {"DSH_RUNTIME_TOOLS_PLATFORM_TAG": platform_tag}
            expected = output_dir / f"deepseek_harness_runtime_tools-{wheel_version}-py3-none-{platform_tag}.whl"
        command = ["uv", "build", "--wheel", "--out-dir", str(output_dir), str(staging)]
        subprocess.run(command, cwd=ROOT, env=None if environment is None else {**os.environ, **environment}, check=True)
    if not expected.is_file():
        raise RuntimeError(f"build did not produce expected wheel: {expected}")
    platform_info = None if args.platform is None else (
        (load_tools_platforms()[args.platform], "rg.exe" if args.platform == "win-x64" else "rg")
        if args.package == "tools" else PLATFORMS[args.platform]
    )
    verify_wheel(expected, args.package, wheel_version, platform_info)
    print(expected)


def repository_version(root: Path = ROOT) -> str:
    package_json = root / "package.json"
    try:
        payload = json.loads(package_json.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"could not read repository version from {package_json}") from error
    version = payload.get("version") if isinstance(payload, dict) else None
    if not isinstance(version, str) or re.fullmatch(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?", version) is None:
        raise ValueError(
            f"{package_json} version must be X.Y.Z with an optional prerelease segment, got {version!r}"
        )
    return version


def pep440_version(version: str) -> str:
    """The Python spelling of a repository version.

    A release candidate is `0.0.1-rc.1` in the repository and `0.0.1rc1` under
    PEP 440. Build backends normalize to the latter, so the wheel filename and
    metadata carry it: comparing them against the repository spelling would
    reject every prerelease build.
    """
    stable, separator, prerelease = version.partition("-")
    if not separator:
        return stable
    match = re.fullmatch(r"(a|b|c|rc|alpha|beta|pre|preview)\.?(\d+)", prerelease)
    if match is None:
        raise ValueError(
            f"prerelease segment {prerelease!r} has no PEP 440 spelling; use rc.N, alpha.N, or beta.N"
        )
    identifier = {"alpha": "a", "beta": "b", "c": "rc", "pre": "rc", "preview": "rc"}.get(
        match.group(1), match.group(1)
    )
    return f"{stable}{identifier}{match.group(2)}"


def validate_release_tag(tag: str | None, version: str) -> None:
    if tag is None:
        return
    expected = f"python-v{version}"
    if tag != expected:
        raise ValueError(
            f"release tag must match repository version: expected {expected!r}, got {tag!r}"
        )


def copy_package(source: Path, destination: Path) -> None:
    generated_parent = source / "src" / "deepseek_harness_runtime"
    ignore_files = shutil.ignore_patterns(
        ".venv", ".pytest_cache", "__pycache__", "*.pyc", "dist", "node_modules",
    )

    def ignore(directory: str, names: list[str]) -> set[str]:
        ignored = ignore_files(directory, names)
        if Path(directory) == generated_parent:
            ignored.add("runtime")
        return ignored

    shutil.copytree(
        source,
        destination,
        ignore=ignore,
    )


def rewrite_version(pyproject: Path, version: str) -> None:
    text, count = re.subn(
        r'^version = "[^"]+"$',
        f'version = "{version}"',
        pyproject.read_text(),
        count=1,
        flags=re.MULTILINE,
    )
    if count != 1:
        raise RuntimeError(f"could not rewrite version in {pyproject}")
    pyproject.write_text(text)


def stage_license_files(destination: Path, *, include_notices: bool) -> None:
    """Copy legal files and declare them as wheel license payloads."""
    shutil.copy2(ROOT / "LICENSE", destination / "LICENSE")
    license_files = '["LICENSE"]'
    if include_notices:
        shutil.copy2(ROOT / "THIRD_PARTY_NOTICES.md", destination / "THIRD_PARTY_NOTICES.md")
        license_files = '["LICENSE", "THIRD_PARTY_NOTICES.md"]'
    pyproject = destination / "pyproject.toml"
    text, count = re.subn(
        r'^(license = "[^"]+")$',
        rf"\1\nlicense-files = {license_files}",
        pyproject.read_text(),
        count=1,
        flags=re.MULTILINE,
    )
    if count != 1:
        raise RuntimeError(f"could not declare license files in {pyproject}")
    pyproject.write_text(text)


def stage_sdk(destination: Path, version: str) -> None:
    copy_package(ROOT / "python" / "sdk", destination)
    stage_license_files(destination, include_notices=False)
    pyproject = destination / "pyproject.toml"
    rewrite_version(pyproject, version)
    text, count = re.subn(
        r'"deepseek-harness-runtime-bin==[^"]+"',
        f'"deepseek-harness-runtime-bin=={version}"',
        pyproject.read_text(),
        count=1,
    )
    if count != 1:
        raise RuntimeError("SDK must contain exactly one runtime dependency pin")
    text, count = re.subn(
        r'"deepseek-harness-runtime-tools==[^"]+"',
        f'"deepseek-harness-runtime-tools=={version}"',
        text,
        count=1,
    )
    if count != 1:
        raise RuntimeError("SDK must contain exactly one runtime-tools dependency pin")
    pyproject.write_text(text)


def stage_tools(destination: Path, version: str, executable: Path, executable_name: str) -> None:
    if executable.name != executable_name:
        raise ValueError(f"ripgrep executable must be named {executable_name}, got {executable.name}")
    copy_package(ROOT / "python" / "sdk-runtime-tools", destination)
    stage_license_files(destination, include_notices=True)
    rewrite_version(destination / "pyproject.toml", version)
    binary_dir = destination / "src" / "deepseek_harness_runtime_tools" / "bin"
    binary_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(executable, binary_dir / executable_name)


def stage_runtime(destination: Path, version: str, executable: Path, executable_name: str) -> None:
    if executable.name != executable_name:
        raise ValueError(
            f"runtime executable must be named {executable_name}, got {executable.name}"
        )
    copy_package(ROOT / "python" / "sdk-runtime", destination)
    stage_license_files(destination, include_notices=True)
    rewrite_version(destination / "pyproject.toml", version)
    runtime_dir = destination / "src" / "deepseek_harness_runtime" / "runtime"
    runtime_dir.mkdir(parents=True, exist_ok=True)
    source_directory = executable.parent
    for filename in runtime_filenames(executable_name):
        shutil.copy2(source_directory / filename, runtime_dir / filename)
    pyproject = destination / "pyproject.toml"
    text, count = re.subn(
        r'"deepseek-harness-runtime-tools==[^"]+"',
        f'"deepseek-harness-runtime-tools=={version}"',
        pyproject.read_text(),
        count=1,
    )
    if count != 1:
        raise RuntimeError("Runtime wheel must pin exactly one runtime-tools dependency")
    pyproject.write_text(text)
    resources = executable_name.removeprefix("deepseek-harness-sdk-runtime-").removesuffix(".exe")
    # Wheels materialize interpreter aliases because pip does not restore symlinks.
    shutil.copytree(source_directory / resources, runtime_dir / resources)


def verify_wheel(
    wheel: Path,
    package: str,
    version: str,
    platform: tuple[str, str] | None,
) -> None:
    wheel_size = wheel.stat().st_size
    if wheel_size > 100_000_000:
        # Keep the PyPI limit strict, but make an oversized release artifact
        # actionable: identify the largest compressed payloads before failing.
        print(
            f"Runtime wheel size breakdown: {wheel_size} bytes "
            f"(limit: 100000000; over by {wheel_size - 100_000_000} bytes)"
        )
        try:
            with zipfile.ZipFile(wheel) as archive:
                members = sorted(
                    archive.infolist(),
                    key=lambda member: (member.compress_size, member.file_size, member.filename),
                    reverse=True,
                )
                print("Largest wheel members by compressed size:")
                for member in members[:30]:
                    ratio = (
                        member.compress_size / member.file_size
                        if member.file_size
                        else 0.0
                    )
                    print(
                        f"  {member.compress_size:>12} compressed / "
                        f"{member.file_size:>12} uncompressed / "
                        f"{ratio:>6.1%} / {member.filename}"
                    )
        except zipfile.BadZipFile:
            # Unit tests and interrupted builds may leave a size-only sentinel;
            # preserve the size-limit failure instead of masking it as ZIP damage.
            print("Wheel member breakdown unavailable: artifact is not a valid ZIP archive")
        raise RuntimeError(
            f"{wheel} is {wheel_size} bytes and exceeds the PyPI "
            "single-file limit of 100000000 bytes"
        )
    expected_tag = "py3-none-any" if platform is None else f"py3-none-{platform[0]}"
    expected_distribution = {
        "sdk": SDK_DISTRIBUTION,
        "runtime": RUNTIME_DISTRIBUTION,
        "tools": RUNTIME_TOOLS_DISTRIBUTION,
    }[package]
    dist_info = f"{expected_distribution.replace('-', '_')}-{version}.dist-info"
    with zipfile.ZipFile(wheel) as archive:
        wheel_metadata_path = f"{dist_info}/WHEEL"
        metadata_path = f"{dist_info}/METADATA"
        wheel_metadata = email.message_from_bytes(archive.read(wheel_metadata_path))
        metadata = email.message_from_bytes(archive.read(metadata_path))
        if wheel_metadata.get_all("Tag") != [expected_tag]:
            raise RuntimeError(f"{wheel} has wrong WHEEL tags: {wheel_metadata.get_all('Tag')}")
        if metadata.get("Version") != version:
            raise RuntimeError(f"{wheel} has version {metadata.get('Version')}, expected {version}")
        if metadata.get("Name") != expected_distribution:
            raise RuntimeError(
                f"{wheel} has distribution name {metadata.get('Name')}, expected {expected_distribution}"
            )
        if metadata.get("License-Expression") != "MIT":
            raise RuntimeError(
                f"{wheel} has license expression {metadata.get('License-Expression')}, expected MIT"
            )
        expected_license_files = ["LICENSE"] if package == "sdk" else ["LICENSE", "THIRD_PARTY_NOTICES.md"]
        license_files = [Path(name).name for name in metadata.get_all("License-File") or []]
        if license_files != expected_license_files:
            raise RuntimeError(
                f"{wheel} has license files {license_files}, expected {expected_license_files}"
            )
        runtime_payload = [
            name for name in archive.namelist() if name.startswith("deepseek_harness_runtime/runtime/")
        ]
        tools_payload = [
            name for name in archive.namelist() if name.startswith("deepseek_harness_runtime_tools/bin/")
        ]
        if package == "tools":
            assert platform is not None
            expected_name = platform[1]
            found_names = [Path(name).name for name in tools_payload if not name.endswith("/")]
            if found_names != [expected_name]:
                raise RuntimeError(f"{wheel} tools payload must contain only {expected_name}, found {found_names}")
            mode = archive.getinfo(f"deepseek_harness_runtime_tools/bin/{expected_name}").external_attr >> 16
            if platform[0] != "win_amd64" and mode & stat.S_IXUSR == 0:
                raise RuntimeError(f"{wheel} ripgrep executable lost its executable bit")
        elif package == "runtime":
            assert platform is not None
            resources = platform[1].removeprefix("deepseek-harness-sdk-runtime-").removesuffix(".exe")
            expected_files = sorted((*runtime_filenames(platform[1]), resources))
            found_files = sorted({name.split("/runtime/", 1)[1].split("/", 1)[0] for name in runtime_payload})
            if found_files != expected_files:
                raise RuntimeError(f"{wheel} runtime payload must be {expected_files}, found {found_files}")
            validate = runpy.run_path(str(ROOT / "python/sdk-runtime/src/deepseek_harness_runtime/_resources.py"))["validate_downloads"]
            target = next(name for name, value in PLATFORMS.items() if value == platform)
            validate(zipfile.Path(archive, f"deepseek_harness_runtime/runtime/{resources}/"), target)
            for runtime_file in runtime_payload:
                if "/" in runtime_file.split("/runtime/", 1)[1]:
                    continue
                mode = archive.getinfo(runtime_file).external_attr >> 16
                if platform[0] != "win_amd64" and mode & stat.S_IXUSR == 0:
                    raise RuntimeError(f"{wheel} runtime executable lost its executable bit: {runtime_file}")
        elif package == "sdk" and (runtime_payload or tools_payload):
            raise RuntimeError(f"SDK wheel unexpectedly contains runtime payloads: {runtime_payload + tools_payload}")
        if package == "runtime" and tools_payload:
            raise RuntimeError(f"Runtime wheel unexpectedly contains tools payloads: {tools_payload}")
        requirements = metadata.get_all("Requires-Dist") or []
        if package == "sdk":
            for distribution in (RUNTIME_DISTRIBUTION, RUNTIME_TOOLS_DISTRIBUTION):
                expected_requirement = f"{distribution}=={version}"
                if expected_requirement not in requirements:
                    raise RuntimeError(f"{wheel} does not pin {expected_requirement}; found {requirements}")
        if package == "runtime":
            expected_requirement = f"{RUNTIME_TOOLS_DISTRIBUTION}=={version}"
            if expected_requirement not in requirements:
                raise RuntimeError(f"{wheel} does not pin {expected_requirement}; found {requirements}")


if __name__ == "__main__":
    main()
