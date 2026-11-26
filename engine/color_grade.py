"""Professional 32-bit float color grading, .cube 3D LUT interpolation, skin-tone protection, and scope telemetry."""
from __future__ import annotations
import base64
import hashlib
import io
import json
import os
import subprocess
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image

LUT_CACHE: dict[str, tuple[int, np.ndarray, np.ndarray, np.ndarray]] = {}

DEFAULT_COLOR_GRADE: dict[str, Any] = {
    "enabled": False,
    "preset": "none",
    "temperature": 0.0,   # -100 (cool) .. +100 (warm)
    "tint": 0.0,          # -100 (green) .. +100 (magenta)
    "exposure": 0.0,      # -2.0 .. +2.0 EV stops
    "contrast": 0.0,      # -100 .. +100
    "highlights": 0.0,    # -100 .. +100
    "shadows": 0.0,       # -100 .. +100
    "whites": 0.0,        # -100 .. +100
    "blacks": 0.0,        # -100 .. +100
    "vibrance": 0.0,      # -100 .. +100
    "saturation": 0.0,    # -100 .. +100
    "skinProtect": 65.0,  # 0 .. 100 (% preservation of skin tones against stylized shifts)
    "vignette": 0.0,      # 0 .. 100
    "halation": 0.0,      # 0 .. 100
    "sharpness": 0.0,     # 0 .. 100
    "shadowsTint": "#000000",
    "shadowsMix": 0.0,    # 0 .. 100
    "midtonesTint": "#000000",
    "midtonesMix": 0.0,   # 0 .. 100
    "highlightsTint": "#000000",
    "highlightsMix": 0.0, # 0 .. 100
    "lutPath": "",
    "lutName": "",
    "lutMix": 80.0,       # 0 .. 100
    "logToRec709": False, # Enable Node 1 Log -> Rec.709 tone & gamut decompression
    "logBlackPoint": 0.16,# Measured/manual black pedestal in raw Log [0..0.38]
    "logWhitePoint": 0.84,# Measured/manual white shoulder in raw Log [0.55..1.0]
    "logChromaBoost": 1.68,# Perceptual Log -> Rec.709 chroma expansion [1.0..2.2]
}

COLOR_LOOK_PRESETS: dict[str, dict[str, Any]] = {
    "none": {**DEFAULT_COLOR_GRADE},
    "rec709-punch": {
        **DEFAULT_COLOR_GRADE,
        "enabled": True,
        "preset": "rec709-punch",
        "contrast": 18.0,
        "highlights": -14.0,
        "shadows": 12.0,
        "whites": 8.0,
        "blacks": -8.0,
        "vibrance": 16.0,
        "sharpness": 18.0,
        "skinProtect": 75.0,
    },
    "clean-studio": {
        **DEFAULT_COLOR_GRADE,
        "enabled": True,
        "preset": "clean-studio",
        "exposure": 0.15,
        "contrast": 12.0,
        "highlights": -18.0,
        "shadows": 22.0,
        "whites": 6.0,
        "vibrance": 12.0,
        "sharpness": 22.0,
        "skinProtect": 80.0,
    },
    "kodak-warm": {
        **DEFAULT_COLOR_GRADE,
        "enabled": True,
        "preset": "kodak-warm",
        "temperature": 12.0,
        "tint": 4.0,
        "contrast": 16.0,
        "highlights": -20.0,
        "shadows": 8.0,
        "blacks": 6.0,
        "vibrance": 10.0,
        "shadowsTint": "#1B3B4B",
        "shadowsMix": 22.0,
        "highlightsTint": "#FFD9A6",
        "highlightsMix": 20.0,
        "halation": 18.0,
        "vignette": 20.0,
        "skinProtect": 72.0,
    },
    "moody-teal": {
        **DEFAULT_COLOR_GRADE,
        "enabled": True,
        "preset": "moody-teal",
        "temperature": -6.0,
        "exposure": -0.1,
        "contrast": 22.0,
        "highlights": -24.0,
        "shadows": -8.0,
        "saturation": -12.0,
        "vibrance": 14.0,
        "shadowsTint": "#0E4F63",
        "shadowsMix": 35.0,
        "highlightsTint": "#F4B886",
        "highlightsMix": 22.0,
        "vignette": 32.0,
        "skinProtect": 78.0,
    },
    "matte-film": {
        **DEFAULT_COLOR_GRADE,
        "enabled": True,
        "preset": "matte-film",
        "contrast": 10.0,
        "highlights": -22.0,
        "shadows": 16.0,
        "blacks": 24.0,
        "saturation": -16.0,
        "vibrance": 12.0,
        "halation": 22.0,
        "vignette": 18.0,
        "skinProtect": 70.0,
    },
    "bw-cinema": {
        **DEFAULT_COLOR_GRADE,
        "enabled": True,
        "preset": "bw-cinema",
        "contrast": 28.0,
        "highlights": -15.0,
        "shadows": 10.0,
        "blacks": -10.0,
        "saturation": -100.0,
        "sharpness": 20.0,
        "vignette": 28.0,
        "skinProtect": 0.0,
    },
}


