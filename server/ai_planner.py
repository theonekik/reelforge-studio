"""Multi-provider AI Prompt Director + Model Connector + Offline Smart Planner."""
from __future__ import annotations
import json
import re
import uuid
from typing import Any

import httpx

from engine.catalog import EFFECTS_BY_ID, EFFECTS_CATALOG, REEL_TEMPLATES
from engine.color_grade import (
    COLOR_LOOK_PRESETS,
    analyze_video_scopes,
    auto_balance_grade_from_scopes,
    sanitize_color_grade,
)
from engine.fx import ALIASES
from server.project_store import load_connectors


def _compact_catalog_text() -> str:
    lines = []
    for e in EFFECTS_CATALOG:
        opts = ", ".join(
            f"{o['key']}({o['type']}, default={o['default']!r})" for o in e.get("options", [])
        )
        lines.append(f"- {e['id']} [{e['category']} | {e['layer']}]: {e['summary']} | options: {opts or 'none'}")
    return "\n".join(lines)


def _normalize_effect_id(raw: str) -> str | None:
    key = raw.strip().lower().lstrip("/")
    if key in EFFECTS_BY_ID:
        return key
    if key in ALIASES and ALIASES[key] in EFFECTS_BY_ID:
        return ALIASES[key]
    for eid in EFFECTS_BY_ID:
        if key.replace(" ", "-") == eid:
            return eid
    return None


def _sanitize_timeline(items: list[dict[str, Any]], duration: float) -> list[dict[str, Any]]:
    dur = max(1.0, float(duration or 30.0))
    out: list[dict[str, Any]] = []
    for idx, raw in enumerate(items):
        fx_id = _normalize_effect_id(str(raw.get("fx", "")))
        if not fx_id:
            continue
        meta = EFFECTS_BY_ID[fx_id]
        start = max(0.0, min(dur - 0.2, float(raw.get("start", 0.0))))
        default_d = float(meta.get("defaultDuration", 3.0))
        end = float(raw.get("end", start + default_d))
        if end <= start:
            end = start + default_d
        end = min(dur, max(start + 0.3, end))

        defaults = {o["key"]: o["default"] for o in meta.get("options", [])}
        incoming_opts = dict(raw.get("options") or {})
        # Also allow flat option keys if model put them at top level
        for o in meta.get("options", []):
            if o["key"] in raw and o["key"] not in incoming_opts:
                incoming_opts[o["key"]] = raw[o["key"]]
        merged_opts = {**defaults, **{k: v for k, v in incoming_opts.items() if v is not None}}

        lane = int(raw.get("lane", 0 if meta["layer"] == "camera" else (1 if meta["layer"] == "grade" else 2)))
        out.append(
            {
                "id": str(raw.get("id") or f"fx_{uuid.uuid4().hex[:8]}"),
                "fx": fx_id,
                "start": round(start, 2),
                "end": round(end, 2),
                "lane": max(0, min(3, lane)),
                "options": merged_opts,
            }
        )
    return out


def _salvage_truncated_timeline_json(text: str) -> dict[str, Any] | None:
    """Recover complete timeline clip objects if an LLM hit max_tokens mid-JSON."""
    tl_match = re.search(r"""["']timeline["']\s*:\s*\[""", text)
    if not tl_match:
        return None
    sum_match = re.search(r"""["']summary["']\s*:\s*["']([^"'\n]{4,300})""", text[: tl_match.start()])
    summary = sum_match.group(1).strip() if sum_match else ""

    arr_src = text[tl_match.end() :]
    items: list[dict[str, Any]] = []
    idx = 0
    n = len(arr_src)
    while idx < n:
        ch = arr_src[idx]
        if ch == "]":
            break
        if ch != "{":
            idx += 1
            continue
        depth = 0
        in_str: str | None = None
        esc = False
        start = idx
        end_pos = -1
        while idx < n:
            c = arr_src[idx]
            if esc:
                esc = False
            elif c == "\\" and in_str:
                esc = True
            elif in_str:
                if c == in_str:
                    in_str = None
            elif c in ('"', "'"):
                in_str = c
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    end_pos = idx
                    break
            idx += 1
        if end_pos == -1:
            break
        chunk = arr_src[start : end_pos + 1]
        parsed_item = None
        try:
            parsed_item = json.loads(chunk)
        except Exception:
            try:
                import ast
                val = ast.literal_eval(chunk)
                if isinstance(val, dict):
                    parsed_item = val
            except Exception:
                parsed_item = None
        if isinstance(parsed_item, dict):
            items.append(parsed_item)
        idx = end_pos + 1
    if items:
        return {"summary": summary or f"Applied {len(items)} effects to the timeline.", "timeline": items}
    return None


