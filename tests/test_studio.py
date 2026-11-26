"""Automated test suite for ReelForge Studio engine, color grading, AI parser, and FastAPI backend."""
from __future__ import annotations
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from engine import fx as fx_mod
from engine.catalog import EFFECTS_BY_ID, EFFECTS_CATALOG, REEL_TEMPLATES
from engine.color_grade import (
    analyze_video_scopes,
    apply_color_grade,
    auto_balance_grade_from_scopes,
    load_cube_lut,
)
from engine.sfx_captions import draw_captions_on_ctx, ensure_sfx_assets, resolve_sfx_name
from server import ai_planner, keychain, mcp_server, project_store
from server.app import app


class StudioEngineTests(unittest.TestCase):
    def test_all_54_effects_render_vertical_and_horizontal(self) -> None:
        cards = [Image.new("RGB", (140, 248), (40 + i * 30, 80, 140)) for i in range(5)]
        for W, H in ((240, 426), (426, 240)):
            base_img = np.full((H, W, 3), 0.35, dtype=np.float32)
            base_mask = np.zeros((H, W), dtype=np.float32)
            base_mask[H // 4 : 3 * H // 4, W // 4 : 3 * W // 4] = 1.0
            for item in EFFECTS_CATALOG:
                eid = item["id"]
                d = {"fx": eid, "start": 0.0, "end": float(item.get("defaultDuration", 3.0))}
                if eid in fx_mod.LOOK_NAMES:
                    d["fx"], d["look"] = fx_mod.LOOK_NAMES[eid]
                for opt in item.get("options", []):
                    if opt.get("default") not in ("", None):
                        d[opt["key"]] = opt["default"]
                fx_obj = fx_mod.Fx(d, 30.0)
                if fx_obj.name in fx_mod.CARD_FX:
                    fx_obj.cards = cards
                for t in (0.0, 0.4, max(0.1, fx_obj.d - 0.05)):
                    c = fx_mod.Ctx()
                    c.W, c.H, c.t, c.fps, c.lt = W, H, t, 30.0, t
                    c.img = base_img.copy()
                    c.m = base_mask.copy()
                    c.fx, c.fy, c.fw = W * 0.5, H * 0.36, W * 0.22
                    fx_mod.EFFECTS[fx_obj.name][0](c, fx_obj)
                    self.assertEqual(c.img.shape, (H, W, 3))
                    self.assertTrue(np.isfinite(c.img).all())

    def test_templates_captions_and_sfx(self) -> None:
        for tpl in REEL_TEMPLATES:
            for item in tpl["items"]:
                self.assertIn(item["fx"], EFFECTS_BY_ID)
        sfx_map = ensure_sfx_assets()
        self.assertTrue(sfx_map[resolve_sfx_name("lean-in", "auto")].is_file())

        words = [{"w": "HELLO", "s": 0.2, "e": 0.6}]
        for style in ("pop-word", "highlight-pill", "clean-sub"):
            c = fx_mod.Ctx()
            c.W, c.H, c.t, c.fps, c.lt = 360, 640, 0.35, 30.0, 0.35
            c.img = np.full((640, 360, 3), 0.3, dtype=np.float32)
            c.m = np.zeros((640, 360), dtype=np.float32)
            c.fx, c.fy, c.fw = 180.0, 220.0, 80.0
            draw_captions_on_ctx(c, words, style, fx_mod.font, fx_mod.text_img, fx_mod.rrect, fx_mod.place)

    def test_color_grade_log_cst_lut_and_skin_protection(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            # 17^3 warm .cube LUT
            lut_path = Path(td) / "warm.cube"
            lines = ['TITLE "Warm Test"', "LUT_3D_SIZE 17"]
            for b in range(17):
                for g in range(17):
                    for r in range(17):
                        lines.append(f"{min(1.0, (r / 16.0) * 1.06):.5f} {g / 16.0:.5f} {(b / 16.0) * 0.9:.5f}")
            lut_path.write_text("\n".join(lines), encoding="utf-8")
            self.assertIsNotNone(load_cube_lut(str(lut_path)))

            base = np.full((96, 96, 3), [0.35, 0.38, 0.42], dtype=np.float32)
            base[24:72, 24:72] = [0.76, 0.56, 0.45]
            mask = np.zeros((96, 96), dtype=np.float32)
            mask[24:72, 24:72] = 1.0

            c_prot = fx_mod.Ctx()
            c_prot.W, c_prot.H, c_prot.img, c_prot.m = 96, 96, base.copy(), mask.copy()
            c_unprot = fx_mod.Ctx()
            c_unprot.W, c_unprot.H, c_unprot.img, c_unprot.m = 96, 96, base.copy(), mask.copy()

            grade_cfg = {
                "enabled": True,
                "shadowsTint": "#004466",
                "shadowsMix": 60,
                "saturation": 35,
                "lutPath": str(lut_path),
                "lutMix": 80,
            }
            apply_color_grade(c_prot, {**grade_cfg, "skinProtect": 90})
            apply_color_grade(c_unprot, {**grade_cfg, "skinProtect": 0})
            self.assertLess(
                float(np.abs(c_prot.img[48, 48] - base[48, 48]).mean()),
                float(np.abs(c_unprot.img[48, 48] - base[48, 48]).mean()),
            )

            # Flat gray Log video detection + CST expansion
            log_mp4 = Path(td) / "flat_log.mp4"
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-y",
                    "-f", "lavfi", "-i", "color=c=0x777777:s=160x284:d=0.6:r=15",
                    "-vf", "drawbox=x=10:y=10:w=40:h=40:color=0x3a3a3a:t=fill,drawbox=x=90:y=90:w=40:h=40:color=0xb8b8b8:t=fill",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(log_mp4),
                ],
                check=True,
            )
            scopes, sheet = analyze_video_scopes(str(log_mp4))
            self.assertTrue(scopes["isLogProfile"])
            self.assertGreater(len(sheet), 200)
            g_auto, _ = auto_balance_grade_from_scopes(scopes)
            self.assertTrue(g_auto["logToRec709"])

    def test_ai_json_salvage_handles_truncated_and_single_quotes(self) -> None:
        mixed = (
            '{"summary": "Plan\\n\\n{",\'timeline\':[{\'fx\':\'spotlight\',\'start\':0.0,'
            '\'end\':3.0},{\'fx\':\'slow-push\',\'start\':3.0,\'end\':6.0},{\'fx\':\'orbit\''
        )
        parsed = ai_planner._extract_json_block(mixed)
        san = ai_planner._sanitize_timeline(parsed["timeline"], 30.0)
        self.assertEqual([c["fx"] for c in san], ["spotlight", "slow-push"])


class StudioApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._orig_dirs = (
            project_store.DATA_DIR,
            project_store.PROJECTS_DIR,
            project_store.CONNECTORS_FILE,
            project_store.ACTIVE_PROJECT_FILE,
            keychain.is_supported,
        )
        project_store.DATA_DIR = root
        project_store.PROJECTS_DIR = root / "projects"
        project_store.CONNECTORS_FILE = root / "connectors.json"
        project_store.ACTIVE_PROJECT_FILE = root / "active_project.txt"
        project_store.PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
        # Keep connector persistence completely isolated from host Keychain during tests
        keychain.is_supported = lambda: False
        self.client = TestClient(app)

    def tearDown(self) -> None:
        (
            project_store.DATA_DIR,
            project_store.PROJECTS_DIR,
            project_store.CONNECTORS_FILE,
            project_store.ACTIVE_PROJECT_FILE,
            keychain.is_supported,
        ) = self._orig_dirs
        self._tmp.cleanup()

    def test_api_lifecycle_export_and_cancel(self) -> None:
        h = self.client.get("/api/health")
        self.assertEqual(h.status_code, 200)
        self.assertEqual(h.json()["effectsCount"], 54)

        self.assertEqual(self.client.get("/api/projects/missing_id").status_code, 404)
        self.assertEqual(self.client.post("/api/jobs/missing_job/cancel").status_code, 404)

        proj = self.client.post("/api/projects", json={"name": "CI Test Reel"}).json()
        pid = proj["id"]

        clip_path = Path(self._tmp.name) / "sample.mp4"
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y",
                "-f", "lavfi", "-i", "color=c=0x223344:s=360x640:d=1.0:r=24",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=1.0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(clip_path),
            ],
            check=True,
        )
        with open(clip_path, "rb") as fh:
            up = self.client.post(f"/api/projects/{pid}/video", files={"file": ("sample.mp4", fh, "video/mp4")})
        self.assertEqual(up.status_code, 200)
        self.assertEqual(up.json()["video"]["orientation"], "vertical")

        ai = self.client.post(
            f"/api/projects/{pid}/ai-prompt",
            json={"prompt": "Add spotlight from 0.1 to 0.8", "provider": "local"},
        )
        self.assertEqual(ai.status_code, 200)
        self.assertGreaterEqual(len(ai.json()["timeline"]), 1)

        prev = self.client.post(f"/api/projects/{pid}/preview", json={"timestamp": 0.4})
        self.assertEqual(prev.status_code, 200)
        self.assertEqual(self.client.get(prev.json()["url"]).status_code, 200)

        col = self.client.post(f"/api/projects/{pid}/color/analyze", json={"apply": True})
        self.assertEqual(col.status_code, 200)
        self.assertTrue(col.json()["grade"]["enabled"])

        exp = self.client.post(f"/api/projects/{pid}/export", json={"resolution": "1080p"})
        self.assertEqual(exp.status_code, 200)
        jid = exp.json()["id"]
        with self.client.stream("GET", f"/api/jobs/{jid}/events") as ev:
            final = next(
                json.loads(line[6:])
                for line in ev.iter_lines()
                if line.startswith("data: ") and json.loads(line[6:]).get("status") in ("done", "error", "cancelled")
            )
        self.assertEqual(final["status"], "done")
        self.assertEqual(self.client.get(final["outputUrl"]).status_code, 200)
        self.assertEqual(self.client.delete(f"/api/projects/{pid}").status_code, 200)
        self.assertEqual(len(json.loads(mcp_server.list_effects())), 54)


if __name__ == "__main__":
    unittest.main()