def sanitize_color_grade(raw: dict[str, Any] | None) -> dict[str, Any]:
    out = dict(DEFAULT_COLOR_GRADE)
    if not raw or not isinstance(raw, dict):
        return out

    def clamp_f(k: str, lo: float, hi: float) -> float:
        try:
            v = float(raw.get(k, out[k]))
        except (TypeError, ValueError):
            v = float(out[k])
        return round(max(lo, min(hi, v)), 2)

    out["enabled"] = bool(raw.get("enabled", False))
    out["preset"] = str(raw.get("preset") or "none")
    out["temperature"] = clamp_f("temperature", -100.0, 100.0)
    out["tint"] = clamp_f("tint", -100.0, 100.0)
    out["exposure"] = clamp_f("exposure", -2.0, 2.0)
    out["contrast"] = clamp_f("contrast", -100.0, 100.0)
    out["highlights"] = clamp_f("highlights", -100.0, 100.0)
    out["shadows"] = clamp_f("shadows", -100.0, 100.0)
    out["whites"] = clamp_f("whites", -100.0, 100.0)
    out["blacks"] = clamp_f("blacks", -100.0, 100.0)
    out["vibrance"] = clamp_f("vibrance", -100.0, 100.0)
    out["saturation"] = clamp_f("saturation", -100.0, 100.0)
    out["skinProtect"] = clamp_f("skinProtect", 0.0, 100.0)
    out["vignette"] = clamp_f("vignette", 0.0, 100.0)
    out["halation"] = clamp_f("halation", 0.0, 100.0)
    out["sharpness"] = clamp_f("sharpness", 0.0, 100.0)

    for ck, mk in (("shadowsTint", "shadowsMix"), ("midtonesTint", "midtonesMix"), ("highlightsTint", "highlightsMix")):
        hx = str(raw.get(ck) or "#000000").strip()
        if not hx.startswith("#") or len(hx) != 7:
            hx = "#000000"
        out[ck] = hx.upper()
        out[mk] = clamp_f(mk, 0.0, 100.0)

    out["lutPath"] = str(raw.get("lutPath") or "")
    out["lutName"] = str(raw.get("lutName") or "")
    out["lutMix"] = clamp_f("lutMix", 0.0, 100.0)
    out["logToRec709"] = bool(raw.get("logToRec709", False))
    out["logBlackPoint"] = clamp_f("logBlackPoint", 0.0, 0.38)
    out["logWhitePoint"] = clamp_f("logWhitePoint", max(out["logBlackPoint"] + 0.25, 0.55), 1.0)
    out["logChromaBoost"] = clamp_f("logChromaBoost", 1.0, 2.2)

    # Auto-detect whether any grading control is actually non-neutral
    numeric_keys = (
        "temperature", "tint", "exposure", "contrast", "highlights", "shadows",
        "whites", "blacks", "vibrance", "saturation", "vignette", "halation",
        "sharpness", "shadowsMix", "midtonesMix", "highlightsMix",
    )
    has_active = (
        out["logToRec709"]
        or any(abs(float(out[k])) > 0.01 for k in numeric_keys)
        or (bool(out["lutPath"]) and out["lutMix"] > 0.01)
    )
    if not raw.get("enabled") and has_active and raw.get("enabled") is None:
        out["enabled"] = True
    return out


def grade_signature(raw: dict[str, Any] | None) -> str:
    g = sanitize_color_grade(raw)
    if not g.get("enabled"):
        return "off"
    blob = json.dumps(g, sort_keys=True)
    return hashlib.sha1(blob.encode("utf-8")).hexdigest()[:12]


def _hex_to_float_rgb(hx: str) -> np.ndarray:
    hx = hx.lstrip("#")
    if len(hx) != 6:
        return np.zeros(3, dtype=np.float32)
    try:
        return np.float32([int(hx[0:2], 16), int(hx[2:4], 16), int(hx[4:6], 16)]) / 255.0
    except ValueError:
        return np.zeros(3, dtype=np.float32)