def _extract_json_block(text: str) -> dict[str, Any]:
    cleaned = text.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned)
    if fence:
        cleaned = fence.group(1).strip()
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    candidate = cleaned[start : end + 1] if (start != -1 and end > start) else (cleaned[start:] if start != -1 else cleaned)

    try:
        obj = json.loads(candidate)
        if isinstance(obj, dict) and ("timeline" in obj or "grade" in obj):
            return obj
    except Exception:
        pass

    # Fallback 1: Python single-quoted dict syntax (ast.literal_eval)
    try:
        import ast
        obj = ast.literal_eval(candidate)
        if isinstance(obj, dict) and ("timeline" in obj or "grade" in obj):
            return obj
    except Exception:
        pass

    # Fallback 2: Salvage mixed-quote or truncated timeline array objects
    salvaged = _salvage_truncated_timeline_json(cleaned)
    if salvaged is not None:
        return salvaged

    # Final attempt if it was valid JSON without timeline/grade keys
    return json.loads(cleaned[start : end + 1] if (start != -1 and end > start) else cleaned)


def _find_word_time(prompt_lower: str, transcript: list[dict[str, Any]]) -> float | None:
    if not transcript:
        return None
    m = re.search(r"""(?:when i say|on the word|on word|at word|say)\s+['"]?([a-z0-9\-']+)['"]?""", prompt_lower)
    if not m:
        return None
    target = m.group(1).strip(".,!?")
    for w in transcript:
        token = re.sub(r"[^a-z0-9\-]", "", w.get("w", "").lower())
        if token == target or target in token:
            return float(w.get("s", 0.0))
    return None


