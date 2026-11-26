"""Procedural studio SFX generator and word-synced animated Reels/Shorts captions renderer."""
from __future__ import annotations
import math
import os
import wave
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SFX_DIR = Path(__file__).resolve().parent / "sfx"
SFX_CHOICES = ["auto", "none", "pop", "whoosh", "slam", "tick", "chime"]

DEFAULT_SFX_FOR_FX = {
    "locked-on": "tick",
    "lean-in": "whoosh",
    "slow-push": "whoosh",
    "over-the-shoulder-zoom": "whoosh",
    "reel-frame": "pop",
    "broll-split": "whoosh",
    "split-headline": "whoosh",
    "place-in-grid": "pop",
    "spotlight": "chime",
    "glitter-spotlight": "chime",
    "moody": "none",
    "swipe": "whoosh",
    "timeline": "tick",
    "dot-reveal": "chime",
    "rabbit-hole": "whoosh",
    "uninstall": "slam",
    "backdrop-word": "slam",
    "headline-box": "pop",
    "red-collage": "slam",
    "pastel-word": "pop",
    "cover-star": "chime",
    "cover-star-editorial": "chime",
    "match-cut": "tick",
    "huge-strike": "slam",
    "crayon-write": "tick",
    "led-sign": "chime",
    "the-bill": "tick",
    "tape-label": "pop",
    "select-resize": "pop",
    "scribble": "tick",
    "pause-point": "pop",
    "reject-stamp": "slam",
    "orbit": "whoosh",
    "noise": "pop",
    "carousel-spin": "whoosh",
    "fan-build": "tick",
    "phone-fan": "whoosh",
    "lineup": "pop",
    "profile-wall": "pop",
    "headline-wall": "pop",
    "check-pills": "tick",
    "shortcut-rain": "tick",
    "comment-box": "pop",
    "tap": "pop",
    "messages": "chime",
    "todo": "tick",
    "checklist": "tick",
    "apple-toggles": "tick",
    "tier-list": "pop",
    "glass-widgets": "pop",
    "liquid-glass-graph": "chime",
    "liquid-glass-bento": "chime",
    "countdown-flip": "tick",
    "wave-trim": "whoosh",
}


def _write_wav(path: Path, samples: np.ndarray, sr: int = 44100) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(samples, -1.0, 1.0)
    pcm = (clipped * 32767.0).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def ensure_sfx_assets() -> dict[str, Path]:
    """Synthesize crisp, royalty-free UI/transition WAVs once and return paths."""
    SFX_DIR.mkdir(parents=True, exist_ok=True)
    sr = 44100
    out: dict[str, Path] = {}

    # 1. Pop: snappy pitch-swept sine bubble
    p_pop = SFX_DIR / "pop.wav"
    if not p_pop.exists():
        t = np.linspace(0, 0.14, int(sr * 0.14), dtype=np.float32)
        freq = 560 * np.exp(-t * 24) + 140
        phase = 2 * np.pi * np.cumsum(freq) / sr
        env = np.exp(-t * 34) * (1 - np.exp(-t * 400))
        _write_wav(p_pop, np.sin(phase) * env * 0.75, sr)
    out["pop"] = p_pop

    # 2. Whoosh: band-shaped noise sweep
    p_whoosh = SFX_DIR / "whoosh.wav"
    if not p_whoosh.exists():
        rng = np.random.default_rng(42)
        dur = 0.42
        n = int(sr * dur)
        t = np.linspace(0, dur, n, dtype=np.float32)
        noise = rng.normal(0, 1, n).astype(np.float32)
        # Simple smooth moving-average low-pass + amplitude swell
        win = np.hanning(35)
        win /= win.sum()
        lp = np.convolve(noise, win, mode="same")
        env = np.maximum(0.0, np.sin(np.pi * (t / dur))) ** 1.4
        sub = np.sin(2 * np.pi * (90 + 110 * (t / dur)) * t) * 0.18
        _write_wav(p_whoosh, (lp * 1.9 + sub) * env * 0.65, sr)
    out["whoosh"] = p_whoosh

    # 3. Slam: punchy low sub drop + crisp transient
    p_slam = SFX_DIR / "slam.wav"
    if not p_slam.exists():
        dur = 0.34
        t = np.linspace(0, dur, int(sr * dur), dtype=np.float32)
        freq = 180 * np.exp(-t * 18) + 46
        phase = 2 * np.pi * np.cumsum(freq) / sr
        sub = np.sin(phase) * np.exp(-t * 11)
        rng = np.random.default_rng(7)
        snap = rng.normal(0, 1, len(t)).astype(np.float32) * np.exp(-t * 85) * 0.5
        _write_wav(p_slam, np.tanh((sub * 0.9 + snap) * 1.4) * 0.8, sr)
    out["slam"] = p_slam

    # 4. Tick: clean tactile mechanical click
    p_tick = SFX_DIR / "tick.wav"
    if not p_tick.exists():
        dur = 0.06
        t = np.linspace(0, dur, int(sr * dur), dtype=np.float32)
        sig = (np.sin(2 * np.pi * 1450 * t) * 0.5 + np.sin(2 * np.pi * 2900 * t) * 0.35) * np.exp(-t * 120)
        _write_wav(p_tick, sig * 0.75, sr)
    out["tick"] = p_tick

    # 5. Chime: warm glassy harmonic ping
    p_chime = SFX_DIR / "chime.wav"
    if not p_chime.exists():
        dur = 0.55
        t = np.linspace(0, dur, int(sr * dur), dtype=np.float32)
        sig = (
            np.sin(2 * np.pi * 880 * t) * 0.5
            + np.sin(2 * np.pi * 1318.5 * t) * 0.35
            + np.sin(2 * np.pi * 1760 * t) * 0.2
        ) * np.exp(-t * 7.5) * (1 - np.exp(-t * 250))
        _write_wav(p_chime, sig * 0.7, sr)
    out["chime"] = p_chime

    return out