def load_cube_lut(path: str) -> tuple[int, np.ndarray, np.ndarray, np.ndarray] | None:
    """Parse an Adobe/DaVinci .cube 3D LUT file and cache its grid."""
    if not path or not os.path.isfile(path):
        return None
    if path in LUT_CACHE:
        return LUT_CACHE[path]

    size = 0
    domain_min = np.zeros(3, dtype=np.float32)
    domain_max = np.ones(3, dtype=np.float32)
    rows: list[list[float]] = []

    with open(path, "r", encoding="utf-8", errors="ignore") as fh:
        for line in fh:
            s = line.strip()
            if not s or s.startswith("#") or s.startswith("TITLE"):
                continue
            parts = s.split()
            head = parts[0].upper()
            if head == "LUT_3D_SIZE" and len(parts) >= 2:
                size = int(parts[1])
                continue
            if head == "DOMAIN_MIN" and len(parts) >= 4:
                domain_min = np.float32([float(parts[1]), float(parts[2]), float(parts[3])])
                continue
            if head == "DOMAIN_MAX" and len(parts) >= 4:
                domain_max = np.float32([float(parts[1]), float(parts[2]), float(parts[3])])
                continue
            if head in ("LUT_1D_SIZE", "LUT_3D_INPUT_RANGE"):
                continue
            if len(parts) >= 3:
                try:
                    rows.append([float(parts[0]), float(parts[1]), float(parts[2])])
                except ValueError:
                    continue

    if size < 2 or len(rows) != size ** 3:
        return None

    # Standard .cube order: R fastest, G middle, B slowest -> reshape (B, G, R, 3)
    table = np.asarray(rows, dtype=np.float32).reshape((size, size, size, 3))
    parsed = (size, domain_min, domain_max, table)
    LUT_CACHE[path] = parsed
    return parsed


def _apply_cube_lut(img: np.ndarray, lut: tuple[int, np.ndarray, np.ndarray, np.ndarray]) -> np.ndarray:
    """Fast vectorized trilinear 3D LUT interpolation on float32 RGB image [0..1]."""
    size, dmin, dmax, table = lut
    span = np.maximum(dmax - dmin, 1e-5)
    norm = np.clip((img - dmin) / span, 0.0, 1.0) * (size - 1)

    r = norm[..., 0]
    g = norm[..., 1]
    b = norm[..., 2]

    r0 = np.floor(r).astype(np.int32)
    g0 = np.floor(g).astype(np.int32)
    b0 = np.floor(b).astype(np.int32)
    r1 = np.minimum(r0 + 1, size - 1)
    g1 = np.minimum(g0 + 1, size - 1)
    b1 = np.minimum(b0 + 1, size - 1)

    dr = (r - r0)[..., None]
    dg = (g - g0)[..., None]
    db = (b - b0)[..., None]

    c000 = table[b0, g0, r0]
    c001 = table[b0, g0, r1]
    c010 = table[b0, g1, r0]
    c011 = table[b0, g1, r1]
    c100 = table[b1, g0, r0]
    c101 = table[b1, g0, r1]
    c110 = table[b1, g1, r0]
    c111 = table[b1, g1, r1]

    c00 = c000 * (1.0 - dr) + c001 * dr
    c01 = c010 * (1.0 - dr) + c011 * dr
    c10 = c100 * (1.0 - dr) + c101 * dr
    c11 = c110 * (1.0 - dr) + c111 * dr

    c0 = c00 * (1.0 - dg) + c01 * dg
    c1 = c10 * (1.0 - dg) + c11 * dg
    return np.clip(c0 * (1.0 - db) + c1 * db, 0.0, 1.0)


def _skin_protection_mask(img: np.ndarray, person_mask: np.ndarray | None) -> np.ndarray:
    """Detect natural skin pixels (YCrCb ellipse weighted by MediaPipe person mask when available)."""
    u8 = (np.clip(img, 0.0, 1.0) * 255.0).astype(np.uint8)
    ycrcb = cv2.cvtColor(u8, cv2.COLOR_RGB2YCrCb).astype(np.float32)
    y = ycrcb[..., 0]
    cr = ycrcb[..., 1]
    cb = ycrcb[..., 2]

    # Soft Gaussian distance around typical skin chroma center (Cr~150, Cb~105)
    cr_d = np.exp(-((cr - 150.0) / 16.0) ** 2)
    cb_d = np.exp(-((cb - 105.0) / 16.0) ** 2)
    y_ok = np.clip((y - 35.0) / 35.0, 0.0, 1.0)
    skin = cr_d * cb_d * y_ok
    if person_mask is not None and float(person_mask.max()) > 0.05:
        # Combine segmented person mask + chroma detector so clothes/walls aren't masked needlessly
        pm = np.clip(person_mask, 0.0, 1.0)
        skin = skin * (0.25 + 0.75 * pm)
    skin = cv2.GaussianBlur(skin.astype(np.float32), (0, 0), 3.0)
    return np.clip(skin, 0.0, 1.0)