def smart_local_plan(
    prompt: str,
    proj: dict[str, Any],
    selected_clip_id: str | None = None,
) -> dict[str, Any]:
    """Deterministic natural-language planner that works 100% offline with zero API keys."""
    p = prompt.strip()
    pl = p.lower()
    dur = float((proj.get("video") or {}).get("duration") or 15.0)
    transcript = proj.get("transcript") or []
    existing = list(proj.get("timeline") or [])

    # 1. Check if user wants a viral Reel template
    for tpl in REEL_TEMPLATES:
        if tpl["id"] in pl or tpl["name"].lower() in pl:
            items = _sanitize_timeline(tpl["items"], dur)
            return {
                "summary": f"Applied '{tpl['name']}' Reels preset ({len(items)} effects).",
                "timeline": items,
            }

    # 2. Check if modifying the currently selected clip
    if selected_clip_id and any(k in pl for k in ("selected", "this effect", "change text", "change color", "make it say")):
        target = next((c for c in existing if c["id"] == selected_clip_id), None)
        if target:
            opts = dict(target.get("options") or {})
            q_match = re.search(r"""['"]([^'"]+)['"]""", p)
            if q_match and "text" in opts:
                opts["text"] = q_match.group(1)
            hex_match = re.search(r"#[0-9a-fA-F]{6}", p)
            if hex_match:
                opts["color"] = hex_match.group(0).upper()
            target["options"] = opts
            return {
                "summary": f"Updated selected '{target['fx']}' effect options.",
                "timeline": existing,
            }

    # 3. Clear / remove commands
    if any(w in pl for w in ("clear timeline", "remove all", "reset timeline")):
        return {"summary": "Cleared all effects from the timeline.", "timeline": []}

    # 4. Parse effect mentions, timestamps, word triggers, text, and hex colors
    found_fx: list[str] = []
    # Match longest effect IDs first so "glitter-spotlight" wins over "spotlight"
    all_keys = sorted(list(EFFECTS_BY_ID.keys()) + list(ALIASES.keys()), key=len, reverse=True)
    for k in all_keys:
        if re.search(rf"(?<![a-z0-9\-]){re.escape(k)}(?![a-z0-9\-])", pl):
            nid = _normalize_effect_id(k)
            if nid and nid not in found_fx:
                found_fx.append(nid)

    if not found_fx:
        # Keyword heuristics
        heuristics = [
            ("zoom", "lean-in"),
            ("blur", "slow-push"),
            ("dark", "spotlight"),
            ("glitter", "glitter-spotlight"),
            ("sparkle", "glitter-spotlight"),
            ("magazine", "cover-star-editorial"),
            ("graph", "liquid-glass-graph"),
            ("bento", "liquid-glass-bento"),
            ("toggle", "apple-toggles"),
            ("imessage", "messages"),
            ("notification", "messages"),
            ("comment", "comment-box"),
            ("receipt", "the-bill"),
            ("stamp", "reject-stamp"),
            ("grid", "place-in-grid"),
        ]
        for kw, fx_id in heuristics:
            if kw in pl and fx_id not in found_fx:
                found_fx.append(fx_id)

    if not found_fx:
        return {
            "summary": "Could not match an effect name offline. Try naming an effect like 'orbit', 'spotlight', 'liquid-glass-graph', or connect an AI model (Claude / Gemini / OpenAI / Ollama) in Model Connector for full natural-language directing.",
            "timeline": existing,
        }

    # Parse explicit time window e.g. "from 3 to 6" or "3.5-6.5s"
    t_match = re.search(r"(?:from\s+)?(\d+(?:\.\d+)?)\s*(?:s|sec|seconds)?\s*(?:to|-|–)\s*(\d+(?:\.\d+)?)", pl)
    word_t = _find_word_time(pl, transcript)
    quoted = re.findall(r"""['"]([^'"]+)['"]""", p)
    # Remove the trigger word if it was quoted in "when I say 'watch'"
    say_match = re.search(r"""(?:when i say|on the word|on word)\s+['"]([^'"]+)['"]""", pl)
    trigger_phrase = say_match.group(1) if say_match else None
    text_candidates = [q for q in quoted if q != trigger_phrase]
    saying_match = re.search(r"""(?:saying|with text|text|word)\s+([A-Za-z0-9|·\-\s]{2,40})$""", p, re.IGNORECASE)
    custom_text = text_candidates[0] if text_candidates else (saying_match.group(1).strip() if saying_match else None)
    hex_match = re.search(r"#[0-9a-fA-F]{6}", p)

    replace_mode = any(w in pl for w in ("replace", "start over", "only use"))
    new_items = [] if replace_mode else list(existing)

    cursor_t = 0.0
    if new_items and t_match is None and word_t is None:
        cursor_t = min(dur - 1.5, max(float(c["end"]) for c in new_items))

    added_names = []
    for idx, fx_id in enumerate(found_fx):
        meta = EFFECTS_BY_ID[fx_id]
        def_dur = float(meta["defaultDuration"])
        if t_match and idx == 0:
            s_t, e_t = float(t_match.group(1)), float(t_match.group(2))
        elif word_t is not None and idx == 0:
            s_t = max(0.0, word_t - 0.15)
            e_t = min(dur, s_t + def_dur)
        else:
            s_t = cursor_t
            e_t = min(dur, s_t + def_dur)
            cursor_t = e_t

        opts = {o["key"]: o["default"] for o in meta.get("options", [])}
        if custom_text and "text" in opts:
            opts["text"] = custom_text
        if hex_match and "color" in opts:
            opts["color"] = hex_match.group(0).upper()
        new_items.append({"fx": fx_id, "start": s_t, "end": e_t, "options": opts})
        added_names.append(fx_id)

    sanitized = _sanitize_timeline(new_items, dur)
    return {
        "summary": f"Added {', '.join(added_names)} to the timeline" + (f" synced at {word_t:.2f}s" if word_t is not None else "."),
        "timeline": sanitized,
    }


