"""Generate real preview thumbnails for all 54 effects using fx.py rendering functions."""
from __future__ import annotations
import sys
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from engine import fx as fx_mod
from engine.catalog import EFFECTS_CATALOG

THUMBS_DIR = Path(__file__).resolve().parent / "thumbs"


def _make_studio_backdrop(w: int = 240, h: int = 426) -> tuple[np.ndarray, np.ndarray, tuple[float, float, float], list[Image.Image]]:
    """Create a stylized talking-head portrait canvas + mask + sample reel cards for crisp effect previews."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    # Warm dark studio room gradient
    bg = np.zeros((h, w, 3), np.float32)
    bg[..., 0] = 0.14 + 0.10 * (1 - yy / h) + 0.06 * np.exp(-((xx - w * 0.5) ** 2 + (yy - h * 0.35) ** 2) / (w * w * 0.4))
    bg[..., 1] = 0.13 + 0.08 * (1 - yy / h) + 0.04 * np.exp(-((xx - w * 0.5) ** 2 + (yy - h * 0.35) ** 2) / (w * w * 0.4))
    bg[..., 2] = 0.19 + 0.09 * (1 - yy / h)

    # Person silhouette mask (head + shoulders)
    fx_c, fy_c, fw_c = w * 0.5, h * 0.36, w * 0.22
    head = ((xx - fx_c) / (fw_c * 0.85)) ** 2 + ((yy - fy_c) / (fw_c * 1.12)) ** 2 <= 1.0
    torso = ((xx - fx_c) / (w * 0.38)) ** 2 + ((yy - h * 0.88) / (h * 0.44)) ** 2 <= 1.0
    neck = (np.abs(xx - fx_c) < fw_c * 0.36) & (yy >= fy_c) & (yy <= h * 0.62)
    mask = np.clip((head | torso | neck).astype(np.float32), 0.0, 1.0)
    mask = cv2.GaussianBlur(mask, (0, 0), 2.5)

    # Paint stylized warm skin + jacket inside mask so behind-head / cutout effects look authentic
    person = np.zeros_like(bg)
    person[..., 0] = 0.22 + 0.55 * head.astype(np.float32)
    person[..., 1] = 0.24 + 0.42 * head.astype(np.float32)
    person[..., 2] = 0.30 + 0.33 * head.astype(np.float32)
    img = bg * (1 - mask[..., None]) + person * mask[..., None]

    # Sample card images for CARD_FX
    cards = []
    palettes = [
        ((255, 110, 77), (35, 38, 52)),
        ((56, 189, 248), (22, 26, 40)),
        ((167, 139, 250), (30, 24, 48)),
        ((52, 211, 153), (20, 36, 32)),
        ((251, 191, 36), (40, 30, 18)),
    ]
    for idx, (c1, c2) in enumerate(palettes):
        im = Image.new("RGB", (140, 248), c2)
        d = ImageDraw.Draw(im)
        d.rounded_rectangle([14, 24, 126, 224], radius=18, fill=c1)
        d.text((70, 124), f"REEL {idx + 1}", fill=(255, 255, 255), anchor="mm")
        cards.append(im)

    return img, mask, (fx_c, fy_c, fw_c), cards


def generate_all_thumbnails(force: bool = False) -> int:
    THUMBS_DIR.mkdir(parents=True, exist_ok=True)
    base_img, base_mask, (fx_c, fy_c, fw_c), cards = _make_studio_backdrop()
    h, w = base_img.shape[:2]
    count = 0

    for item in EFFECTS_CATALOG:
        eid = item["id"]
        out_path = THUMBS_DIR / f"{eid}.png"
        if out_path.exists() and not force:
            continue

        d: dict[str, Any] = {"fx": eid, "start": 0.0, "end": float(item.get("defaultDuration", 3.0))}
        if eid == "glitter-spotlight":
            d["fx"], d["look"] = "spotlight", "sparkle"
        elif eid == "cover-star-editorial":
            d["fx"], d["look"] = "cover-star", "editorial"
        elif eid == "liquid-glass-bento":
            d["fx"], d["look"] = "liquid-glass-graph", "bento"
        for opt in item.get("options", []):
            if opt["default"] not in ("", None):
                d[opt["key"]] = opt["default"]

        fx_obj = fx_mod.Fx(d, 30.0)
        fx_obj.cards = cards

        c = fx_mod.Ctx()
        c.W, c.H, c.fps = w, h, 30.0
        c.img = base_img.copy()
        c.m = base_mask.copy()
        c.fx, c.fy, c.fw = fx_c, fy_c, fw_c
        # Sample right around peak animation (55% into effect)
        c.t = fx_obj.d * 0.55
        c.lt = fx_obj.d * 0.55

        fn = fx_mod.EFFECTS[fx_obj.name][0]
        try:
            # For pause-point or stateful effects, warm frame 0 first
            if eid == "pause-point":
                c0 = fx_mod.Ctx()
                c0.W, c0.H, c0.fps, c0.img, c0.m, c0.fx, c0.fy, c0.fw, c0.t, c0.lt = (
                    w, h, 30.0, base_img.copy(), base_mask.copy(), fx_c, fy_c, fw_c, 0.0, 0.0
                )
                fn(c0, fx_obj)
            fn(c, fx_obj)
        except Exception:
            pass

        frame = (np.clip(c.img, 0, 1) * 255 + 0.5).astype(np.uint8)
        cv2.imwrite(str(out_path), cv2.cvtColor(frame, cv2.COLOR_RGB2BGR))
        count += 1

    return count


if __name__ == "__main__":
    n = generate_all_thumbnails(force=True)
    print(f"Generated {n} effect thumbnails in {THUMBS_DIR}")