def apply_log_to_rec709(
    img: np.ndarray,
    black_pt: float = 0.16,
    white_pt: float = 0.84,
    chroma_boost: float = 1.68,
    person_mask: np.ndarray | None = None,
) -> np.ndarray:
    """Node 1 CST: Convert flat Log/BT.2020 footage into crisp Rec.709 with skin-safe chroma expansion."""
    span = max(0.25, float(white_pt) - float(black_pt))
    u = np.clip((img - float(black_pt)) / span, 0.0, 1.0)
    # Filmic gamma + smooth S-curve tone mapping
    u_g = np.power(u, 0.94)
    s_curve = u_g * u_g * (3.0 - 2.0 * u_g)
    toned = np.clip(u_g * 0.62 + s_curve * 0.38, 0.0, 1.0)

    # Perceptual gamut/chroma expansion with gentle damping on detected skin so faces don't go orange
    lum_t = (toned @ np.float32([0.2126, 0.7152, 0.0722]))[..., None]
    chroma = np.max(toned, axis=2, keepdims=True) - np.min(toned, axis=2, keepdims=True)
    smask = _skin_protection_mask(toned, person_mask)[..., None]
    base_boost = float(chroma_boost) - 0.28 * np.clip(chroma * 2.0, 0.0, 1.0)
    skin_damped = min(float(chroma_boost), 1.38)
    eff_boost = base_boost * (1.0 - 0.65 * smask) + skin_damped * (0.65 * smask)
    return np.clip(lum_t + (toned - lum_t) * eff_boost, 0.0, 1.0)


