"""Atomic JSON persistence for Studio projects, media packs, exports, and model connectors."""
from __future__ import annotations
import json
import os
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from server import keychain

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "workspace_data"
PROJECTS_DIR = DATA_DIR / "projects"
CONNECTORS_FILE = DATA_DIR / "connectors.json"
ACTIVE_PROJECT_FILE = DATA_DIR / "active_project.txt"
_STORE_LOCK = threading.RLock()

DATA_DIR.mkdir(parents=True, exist_ok=True)
PROJECTS_DIR.mkdir(parents=True, exist_ok=True)


def _atomic_write(path: Path, payload: Any) -> None:
    with _STORE_LOCK:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.tmp.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex[:8]}")
        content = json.dumps(payload, indent=2)
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)


def _load_json_resilient(path: Path) -> Any:
    with _STORE_LOCK:
        raw = path.read_text(encoding="utf-8")
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            decoder = json.JSONDecoder()
            obj, _ = decoder.raw_decode(raw.lstrip())
            _atomic_write(path, obj)
            return obj


def default_connectors() -> dict[str, Any]:
    return {
        "activeProvider": "local",
        "activeModel": "smart-local-planner",
        "providers": {
            "anthropic": {
                "label": "Anthropic (Claude)",
                "apiType": "anthropic",
                "apiKey": "",
                "baseUrl": "https://api.anthropic.com",
                "model": "claude-sonnet-4-5-20250929",
                "models": [
                    "claude-sonnet-4-5-20250929",
                    "claude-opus-4-1-20250805",
                    "claude-haiku-3-5-20241022",
                ],
            },
            "gemini": {
                "label": "Google Gemini",
                "apiType": "gemini",
                "apiKey": "",
                "baseUrl": "https://generativelanguage.googleapis.com",
                "model": "gemini-2.5-flash",
                "models": [
                    "gemini-2.5-flash",
                    "gemini-2.5-pro",
                    "gemini-2.0-flash",
                ],
            },
            "openai": {
                "label": "OpenAI",
                "apiType": "openai",
                "apiKey": "",
                "baseUrl": "https://api.openai.com/v1",
                "model": "gpt-4.1",
                "models": ["gpt-4.1", "gpt-4o", "o4-mini"],
            },
            "openrouter": {
                "label": "OpenRouter",
                "apiType": "openai",
                "apiKey": "",
                "baseUrl": "https://openrouter.ai/api/v1",
                "model": "anthropic/claude-sonnet-4",
                "models": [
                    "anthropic/claude-sonnet-4",
                    "google/gemini-2.5-pro",
                    "openai/gpt-4.1",
                    "deepseek/deepseek-chat-v3-0324",
                ],
            },
            "nvidia": {
                "label": "NVIDIA NIM",
                "apiType": "openai",
                "apiKey": "",
                "baseUrl": "https://integrate.api.nvidia.com/v1",
                "model": "meta/llama-3.3-70b-instruct",
                "models": [
                    "meta/llama-3.3-70b-instruct",
                    "nvidia/llama-3.1-nemotron-70b-instruct",
                    "qwen/qwen2.5-coder-32b-instruct",
                ],
            },
            "groq": {
                "label": "Groq",
                "apiType": "openai",
                "apiKey": "",
                "baseUrl": "https://api.groq.com/openai/v1",
                "model": "llama-3.3-70b-versatile",
                "models": [
                    "llama-3.3-70b-versatile",
                    "qwen-qwq-32b",
                ],
            },
            "ollama": {
                "label": "Ollama (Local LLM)",
                "apiType": "ollama",
                "apiKey": "",
                "baseUrl": "http://localhost:11434",
                "model": "llama3.1:8b",
                "models": ["llama3.1:8b", "qwen2.5:14b", "mistral"],
            },
            "local": {
                "label": "Smart Local Planner (Offline)",
                "apiType": "local",
                "apiKey": "",
                "baseUrl": "",
                "model": "smart-local-planner",
                "models": ["smart-local-planner"],
            },
        },
    }