def _build_llm_messages(prompt: str, proj: dict[str, Any], selected_clip_id: str | None) -> tuple[str, str]:
    video = proj.get("video") or {}
    dur = float(video.get("duration") or 15.0)
    transcript = proj.get("transcript") or []
    transcript_str = (
        " ".join(f"[{w['s']:.2f}s]{w['w']}" for w in transcript[:250])
        if transcript
        else "(No voice transcript yet)"
    )

    system_prompt = f"""You are the AI Director inside a video effects studio for Instagram Reels, YouTube Shorts, and TikTok.
You edit the project's timeline JSON using the 54 available effects below.

EFFECTS CATALOG:
{_compact_catalog_text()}

RULES:
1. Return ONLY strict RFC 8259 JSON (ALWAYS double quotes `"`, NEVER single quotes `'`, no trailing commas) matching this schema:
{{
  "summary": "Brief 1-sentence explanation of changes made",
  "timeline": [
    {{
      "id": "optional existing id or omit for new",
      "fx": "exact-effect-id",
      "start": 0.0,
      "end": 3.0,
      "lane": 0,
      "options": {{"key": "value"}}
    }}
  ]
}}
2. "timeline" in your response must be the COMPLETE updated timeline (keep existing clips unless the user asks to replace or remove them).
3. Clamp all start/end times within [0, {dur:.2f}]. For longer videos, pick 6–14 well-spaced key moments (2.5s–6.0s each) rather than crowding 25+ clips so the JSON stays concise and balanced.
4. If the user says "when I say <word>" or "on the word <word>", match the timestamp from the transcript below.
5. For multi-line options (type=pipe_list), join lines with `|`. For colors, use `#RRGGBB` hex.
6. Put camera effects on lane 0, color/lighting on lane 1, overlays/behind-head on lane 2."""

    user_msg = f"""VIDEO METADATA:
- Duration: {dur:.2f}s
- Orientation: {video.get('orientation', 'vertical')} ({video.get('width', 1080)}x{video.get('height', 1920)})
- Selected Clip ID: {selected_clip_id or 'None'}

CURRENT TIMELINE:
{json.dumps(proj.get('timeline', []), indent=2)}

WORD TRANSCRIPT:
{transcript_str}

USER PROMPT:
{prompt}"""
    return system_prompt, user_msg