def resolve_sfx_name(fx_id: str, sfx_opt: str | None) -> str | None:
    choice = (sfx_opt or "auto").strip().lower()
    if choice == "none":
        return None
    if choice == "auto":
        resolved = DEFAULT_SFX_FOR_FX.get(fx_id, "pop")
        return None if resolved == "none" else resolved
    return choice if choice in ("pop", "whoosh", "slam", "tick", "chime") else None


def draw_captions_on_ctx(c: Any, words: list[dict[str, Any]], style: str, font_fn: Any, text_img_fn: Any, rrect_fn: Any, place_fn: Any) -> None:
    """Render synced viral Reels/Shorts captions in safe bottom-center zone."""
    if not words or not style or style == "none":
        return
    t = c.t
    # Group words into chunks of 3-4 words
    chunks: list[list[dict[str, Any]]] = []
    cur: list[dict[str, Any]] = []
    for w in words:
        if not cur:
            cur.append(w)
            continue
        gap = float(w["s"]) - float(cur[-1]["e"])
        if len(cur) >= 3 or gap > 0.55:
            chunks.append(cur)
            cur = [w]
        else:
            cur.append(w)
    if cur:
        chunks.append(cur)

    active_chunk = None
    for ch in chunks:
        if float(ch[0]["s"]) - 0.08 <= t <= float(ch[-1]["e"]) + 0.18:
            active_chunk = ch
            break
    if not active_chunk:
        return

    W, H = c.W, c.H
    cy = H * 0.76  # Above IG Reels / YT Shorts bottom caption UI deadzone

    if style == "pop-word":
        # Single active word popping with punchy scale & yellow/white contrast
        cur_w = next((w for w in active_chunk if float(w["s"]) <= t <= float(w["e"]) + 0.12), active_chunk[0])
        word_txt = str(cur_w["w"]).upper()
        age = max(0.0, t - float(cur_w["s"]))
        sc = 0.85 + 0.25 * min(1.0, age / 0.12)
        im = text_img_fn(word_txt, int(W * 0.078), "bold", (255, 214, 10), stroke=max(3, W // 180), shadow=8)
        place_fn(c, im, W / 2, cy, sc, 0, 1.0)
        return

    if style == "highlight-pill":
        f = font_fn("uib", int(W * 0.048))
        space = f.getlength(" ")
        widths = [f.getlength(str(w["w"])) for w in active_chunk]
        total_w = sum(widths) + space * max(0, len(active_chunk) - 1)
        pad_x, pad_y = int(W * 0.03), int(W * 0.018)
        bh = int(W * 0.068 + pad_y * 2)
        bw = int(total_w + pad_x * 2)
        bg = rrect_fn(bw, bh, bh * 0.35, (14, 15, 20, 215), (255, 255, 255, 55), 2)
        d = ImageDraw.Draw(bg)
        x = pad_x
        for i, w in enumerate(active_chunk):
            tok = str(w["w"])
            is_now = float(w["s"]) - 0.04 <= t <= float(w["e"]) + 0.06
            col = (255, 110, 77, 255) if is_now else (246, 247, 250, 235)
            d.text((x, bh / 2), tok, font=f, fill=col, anchor="lm")
            x += widths[i] + space
        place_fn(c, bg, W / 2, cy, 1.0, 0, 1.0)
        return

    # clean-sub
    phrase = " ".join(str(w["w"]) for w in active_chunk)
    im = text_img_fn(phrase, int(W * 0.046), "uib", (255, 255, 255), stroke=max(2, W // 280), shadow=6)
    place_fn(c, im, W / 2, cy, 1.0, 0, 1.0)