def load_connectors() -> dict[str, Any]:
    with _STORE_LOCK:
        defaults = default_connectors()
        if not CONNECTORS_FILE.exists():
            _atomic_write(CONNECTORS_FILE, defaults)
            return defaults
        try:
            saved = _load_json_resilient(CONNECTORS_FILE)
        except Exception:
            return defaults
        # Merge any missing default providers & apiType fields cleanly
        migrated = False
        for pid, pdata in defaults["providers"].items():
            if pid not in saved.get("providers", {}):
                saved.setdefault("providers", {})[pid] = pdata
            else:
                saved["providers"][pid].setdefault("apiType", pdata["apiType"])
        # Hydrate API keys from macOS Keychain (and migrate any legacy plaintext key out of connectors.json)
        if keychain.is_supported():
            for pid, p in saved.get("providers", {}).items():
                legacy_key = str(p.get("apiKey") or "").strip()
                if legacy_key and not legacy_key.startswith("••••"):
                    if keychain.set_secret(pid, legacy_key):
                        p["apiKey"] = ""
                        p["hasKey"] = True
                        migrated = True
                kc_key = keychain.get_secret(pid)
                if kc_key:
                    p["apiKey"] = kc_key
                    p["hasKey"] = True
            if migrated:
                scrubbed = json.loads(json.dumps(saved))
                for p in scrubbed.get("providers", {}).values():
                    p["apiKey"] = ""
                _atomic_write(CONNECTORS_FILE, scrubbed)
        return saved


def save_connectors(data: dict[str, Any]) -> dict[str, Any]:
    with _STORE_LOCK:
        current = load_connectors()
        if "activeProvider" in data:
            current["activeProvider"] = data["activeProvider"]
        if "activeModel" in data:
            current["activeModel"] = data["activeModel"]
        for pid, incoming in data.get("providers", {}).items():
            safe_pid = "".join(c for c in pid if c.isalnum() or c in "-_")
            if not safe_pid:
                continue
            if safe_pid not in current["providers"]:
                current["providers"][safe_pid] = {
                    "label": str(incoming.get("label") or safe_pid),
                    "apiType": str(incoming.get("apiType") or "openai"),
                    "apiKey": "",
                    "baseUrl": str(incoming.get("baseUrl") or ""),
                    "model": str(incoming.get("model") or ""),
                    "models": list(incoming.get("models") or []),
                    "custom": True,
                }
            target = current["providers"][safe_pid]
            for key in ("label", "apiType", "baseUrl", "model", "models"):
                if key in incoming and incoming[key] is not None:
                    target[key] = incoming[key]
            # Only overwrite apiKey if a non-masked key is explicitly provided (or empty string to clear)
            if "apiKey" in incoming and incoming["apiKey"] is not None:
                val = str(incoming["apiKey"]).strip()
                if not val.startswith("••••"):
                    target["apiKey"] = val
                    target["hasKey"] = bool(val)
                    if keychain.is_supported():
                        keychain.set_secret(safe_pid, val)

        to_disk = json.loads(json.dumps(current))
        if keychain.is_supported():
            for p in to_disk.get("providers", {}).values():
                p["hasKey"] = bool(p.get("apiKey") or p.get("hasKey"))
                p["apiKey"] = ""
        _atomic_write(CONNECTORS_FILE, to_disk)
        return sanitize_connectors(current)


def delete_connector(provider_id: str) -> dict[str, Any]:
    with _STORE_LOCK:
        current = load_connectors()
        defaults = default_connectors()["providers"]
        if provider_id in current["providers"] and provider_id not in defaults:
            del current["providers"][provider_id]
            if keychain.is_supported():
                keychain.delete_secret(provider_id)
            if current.get("activeProvider") == provider_id:
                current["activeProvider"] = "local"
                current["activeModel"] = "smart-local-planner"
            to_disk = json.loads(json.dumps(current))
            if keychain.is_supported():
                for p in to_disk.get("providers", {}).values():
                    p["hasKey"] = bool(p.get("apiKey") or p.get("hasKey"))
                    p["apiKey"] = ""
            _atomic_write(CONNECTORS_FILE, to_disk)
        return sanitize_connectors(current)