async def run_ai_prompt(
    prompt: str,
    proj: dict[str, Any],
    provider: str | None = None,
    model: str | None = None,
    selected_clip_id: str | None = None,
) -> dict[str, Any]:
    connectors = load_connectors()
    pid = provider or connectors.get("activeProvider", "local")
    pconf = connectors["providers"].get(pid, {})
    api_type = pconf.get("apiType") or (pid if pid in ("anthropic", "gemini", "ollama", "local") else "openai")
    chosen_model = model or pconf.get("model") or connectors.get("activeModel", "smart-local-planner")
    api_key = (pconf.get("apiKey") or "").strip()
    dur = float((proj.get("video") or {}).get("duration") or 15.0)

    if api_type == "local" or (api_type in ("anthropic", "gemini", "openai") and not api_key):
        res = smart_local_plan(prompt, proj, selected_clip_id)
        if api_type != "local" and not api_key:
            res["summary"] = f"[No {pconf.get('label', pid)} API key configured — used Smart Local Planner] " + res["summary"]
        res["providerUsed"] = "local"
        res["modelUsed"] = "smart-local-planner"
        return res

    sys_prompt, user_msg = _build_llm_messages(prompt, proj, selected_clip_id)
    raw_text = ""

    async with httpx.AsyncClient(timeout=65.0) as client:
        if api_type == "anthropic":
            base = (pconf.get("baseUrl") or "https://api.anthropic.com").rstrip("/")
            r = await client.post(
                f"{base}/v1/messages",
                headers={
                    "x-api-key": api_key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
                json={
                    "model": chosen_model,
                    "max_tokens": 4096,
                    "system": sys_prompt,
                    "messages": [{"role": "user", "content": user_msg}],
                },
            )
            if r.status_code >= 400:
                raise RuntimeError(f"Anthropic API error ({r.status_code}): {r.text[:300]}")
            data = r.json()
            raw_text = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")

        elif api_type == "gemini":
            base = (pconf.get("baseUrl") or "https://generativelanguage.googleapis.com").rstrip("/")
            r = await client.post(
                f"{base}/v1beta/models/{chosen_model}:generateContent",
                params={"key": api_key},
                json={
                    "systemInstruction": {"parts": [{"text": sys_prompt}]},
                    "contents": [{"role": "user", "parts": [{"text": user_msg}]}],
                    "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2},
                },
            )
            if r.status_code >= 400:
                raise RuntimeError(f"Gemini API error ({r.status_code}): {r.text[:300]}")
            data = r.json()
            cands = data.get("candidates", [])
            raw_text = cands[0]["content"]["parts"][0]["text"] if cands else "{}"

        elif api_type == "openai":
            base = (pconf.get("baseUrl") or "https://api.openai.com/v1").rstrip("/")
            headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
            if "openrouter" in base:
                headers["HTTP-Referer"] = "http://localhost:8765"
                headers["X-Title"] = "ReelForge Studio"
            body: dict[str, Any] = {
                "model": chosen_model,
                "temperature": 0.2,
                "max_tokens": 8192,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": user_msg},
                ],
            }
            r = await client.post(f"{base}/chat/completions", headers=headers, json=body)
            if r.status_code == 400 and ("response_format" in r.text.lower() or "max_tokens" in r.text.lower()):
                body.pop("response_format", None)
                if "max_tokens" in r.text.lower():
                    body["max_tokens"] = 4096
                r = await client.post(f"{base}/chat/completions", headers=headers, json=body)
            if r.status_code >= 400:
                raise RuntimeError(f"{pconf.get('label', pid)} API error ({r.status_code}): {r.text[:300]}")
            data = r.json()
            raw_text = data["choices"][0]["message"]["content"]

        elif api_type == "ollama":
            base = (pconf.get("baseUrl") or "http://localhost:11434").rstrip("/")
            r = await client.post(
                f"{base}/api/chat",
                json={
                    "model": chosen_model,
                    "stream": False,
                    "format": "json",
                    "messages": [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": user_msg},
                    ],
                },
            )
            if r.status_code >= 400:
                raise RuntimeError(f"Ollama error ({r.status_code}): {r.text[:300]}")
            data = r.json()
            raw_text = data.get("message", {}).get("content", "{}")
        else:
            raise ValueError(f"Unsupported provider: {pid}")

    parsed = _extract_json_block(raw_text)
    raw_items = parsed.get("timeline")
    if not isinstance(raw_items, list):
        raise RuntimeError("AI response did not include a valid timeline list. Try again or use a faster non-reasoning model.")
    sanitized = _sanitize_timeline(raw_items, dur)
    if raw_items and not sanitized:
        raise RuntimeError("AI returned unrecognized effect IDs. Please try again.")
    return {
        "summary": parsed.get("summary") or f"Updated timeline ({len(sanitized)} effects).",
        "timeline": sanitized,
        "providerUsed": pid,
        "modelUsed": chosen_model,
    }


async def test_connector(provider: str, api_key: str = "", base_url: str = "", model: str = "") -> dict[str, Any]:
    connectors = load_connectors()
    saved = connectors["providers"].get(provider, {})
    api_type = saved.get("apiType") or (provider if provider in ("anthropic", "gemini", "ollama", "local") else "openai")
    key = api_key if (api_key and not api_key.startswith("••••")) else saved.get("apiKey", "")
    url = (base_url or saved.get("baseUrl") or "").rstrip("/")

    if api_type == "local":
        return {"ok": True, "message": "Smart Local Planner is ready offline.", "models": ["smart-local-planner"]}

    async with httpx.AsyncClient(timeout=15.0) as client:
        if api_type == "ollama":
            r = await client.get(f"{url or 'http://localhost:11434'}/api/tags")
            if r.status_code >= 400:
                return {"ok": False, "message": f"Ollama returned {r.status_code}"}
            models = [m["name"] for m in r.json().get("models", [])]
            return {"ok": True, "message": f"Connected to Ollama ({len(models)} local models found).", "models": models}

        if not key and "localhost" not in url and "127.0.0.1" not in url:
            return {"ok": False, "message": "Enter an API key first."}

        if api_type == "anthropic":
            r = await client.get(
                f"{url or 'https://api.anthropic.com'}/v1/models",
                headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
            )
            if r.status_code >= 400:
                return {"ok": False, "message": f"Auth failed ({r.status_code}): {r.text[:160]}"}
            models = [m["id"] for m in r.json().get("data", []) if m.get("id")]
            return {"ok": True, "message": "Anthropic connected.", "models": models[:15]}

        if api_type == "gemini":
            r = await client.get(f"{url or 'https://generativelanguage.googleapis.com'}/v1beta/models", params={"key": key})
            if r.status_code >= 400:
                return {"ok": False, "message": f"Auth failed ({r.status_code}): {r.text[:160]}"}
            models = [
                m["name"].replace("models/", "")
                for m in r.json().get("models", [])
                if "generateContent" in m.get("supportedGenerationMethods", [])
            ]
            return {"ok": True, "message": "Google Gemini connected.", "models": models[:15]}

        if api_type == "openai":
            target_base = url or "https://api.openai.com/v1"
            headers = {"Authorization": f"Bearer {key}"} if key else {}
            r = await client.get(f"{target_base}/models", headers=headers)
            if r.status_code >= 400:
                return {"ok": False, "message": f"Connection failed ({r.status_code}): {r.text[:160]}"}
            models = [m["id"] for m in r.json().get("data", []) if m.get("id")]
            if provider == "openai":
                models = [m for m in models if "gpt" in m or m.startswith("o")]
            return {
                "ok": True,
                "message": f"Connected ({len(models)} models discovered).",
                "models": sorted(models)[:30],
            }

    return {"ok": False, "message": f"Unknown provider '{provider}'"}


