"""macOS Keychain credential helper for storing AI provider API keys securely."""
from __future__ import annotations
import subprocess
import sys

SERVICE_NAME = "com.reelforge.studio.apikeys"


def is_supported() -> bool:
    return sys.platform == "darwin"


def set_secret(account: str, secret: str) -> bool:
    if not is_supported():
        return False
    if not secret:
        return delete_secret(account)
    res = subprocess.run(
        [
            "/usr/bin/security",
            "add-generic-password",
            "-U",
            "-s",
            SERVICE_NAME,
            "-a",
            account,
            "-w",
            secret,
        ],
        capture_output=True,
        text=True,
    )
    return res.returncode == 0


def get_secret(account: str) -> str:
    if not is_supported():
        return ""
    res = subprocess.run(
        [
            "/usr/bin/security",
            "find-generic-password",
            "-s",
            SERVICE_NAME,
            "-a",
            account,
            "-w",
        ],
        capture_output=True,
        text=True,
    )
    if res.returncode == 0:
        return res.stdout.strip()
    return ""


def delete_secret(account: str) -> bool:
    if not is_supported():
        return False
    res = subprocess.run(
        [
            "/usr/bin/security",
            "delete-generic-password",
            "-s",
            SERVICE_NAME,
            "-a",
            account,
        ],
        capture_output=True,
        text=True,
    )
    return res.returncode == 0