def sanitize_connectors(data: dict[str, Any]) -> dict[str, Any]:
    out = json.loads(json.dumps(data))
    for pid, p in out.get("providers", {}).items():
        key = p.get("apiKey", "")
        has_key = bool(key) or bool(p.get("hasKey"))
        p["hasKey"] = has_key
        if key:
            p["apiKey"] = f"••••{key[-4:]}" if len(key) > 4 else "••••"
        elif has_key:
            p["apiKey"] = "••••"
        else:
            p["apiKey"] = ""
    return out


def project_dir(project_id: str) -> Path:
    safe = "".join(c for c in project_id if c.isalnum() or c in "-_")
    if not safe:
        raise ValueError("Invalid project id")
    return PROJECTS_DIR / safe


def get_active_project_id() -> str | None:
    if ACTIVE_PROJECT_FILE.exists():
        val = ACTIVE_PROJECT_FILE.read_text(encoding="utf-8").strip()
        if val and (PROJECTS_DIR / val / "project.json").exists():
            return val
    return None


def set_active_project_id(project_id: str) -> None:
    ACTIVE_PROJECT_FILE.write_text(project_id, encoding="utf-8")


def list_projects() -> list[dict[str, Any]]:
    with _STORE_LOCK:
        items: list[dict[str, Any]] = []
        for p in sorted(PROJECTS_DIR.iterdir()):
            meta = p / "project.json"
            if meta.is_file():
                try:
                    items.append(_load_json_resilient(meta))
                except Exception:
                    continue
        items.sort(key=lambda x: x.get("updatedAt", 0), reverse=True)
        return items


def create_project(name: str = "Untitled Reel") -> dict[str, Any]:
    pid = f"proj_{uuid.uuid4().hex[:10]}"
    pdir = project_dir(pid)
    for sub in ("raw", "media", "previews", "exports", "luts"):
        (pdir / sub).mkdir(parents=True, exist_ok=True)
    now = time.time()
    proj = {
        "id": pid,
        "name": name.strip() or "Untitled Reel",
        "createdAt": now,
        "updatedAt": now,
        "video": None,
        "waveform": [],
        "timeline": [],
        "transcript": [],
        "mediaPacks": [],
        "activeMediaPackId": None,
        "colorGrade": None,
        "colorScopes": None,
        "exports": [],
        "lastPreview": None,
    }
    _atomic_write(pdir / "project.json", proj)
    set_active_project_id(pid)
    return proj


def load_project(project_id: str) -> dict[str, Any]:
    with _STORE_LOCK:
        meta = project_dir(project_id) / "project.json"
        if not meta.exists():
            raise FileNotFoundError(f"Project '{project_id}' not found")
        return _load_json_resilient(meta)


def save_project(proj: dict[str, Any]) -> dict[str, Any]:
    with _STORE_LOCK:
        proj["updatedAt"] = time.time()
        _atomic_write(project_dir(proj["id"]) / "project.json", proj)
        return proj


def delete_project(project_id: str) -> None:
    pdir = project_dir(project_id)
    if pdir.exists():
        shutil.rmtree(pdir)
    if get_active_project_id() == project_id:
        remaining = list_projects()
        if remaining:
            set_active_project_id(remaining[0]["id"])
        elif ACTIVE_PROJECT_FILE.exists():
            ACTIVE_PROJECT_FILE.unlink()


def ensure_default_project() -> dict[str, Any]:
    with _STORE_LOCK:
        aid = get_active_project_id()
        if aid:
            try:
                return load_project(aid)
            except Exception:
                pass
        projs = list_projects()
        if projs:
            set_active_project_id(projs[0]["id"])
            return projs[0]
        return create_project("My First Reel")