async def run_ai_color_grade(
    prompt: str,
    proj: dict[str, Any],
    provider: str | None = None,
    model: str | None = None,
) -> dict[str, Any]:
    """Analyze video frames + scopes and produce a non-destructive 32-bit float color grade."""
    video = proj.get("video")
    if not video or not video.get("path"):
        raise FileNotFoundError("Upload or link a raw video first.")

    scopes, sheet_b64 = analyze_video_scopes(video["path"])
    base_grade, base_summary = auto_balance_grade_from_scopes(scopes)

    connectors = load_connectors()
    pid = provider or connectors.get("activeProvider", "local")
    pconf = connectors["providers"].get(pid, {})
    api_type = pconf.get("apiType") or (pid if pid in ("anthropic", "gemini", "ollama", "local") else "openai")
    chosen_model = model or pconf.get("model") or connectors.get("activeModel", "smart-local-planner")
    api_key = (pconf.get("apiKey") or "").strip()

    existing_grade = sanitize_color_grade(proj.get("colorGrade"))
    keep_lut_path = existing_grade.get("lutPath", "")
    keep_lut_name = existing_grade.get("lutName", "")
    keep_lut_mix = existing_grade.get("lutMix", 80.0)

    def finalize_grade(raw_g: dict[str, Any], preset_name: str = "ai-graded") -> dict[str, Any]:
        merged = {
            **base_grade,
            **(raw_g or {}),
            "enabled": True,
            "preset": preset_name,
            "logToRec709": bool(scopes.get("isLogProfile")) or bool(existing_grade.get("logToRec709")),
            "logBlackPoint": float(scopes.get("logBlackPoint", existing_grade.get("logBlackPoint", 0.16))),
            "logWhitePoint": float(scopes.get("logWhitePoint", existing_grade.get("logWhitePoint", 0.84))),
            "logChromaBoost": float(existing_grade.get("logChromaBoost", 1.68)),
            "lutPath": keep_lut_path,
            "lutName": keep_lut_name,
            "lutMix": keep_lut_mix,
        }
        return sanitize_color_grade(merged)

    clean_prompt = prompt.strip()
    pl = clean_prompt.lower()

    # Deterministic offline look matching + measured technical scope correction
    if api_type == "local" or (api_type in ("anthropic", "gemini", "openai") and not api_key):
        look_key = None
        if any(k in pl for k in ("teal", "moody", "cinematic", "a24", "film", "dark")):
            look_key = "moody-teal"
        elif any(k in pl for k in ("warm", "kodak", "golden", "sunset", "amber")):
            look_key = "kodak-warm"
        elif any(k in pl for k in ("clean", "apple", "studio", "bright", "crisp")):
            look_key = "clean-studio"
        elif any(k in pl for k in ("matte", "pastel", "soft", "fade")):
            look_key = "matte-film"
        elif any(k in pl for k in ("b&w", "bw", "black and white", "mono", "noir")):
            look_key = "bw-cinema"
        elif any(k in pl for k in ("punch", "pop", "vibrant", "rec709")):
            look_key = "rec709-punch"

        out_grade = dict(base_grade)
        if look_key and look_key in COLOR_LOOK_PRESETS:
            lk = COLOR_LOOK_PRESETS[look_key]
            # Blend creative look on top of measured exposure/WB correction
            for k in ("contrast", "whites", "blacks", "vibrance", "saturation", "halation", "vignette",
                      "shadowsTint", "shadowsMix", "midtonesTint", "midtonesMix", "highlightsTint", "highlightsMix"):
                out_grade[k] = lk[k]
            out_grade["temperature"] = round(base_grade["temperature"] + lk["temperature"] * 0.6, 1)
            out_grade["skinProtect"] = lk["skinProtect"]
            summary = f"{base_summary} Applied '{look_key}' style on top of measured technical balance."
        else:
            summary = base_summary

        return {
            "grade": finalize_grade(out_grade, look_key or "auto-balance"),
            "scopes": scopes,
            "diagnosis": f"{scopes['whiteBalanceAssessment']} · Median Luma {scopes['lumaMedian']} · Clip {scopes['highlightClipPct']}%",
            "summary": summary,
            "usedVision": False,
            "providerUsed": "local",
            "modelUsed": "scope-telemetry",
        }

    goal = clean_prompt or "Fix exposure, white balance, and contrast naturally, and give the footage a polished, high-retention Reels color grade while keeping skin tones natural."
    sys_prompt = """You are a senior finishing colorist (DaVinci Resolve style) grading short-form video footage.
You are given a 6-frame contact sheet from the video AND exact measured pixel scopes.
Return ONLY valid JSON matching this schema:
{
  "diagnosis": "1-sentence diagnosis of raw footage lighting, cast, contrast, and skin tones",
  "summary": "1-sentence explanation of the grading adjustments applied",
  "grade": {
    "exposure": 0.0,         // -1.5 to +1.5 EV stops
    "temperature": 0.0,      // -60 to +60 (negative cooler, positive warmer)
    "tint": 0.0,             // -40 to +40 (negative greener, positive magenta)
    "contrast": 14.0,        // -40 to +55
    "highlights": -15.0,     // -75 to +40
    "shadows": 14.0,         // -50 to +65
    "whites": 4.0,           // -40 to +40
    "blacks": -4.0,          // -40 to +45 (positive lifts blacks for matte film)
    "vibrance": 14.0,        // -40 to +45
    "saturation": 0.0,       // -100 to +35 (-100 only for B&W)
    "skinProtect": 78.0,     // 0 to 100 (% skin tone preservation)
    "vignette": 14.0,        // 0 to 50
    "halation": 8.0,         // 0 to 40
    "sharpness": 16.0,       // 0 to 45
    "shadowsTint": "#0E4F63",// #RRGGBB hex wheel tint for shadows
    "shadowsMix": 0.0,       // 0 to 55
    "midtonesTint": "#000000",
    "midtonesMix": 0.0,      // 0 to 40
    "highlightsTint": "#FFD9A6",
    "highlightsMix": 0.0     // 0 to 50
  }
}
RULES:
1. Respect measured scopes: never push exposure positive if highlightClipPct > 3% unless also pulling highlights negative (-25 to -50).
2. Keep skinProtect >= 70 whenever people are visible so stylized shadows/highlights don't turn faces orange/cyan.
3. Make tasteful, natural, broadcast-quality grades—avoid garish oversaturation."""

    log_note = (
        "\nLOG PROFILE DETECTED: A Log-to-Rec.709 Color Space Transform (black/white expansion + gamut recovery) is ALREADY applied before your controls, and the contact sheet & scopes below already reflect the converted Rec.709 baseline. Focus your grade on fine white balance, contrast polish, and creative look on top of Rec.709."
        if scopes.get("isLogProfile")
        else ""
    )
    user_msg = f"""MEASURED SCOPES (6 evenly spaced frames):
{json.dumps(scopes, indent=2)}{log_note}

COLOR GRADING GOAL:
{goal}"""

    raw_text = ""
    used_vision = True

    async with httpx.AsyncClient(timeout=65.0) as client:
        if api_type == "anthropic":
            base = (pconf.get("baseUrl") or "https://api.anthropic.com").rstrip("/")
            r = await client.post(
                f"{base}/v1/messages",
                headers={
                    "x-api-key": api_key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
                json={
                    "model": chosen_model,
                    "max_tokens": 4096,
                    "system": sys_prompt,
                    "messages": [{
                        "role": "user",
                        "content": [
                            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": sheet_b64}},
                            {"type": "text", "text": user_msg},
                        ],
                    }],
                },
            )
            if r.status_code >= 400:
                raise RuntimeError(f"Anthropic API error ({r.status_code}): {r.text[:300]}")
            data = r.json()
            raw_text = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")

        elif api_type == "gemini":
            base = (pconf.get("baseUrl") or "https://generativelanguage.googleapis.com").rstrip("/")
            r = await client.post(
                f"{base}/v1beta/models/{chosen_model}:generateContent",
                params={"key": api_key},
                json={
                    "systemInstruction": {"parts": [{"text": sys_prompt}]},
                    "contents": [{
                        "role": "user",
                        "parts": [
                            {"inlineData": {"mimeType": "image/jpeg", "data": sheet_b64}},
                            {"text": user_msg},
                        ],
                    }],
                    "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2},
                },
            )
            if r.status_code >= 400:
                raise RuntimeError(f"Gemini API error ({r.status_code}): {r.text[:300]}")
            data = r.json()
            cands = data.get("candidates", [])
            raw_text = cands[0]["content"]["parts"][0]["text"] if cands else "{}"

        elif api_type == "openai":
            base = (pconf.get("baseUrl") or "https://api.openai.com/v1").rstrip("/")
            headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
            if "openrouter" in base:
                headers["HTTP-Referer"] = "http://localhost:8765"
                headers["X-Title"] = "ReelForge Studio"
            body_vis: dict[str, Any] = {
                "model": chosen_model,
                "temperature": 0.2,
                "max_tokens": 8192,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": sys_prompt},
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": user_msg},
                            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{sheet_b64}"}},
                        ],
                    },
                ],
            }
            r = await client.post(f"{base}/chat/completions", headers=headers, json=body_vis)
            if r.status_code == 400 and "response_format" in r.text.lower():
                body_vis.pop("response_format", None)
                r = await client.post(f"{base}/chat/completions", headers=headers, json=body_vis)
            # Graceful fallback for text-only OpenAI-compatible models (still uses exact pixel scopes!)
            if r.status_code >= 400 and r.status_code < 500:
                used_vision = False
                body_txt = {
                    "model": chosen_model,
                    "temperature": 0.2,
                    "messages": [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": user_msg},
                    ],
                }
                r = await client.post(f"{base}/chat/completions", headers=headers, json=body_txt)
            if r.status_code >= 400:
                raise RuntimeError(f"{pconf.get('label', pid)} API error ({r.status_code}): {r.text[:300]}")
            raw_text = r.json()["choices"][0]["message"]["content"]

        elif api_type == "ollama":
            base = (pconf.get("baseUrl") or "http://localhost:11434").rstrip("/")
            r = await client.post(
                f"{base}/api/chat",
                json={
                    "model": chosen_model,
                    "stream": False,
                    "format": "json",
                    "messages": [
                        {"role": "system", "content": sys_prompt},
                        {"role": "user", "content": user_msg, "images": [sheet_b64]},
                    ],
                },
            )
            if r.status_code >= 400:
                used_vision = False
                r = await client.post(
                    f"{base}/api/chat",
                    json={
                        "model": chosen_model,
                        "stream": False,
                        "format": "json",
                        "messages": [
                            {"role": "system", "content": sys_prompt},
                            {"role": "user", "content": user_msg},
                        ],
                    },
                )
            if r.status_code >= 400:
                raise RuntimeError(f"Ollama error ({r.status_code}): {r.text[:300]}")
            raw_text = r.json().get("message", {}).get("content", "{}")
        else:
            raise ValueError(f"Unsupported provider: {pid}")

    parsed = _extract_json_block(raw_text)
    grade = finalize_grade(parsed.get("grade") or {}, "ai-graded")
    return {
        "grade": grade,
        "scopes": scopes,
        "diagnosis": parsed.get("diagnosis") or f"{scopes['whiteBalanceAssessment']} · Median Luma {scopes['lumaMedian']}",
        "summary": parsed.get("summary") or base_summary,
        "usedVision": used_vision,
        "providerUsed": pid,
        "modelUsed": chosen_model,
    }