def apply_color_grade(c: Any, raw_grade: dict[str, Any] | None) -> None:
    """Apply float32 color grade in-place on engine Ctx (`c.img` [H,W,3] float32, optional `c.m`)."""
    g = sanitize_color_grade(raw_grade)
    if not g.get("enabled"):
        return

    src = np.clip(c.img, 0.0, 1.0).astype(np.float32)
    out = src.copy()

    # 0. Optional Node 1 Log -> Rec.709 Input Color Space Transform
    if g.get("logToRec709"):
        out = apply_log_to_rec709(
            out,
            black_pt=float(g.get("logBlackPoint", 0.16)),
            white_pt=float(g.get("logWhitePoint", 0.84)),
            chroma_boost=float(g.get("logChromaBoost", 1.68)),
            person_mask=getattr(c, "m", None),
        )

    # 1. Exposure with smooth filmic shoulder so bright highlights roll off instead of harsh clipping
    ev = float(g["exposure"])
    if abs(ev) > 0.005:
        gain = float(2.0 ** ev)
        if gain > 1.0:
            scaled = out * gain
            # Filmic soft rolloff above 0.75
            over = np.maximum(0.0, scaled - 0.75)
            out = np.where(scaled > 0.75, 0.75 + 0.25 * np.tanh(over * 2.2), scaled)
        else:
            out = out * gain

    # 2. White balance (luminance-preserving Temperature & Tint)
    temp = float(g["temperature"]) / 100.0
    tint = float(g["tint"]) / 100.0
    if abs(temp) > 0.002 or abs(tint) > 0.002:
        wb_mult = np.float32([
            1.0 + 0.18 * temp + 0.08 * tint,
            1.0 - 0.14 * tint,
            1.0 - 0.20 * temp + 0.08 * tint,
        ])
        lum_before = (out @ np.float32([0.2126, 0.7152, 0.0722]))[..., None]
        shifted = out * wb_mult
        lum_after = np.maximum((shifted @ np.float32([0.2126, 0.7152, 0.0722]))[..., None], 1e-4)
        out = np.clip(shifted * (lum_before / lum_after), 0.0, 1.0)

    # 3. Tone regions (Blacks, Shadows, Highlights, Whites) using smooth luminance weights
    lum = (out @ np.float32([0.2126, 0.7152, 0.0722]))[..., None]

    blacks = float(g["blacks"]) / 100.0
    if abs(blacks) > 0.002:
        if blacks > 0:
            # Lift matte toe cleanly
            toe = np.clip(1.0 - lum / 0.35, 0.0, 1.0) ** 1.5
            out = out + blacks * 0.12 * toe
        else:
            toe = np.clip(1.0 - lum / 0.28, 0.0, 1.0)
            out = out + blacks * 0.14 * toe

    shadows = float(g["shadows"]) / 100.0
    if abs(shadows) > 0.002:
        sh_mask = (np.clip(1.0 - lum / 0.55, 0.0, 1.0) ** 1.6) * np.clip(lum * 8.0 + 0.15, 0.0, 1.0)
        out = out + shadows * 0.24 * sh_mask

    highlights = float(g["highlights"]) / 100.0
    if abs(highlights) > 0.002:
        hi_mask = np.clip((lum - 0.48) / 0.52, 0.0, 1.0) ** 1.4
        out = out + highlights * 0.26 * hi_mask

    whites = float(g["whites"]) / 100.0
    if abs(whites) > 0.002:
        wh_mask = np.clip((lum - 0.70) / 0.30, 0.0, 1.0) ** 1.5
        out = out + whites * 0.20 * wh_mask

    out = np.clip(out, 0.0, 1.0)

    # 4. Contrast S-curve
    contrast = float(g["contrast"]) / 100.0
    if abs(contrast) > 0.002:
        k = 1.0 + contrast * 0.85
        # Smooth midpoint S-curve around 0.45 so skin stays pleasing
        out = np.clip((out - 0.45) * k + 0.45, 0.0, 1.0)

    # 5. Technical base point saved here so skin protection can safeguard natural skin tones
    tech_base = out.copy()

    # 6. 3-Way Color Tint (Shadows / Midtones / Highlights)
    lum2 = (out @ np.float32([0.2126, 0.7152, 0.0722]))[..., None]
    w_sh = np.clip(1.0 - lum2 / 0.52, 0.0, 1.0) ** 1.5
    w_hi = np.clip((lum2 - 0.48) / 0.52, 0.0, 1.0) ** 1.5
    w_mid = np.clip(1.0 - np.abs(lum2 - 0.48) / 0.45, 0.0, 1.0)

    for ck, mk, w_zone, scale in (
        ("shadowsTint", "shadowsMix", w_sh, 0.32),
        ("midtonesTint", "midtonesMix", w_mid, 0.26),
        ("highlightsTint", "highlightsMix", w_hi, 0.30),
    ):
        mix = float(g[mk]) / 100.0
        if mix > 0.005:
            tint_rgb = _hex_to_float_rgb(g[ck])
            # Center around gray so tint adds color shift without muddy brightness swing
            delta = (tint_rgb - float(tint_rgb.mean()))
            out = np.clip(out + delta * mix * scale * w_zone, 0.0, 1.0)

    # 7. Vibrance (protects high-saturation colors & skin) + Master Saturation
    lum3 = (out @ np.float32([0.2126, 0.7152, 0.0722]))[..., None]
    chroma = np.max(out, axis=2, keepdims=True) - np.min(out, axis=2, keepdims=True)
    vib = float(g["vibrance"]) / 100.0
    if abs(vib) > 0.002:
        vib_scale = 1.0 + vib * 0.65 * (1.0 - np.clip(chroma * 1.3, 0.0, 0.85))
        out = np.clip(lum3 + (out - lum3) * vib_scale, 0.0, 1.0)

    sat = float(g["saturation"]) / 100.0
    if abs(sat) > 0.002:
        sat_mult = max(0.0, 1.0 + sat)
        lum4 = (out @ np.float32([0.2126, 0.7152, 0.0722]))[..., None]
        out = np.clip(lum4 + (out - lum4) * sat_mult, 0.0, 1.0)

    # 8. Optional .cube 3D LUT blend
    if g["lutPath"] and float(g["lutMix"]) > 0.5:
        lut = load_cube_lut(g["lutPath"])
        if lut is not None:
            lmix = float(g["lutMix"]) / 100.0
            lut_out = _apply_cube_lut(out, lut)
            out = np.clip(out * (1.0 - lmix) + lut_out * lmix, 0.0, 1.0)

    # 9. Skin-Tone Protection (keeps natural face/skin color against teal/amber or heavy LUT shifts)
    skin_prot = float(g["skinProtect"]) / 100.0
    if skin_prot > 0.01 and sat > -0.85:
        smask = _skin_protection_mask(tech_base, getattr(c, "m", None))[..., None] * skin_prot * 0.72
        out = np.clip(out * (1.0 - smask) + tech_base * smask, 0.0, 1.0)

    # 10. Subtle Film Halation / Highlight Bloom
    hal = float(g["halation"]) / 100.0
    if hal > 0.01:
        lum_h = out @ np.float32([0.299, 0.587, 0.114])
        bright = np.maximum(0.0, lum_h - 0.78) / 0.22
        glow_src = out * bright[..., None]
        rad = max(3, int(min(c.W, c.H) * 0.015))
        glow = cv2.GaussianBlur(glow_src, (0, 0), rad)
        # Warm filmic halation tint
        glow = glow * np.float32([1.25, 0.85, 0.55])
        out = np.clip(out + glow * (hal * 0.45), 0.0, 1.0)

    # 11. Subtle Sharpness (unsharp mask on luminance-like blend)
    sharp = float(g["sharpness"]) / 100.0
    if sharp > 0.01:
        blurred = cv2.GaussianBlur(out, (0, 0), 1.1)
        out = np.clip(out + (out - blurred) * (sharp * 0.65), 0.0, 1.0)

    # 12. Subtle Lens Vignette
    vig = float(g["vignette"]) / 100.0
    if vig > 0.01:
        yy, xx = np.ogrid[0:c.H, 0:c.W]
        d = ((xx - c.W / 2) / (c.W * 0.72)) ** 2 + ((yy - c.H / 2) / (c.H * 0.68)) ** 2
        v_mask = np.clip(d, 0.0, 1.0).astype(np.float32)[..., None]
        out = np.clip(out * (1.0 - vig * 0.55 * v_mask), 0.0, 1.0)

    c.img = out


def sample_video_keyframes(video_path: str, count: int = 6, max_side: int = 420) -> list[np.ndarray]:
    """Sample evenly spaced RGB uint8 keyframes from video using ffmpeg/cv2."""
    cap = cv2.VideoCapture(video_path)
    frames: list[np.ndarray] = []
    try:
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if total <= 0:
            ok, fr = cap.read()
            if ok and fr is not None:
                frames.append(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
        else:
            indices = np.linspace(0, max(0, total - 1), num=min(count, total), dtype=int)
            for idx in indices:
                cap.set(cv2.CAP_PROP_POS_FRAMES, int(idx))
                ok, fr = cap.read()
                if ok and fr is not None:
                    frames.append(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
    finally:
        cap.release()

    if not frames:
        # Fallback to single ffmpeg frame decode
        png = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", video_path, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
            capture_output=True,
            check=True,
        ).stdout
        dec = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
        if dec is not None:
            frames.append(cv2.cvtColor(dec, cv2.COLOR_BGR2RGB))

    resized: list[np.ndarray] = []
    for fr in frames:
        h, w = fr.shape[:2]
        scale = min(1.0, max_side / max(h, w))
        if scale < 1.0:
            fr = cv2.resize(fr, (max(2, int(w * scale)), max(2, int(h * scale))), interpolation=cv2.INTER_AREA)
        resized.append(fr)
    return resized


def build_contact_sheet_b64(frames: list[np.ndarray]) -> str:
    """Arrange up to 6 keyframes into a clean labeled JPEG contact sheet for Vision AI models."""
    if not frames:
        return ""
    n = len(frames)
    cols = 3 if n >= 3 else n
    rows = (n + cols - 1) // cols
    fh, fw = frames[0].shape[:2]
    # Keep contact sheet compact (~960px wide) so Vision API calls are fast & cheap
    cell_w = min(320, fw)
    cell_h = max(80, int(round(cell_w * fh / max(1, fw))))
    grid = np.zeros((rows * cell_h, cols * cell_w, 3), dtype=np.uint8)
    for idx, fr in enumerate(frames):
        r, c_idx = divmod(idx, cols)
        tile = cv2.resize(fr, (cell_w, cell_h), interpolation=cv2.INTER_AREA)
        grid[r * cell_h : (r + 1) * cell_h, c_idx * cell_w : (c_idx + 1) * cell_w] = tile

    im = Image.fromarray(grid)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _probe_color_tags(video_path: str) -> dict[str, str]:
    try:
        pr = json.loads(subprocess.check_output([
            "ffprobe", "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=pix_fmt,color_space,color_transfer,color_primaries",
            "-of", "json", video_path,
        ]))
        s = (pr.get("streams") or [{}])[0]
        return {k: str(s.get(k) or "").lower() for k in ("pix_fmt", "color_space", "color_transfer", "color_primaries")}
    except Exception:
        return {}


def analyze_video_scopes(video_path: str) -> tuple[dict[str, Any], str]:
    """Compute exposure, white-balance, dynamic range, Log profile detection, and skin scopes."""
    frames = sample_video_keyframes(video_path, count=6, max_side=400)
    if not frames:
        raise RuntimeError("Could not sample frames from video for color analysis.")

    tags = _probe_color_tags(video_path)
    raw_lumas: list[np.ndarray] = []
    raw_sats: list[float] = []
    for fr in frames:
        f32 = fr.astype(np.float32) / 255.0
        raw_lumas.append(f32 @ np.float32([0.2126, 0.7152, 0.0722]))
        hsv = cv2.cvtColor(fr, cv2.COLOR_RGB2HSV).astype(np.float32)
        raw_sats.append(float((hsv[..., 1] / 255.0).mean() * 100.0))

    all_raw_lum = np.concatenate([x.ravel() for x in raw_lumas])
    raw_p02, raw_p05, raw_p50, raw_p95, raw_p98 = [float(v) for v in np.percentile(all_raw_lum, [2, 5, 50, 95, 98])]
    raw_sat = float(np.mean(raw_sats))

    # Detect Log / flat 10-bit profile: lifted shadows + compressed highlights + muted saturation
    is_bt2020_non_hdr = "bt2020" in tags.get("color_primaries", "") and tags.get("color_transfer", "") not in ("smpte2084", "arib-std-b67")
    is_log_profile = bool(
        (raw_p05 >= 0.13 and raw_p95 <= 0.85 and raw_sat <= 24.5)
        or (is_bt2020_non_hdr and raw_p05 >= 0.10 and raw_sat <= 26.0)
    )
    log_black = round(max(0.02, min(0.32, raw_p02 * 0.88)), 3) if is_log_profile else 0.16
    log_white = round(min(0.99, max(log_black + 0.35, raw_p98 * 1.09)), 3) if is_log_profile else 0.84

    # Measure WB, saturation, exposure & skin scopes in target Rec.709 space (after CST if Log!)
    eval_frames: list[np.ndarray] = []
    lumas: list[np.ndarray] = []
    a_vals: list[float] = []
    b_vals: list[float] = []
    sat_vals: list[float] = []
    skin_lumas: list[float] = []
    clip_pcts: list[float] = []
    crush_pcts: list[float] = []

    for fr in frames:
        f32 = fr.astype(np.float32) / 255.0
        if is_log_profile:
            f32 = apply_log_to_rec709(f32, black_pt=log_black, white_pt=log_white, chroma_boost=1.68)
        u8 = (np.clip(f32, 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
        eval_frames.append(u8)

        lum = f32 @ np.float32([0.2126, 0.7152, 0.0722])
        lumas.append(lum)
        clip_pcts.append(float((lum > 0.96).mean() * 100.0))
        crush_pcts.append(float((lum < 0.04).mean() * 100.0))

        lab = cv2.cvtColor(u8, cv2.COLOR_RGB2LAB).astype(np.float32)
        a_vals.append(float((lab[..., 1] - 128.0).mean()))
        b_vals.append(float((lab[..., 2] - 128.0).mean()))

        hsv = cv2.cvtColor(u8, cv2.COLOR_RGB2HSV).astype(np.float32)
        sat_vals.append(float((hsv[..., 1] / 255.0).mean() * 100.0))

        sm = _skin_protection_mask(f32, None)
        skin_mask = sm > 0.45
        if int(skin_mask.sum()) > 120:
            skin_lumas.append(float(lum[skin_mask].mean()))

    all_lum = np.concatenate([x.ravel() for x in lumas])
    p05, p50, p95 = [float(v) for v in np.percentile(all_lum, [5, 50, 95])]
    avg_a = float(np.mean(a_vals))
    avg_b = float(np.mean(b_vals))
    avg_sat = float(np.mean(sat_vals))
    avg_clip = float(np.mean(clip_pcts))
    avg_crush = float(np.mean(crush_pcts))
    skin_lum = float(np.mean(skin_lumas)) if skin_lumas else None
    dyn_range = round(p95 - p05, 3)

    target_mid = 0.48 if skin_lum is not None else 0.44
    measured_mid = skin_lum if skin_lum is not None else p50
    ev_delta = round(float(np.log2(max(0.08, target_mid) / max(0.08, measured_mid))) * 0.65, 2)

    if avg_b > 5.5:
        cast_label = "Warm / Tungsten cast"
    elif avg_b < -5.5:
        cast_label = "Cool / Blue cast"
    elif avg_a > 5.0:
        cast_label = "Magenta cast"
    elif avg_a < -5.0:
        cast_label = "Green tint cast"
    else:
        cast_label = "Balanced white point"

    scopes = {
        "isLogProfile": is_log_profile,
        "logBlackPoint": log_black,
        "logWhitePoint": log_white,
        "rawP05": round(raw_p05, 3),
        "rawP95": round(raw_p95, 3),
        "rawSaturationPct": round(raw_sat, 1),
        "lumaMedian": round(p50, 3),
        "p05": round(p05, 3),
        "p95": round(p95, 3),
        "dynamicRange": dyn_range,
        "highlightClipPct": round(avg_clip, 2),
        "shadowCrushPct": round(avg_crush, 2),
        "avgSaturationPct": round(avg_sat, 1),
        "labA_greenMagenta": round(avg_a, 2),
        "labB_blueYellow": round(avg_b, 2),
        "skinLuma": round(skin_lum, 3) if skin_lum is not None else None,
        "recommendedEvDelta": max(-1.2, min(1.2, ev_delta)),
        "whiteBalanceAssessment": cast_label,
    }
    sheet_b64 = build_contact_sheet_b64(eval_frames)
    return scopes, sheet_b64


def auto_balance_grade_from_scopes(scopes: dict[str, Any]) -> tuple[dict[str, Any], str]:
    """Compute a mathematically grounded, skin-safe technical correction + Log CST when needed."""
    is_log = bool(scopes.get("isLogProfile"))
    ev_rec = float(scopes.get("recommendedEvDelta") or 0.0)
    clip = float(scopes.get("highlightClipPct") or 0.0)
    crush = float(scopes.get("shadowCrushPct") or 0.0)
    dyn = float(scopes.get("dynamicRange") or 0.6)
    avg_b = float(scopes.get("labB_blueYellow") or 0.0)
    avg_a = float(scopes.get("labA_greenMagenta") or 0.0)
    avg_sat = float(scopes.get("avgSaturationPct") or 35.0)

    ev = round(max(-0.85, min(0.85, ev_rec * 0.75)), 2)
    if clip > 3.5 and ev > 0:
        ev = round(min(ev, 0.15), 2)

    temp = round(max(-35.0, min(35.0, -avg_b * 1.4)), 1) if abs(avg_b) > 2.5 else 0.0
    tint = round(max(-25.0, min(25.0, -avg_a * 1.3)), 1) if abs(avg_a) > 2.2 else 0.0

    highlights = round(-min(45.0, clip * 4.5 + (14.0 if ev > 0.25 else 8.0)), 1)
    shadows = round(min(38.0, crush * 3.0 + (18.0 if ev > 0.2 else 8.0)), 1)
    contrast = round(14.0 if is_log else (20.0 if dyn < 0.48 else (12.0 if dyn < 0.68 else 6.0)), 1)
    vibrance = round(max(-8.0, min(26.0, (42.0 - avg_sat) * 0.6)), 1)

    grade = sanitize_color_grade({
        "enabled": True,
        "preset": "auto-balance",
        "logToRec709": is_log,
        "logBlackPoint": float(scopes.get("logBlackPoint", 0.16)),
        "logWhitePoint": float(scopes.get("logWhitePoint", 0.84)),
        "logChromaBoost": 1.68,
        "exposure": ev,
        "temperature": temp,
        "tint": tint,
        "contrast": contrast,
        "highlights": highlights,
        "shadows": shadows,
        "whites": 4.0 if clip < 1.0 else -6.0,
        "blacks": -4.0 if crush < 1.5 else 6.0,
        "vibrance": vibrance,
        "saturation": 0.0,
        "skinProtect": 78.0,
        "sharpness": 18.0 if is_log else 16.0,
        "vignette": 10.0,
    })

    notes: list[str] = []
    if is_log:
        notes.append(f"converted Log ({scopes.get('rawP05', 0.2):.2f}–{scopes.get('rawP95', 0.75):.2f}) to Rec.709")
    if abs(ev) >= 0.12:
        notes.append(f"{'lifted' if ev > 0 else 'pulled'} exposure by {ev:+.2f} EV")
    if abs(temp) >= 4.0 or abs(tint) >= 4.0:
        notes.append(f"corrected {scopes.get('whiteBalanceAssessment', 'color cast').lower()}")
    if clip > 2.0:
        notes.append(f"protected {clip:.1f}% clipping highlights")
    if crush > 2.5 or shadows >= 15.0:
        notes.append("opened shadows while anchoring contrast")
    summary = "Scope Auto-Balance: " + (", ".join(notes) if notes else "balanced contrast, vibrance, and skin protection") + "."
    return grade, summary
