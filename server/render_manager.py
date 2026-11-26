"""Video probing, waveform extraction, fast still-frame preview, transcription, and 1080p/4K export."""
from __future__ import annotations
import json
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from engine.catalog import EFFECTS_BY_ID
from engine.color_grade import grade_signature, sanitize_color_grade
from engine.sfx_captions import ensure_sfx_assets, resolve_sfx_name
from server.project_store import ROOT_DIR, load_project, project_dir, save_project

PYTHON_BIN = sys.executable
FX_SCRIPT = str(ROOT_DIR / "engine" / "fx.py")
WORDS_SCRIPT = str(ROOT_DIR / "engine" / "words.py")

# In-memory job registry for active & recent export / transcription / live-preview jobs
JOBS: dict[str, dict[str, Any]] = {}
JOBS_LOCK = threading.Lock()
LIVE_PREVIEW_PROCS: dict[str, tuple[str, subprocess.Popen[str]]] = {}
EXPORT_PROCS: dict[str, subprocess.Popen[str]] = {}
MAX_JOBS_HISTORY = 100


def _prune_old_jobs() -> None:
    """Keep completed job history bounded so long sessions don't leak memory."""
    if len(JOBS) <= MAX_JOBS_HISTORY:
        return
    terminal = [
        (jid, float(j.get("createdAt", 0.0)))
        for jid, j in JOBS.items()
        if j.get("status") in ("done", "error", "cancelled")
    ]
    terminal.sort(key=lambda x: x[1])
    for jid, _ in terminal[: max(0, len(JOBS) - MAX_JOBS_HISTORY)]:
        JOBS.pop(jid, None)


def cancel_job(job_id: str) -> dict[str, Any] | None:
    """Terminate an active export or live-preview subprocess cleanly."""
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            return None
        if job.get("status") in ("done", "error", "cancelled"):
            return dict(job)
        job["status"] = "cancelled"
        job["phase"] = "Cancelled by user"

        proc = EXPORT_PROCS.pop(job_id, None)
        if proc:
            try:
                proc.terminate()
            except Exception:
                pass
        pid = job.get("projectId")
        if pid and pid in LIVE_PREVIEW_PROCS and LIVE_PREVIEW_PROCS[pid][0] == job_id:
            _, lp_proc = LIVE_PREVIEW_PROCS.pop(pid)
            try:
                lp_proc.terminate()
            except Exception:
                pass
        return dict(job)


def shutdown_active_processes() -> None:
    """Terminate all in-flight fx.py / FFmpeg child processes on server shutdown."""
    with JOBS_LOCK:
        for _, proc in list(LIVE_PREVIEW_PROCS.values()):
            try:
                proc.terminate()
            except Exception:
                pass
        LIVE_PREVIEW_PROCS.clear()
        for proc in list(EXPORT_PROCS.values()):
            try:
                proc.terminate()
            except Exception:
                pass
        EXPORT_PROCS.clear()


def _track_cache_path(project_id: str, video_path: str) -> Path:
    return project_dir(project_id) / "raw" / f"track_{Path(video_path).stem}.pkl"


def compute_export_dimensions(sw: int, sh: int, resolution: str = "1080p") -> tuple[int, int]:
    """Match engine/fx.py exact layout preservation: short side = 1080 (1080p) or 2160 (4K)."""
    short = 2160 if resolution.lower() in ("4k", "2160p", "uhd") else 1080
    if sw <= sh:
        w = short
        h = int(round(short * sh / max(1, sw) / 2)) * 2
    else:
        h = short
        w = int(round(short * sw / max(1, sh) / 2)) * 2
    return w, h


def probe_video(path: str) -> dict[str, Any]:
    """Probe video using ffprobe + auto-rotated first frame (matches fx.py orientation)."""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,codec_name,r_frame_rate:format=duration",
        "-of",
        "json",
        path,
    ]
    info = json.loads(subprocess.run(cmd, capture_output=True, text=True, check=True).stdout)
    streams = info.get("streams", [])
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not v_stream:
        raise ValueError("No video stream found in file.")
    codec_name = str(v_stream.get("codec_name") or "").lower()
    has_audio = any(s.get("codec_type") == "audio" for s in streams)
    fr = v_stream.get("r_frame_rate", "30/1")
    num, den = fr.split("/")
    fps = float(num) / float(den or 1)
    duration = float(info.get("format", {}).get("duration", 0.0) or 0.0)

    png = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
        capture_output=True,
        check=True,
    ).stdout
    frame = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        raise ValueError("Could not decode video frame.")
    sh, sw = frame.shape[:2]
    orientation = "vertical" if sw <= sh else "horizontal"
    w1080, h1080 = compute_export_dimensions(sw, sh, "1080p")
    w4k, h4k = compute_export_dimensions(sw, sh, "4k")
    return {
        "width": int(sw),
        "height": int(sh),
        "fps": round(min(fps, 30.0), 3),
        "duration": round(duration, 3),
        "codec": codec_name,
        "orientation": orientation,
        "hasAudio": has_audio,
        "aspectLabel": "9:16 Vertical" if orientation == "vertical" and abs(sw / sh - 9 / 16) < 0.08 else (
            "16:9 Horizontal" if orientation == "horizontal" and abs(sw / sh - 16 / 9) < 0.08 else f"{sw}:{sh}"
        ),
        "exportTargets": {
            "1080p": {"width": w1080, "height": h1080},
            "4k": {"width": w4k, "height": h4k},
        },
    }


def ensure_browser_proxy(project_id: str, src_path: str, codec: str = "") -> str | None:
    """Create a browser-friendly H.264 MP4 proxy when source is HEVC/.mov/non-H.264 so <video> always plays."""
    ext = Path(src_path).suffix.lower()
    if codec == "h264" and ext == ".mp4":
        return None
    pdir = project_dir(project_id) / "raw"
    pdir.mkdir(parents=True, exist_ok=True)
    proxy = pdir / f"proxy_{Path(src_path).stem}.mp4"
    if proxy.is_file() and proxy.stat().st_size > 1024:
        return str(proxy)
    tmp_proxy = pdir / f"proxy_{uuid.uuid4().hex[:6]}.mp4"
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-i",
        src_path,
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "23",
        "-vf",
        "scale='if(lte(iw,ih),min(720,iw),-2)':'if(lte(iw,ih),-2,min(720,ih))'",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        str(tmp_proxy),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode == 0 and tmp_proxy.is_file() and tmp_proxy.stat().st_size > 0:
        os.replace(tmp_proxy, proxy)
        return str(proxy)
    tmp_proxy.unlink(missing_ok=True)
    return None


def extract_waveform(path: str, bins: int = 160) -> list[float]:
    """Extract normalized [0..1] audio amplitude bars for timeline visualization."""
    try:
        raw = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", "4000", "-f", "s16le", "-"],
            capture_output=True,
            check=True,
        ).stdout
    except Exception:
        return []
    if not raw or len(raw) < 4:
        return []
    samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
    if len(samples) < bins:
        return [round(float(v), 3) for v in (np.abs(samples) / 32768.0)]
    chunks = np.array_split(np.abs(samples), bins)
    peaks = np.array([float(c.max()) for c in chunks], dtype=np.float32)
    mx = float(peaks.max()) or 1.0
    return [round(float(p / mx), 3) for p in peaks]


def build_fx_plan(proj: dict[str, Any]) -> list[dict[str, Any]]:
    """Convert Studio timeline items into an ordered fx.py execution plan."""
    layer_priority = {"camera": 0, "grade": 1, "split": 2, "behind": 3, "foreground": 4}
    packs_by_id = {p["id"]: p["path"] for p in proj.get("mediaPacks", [])}
    default_pack = packs_by_id.get(proj.get("activeMediaPackId") or "")
    hidden_lanes = set(proj.get("hiddenLanes") or [])

    raw_items = [
        item for item in proj.get("timeline", [])
        if int(item.get("lane", 2)) not in hidden_lanes
    ]
    raw_items.sort(
        key=lambda item: (
            layer_priority.get(EFFECTS_BY_ID.get(item.get("fx", ""), {}).get("layer", "behind"), 3),
            float(item.get("start", 0)),
        )
    )

    plan: list[dict[str, Any]] = []
    for item in raw_items:
        fx_id = str(item.get("fx", "")).strip()
        if not fx_id:
            continue
        meta = EFFECTS_BY_ID.get(fx_id)
        entry: dict[str, Any] = {
            "fx": fx_id,
            "start": round(float(item.get("start", 0.0)), 3),
            "end": round(float(item.get("end", 3.0)), 3),
        }
        # Named look expansion for extra clarity
        if fx_id == "glitter-spotlight":
            entry["fx"] = "spotlight"
            entry["look"] = "sparkle"
        elif fx_id == "cover-star-editorial":
            entry["fx"] = "cover-star"
            entry["look"] = "editorial"
        elif fx_id == "liquid-glass-bento":
            entry["fx"] = "liquid-glass-graph"
            entry["look"] = "bento"

        opts = item.get("options") or {}
        for k, v in opts.items():
            if v is None or v == "" or k == "sfx":
                continue
            if k == "images":
                pack_path = packs_by_id.get(str(v))
                if pack_path and os.path.isdir(pack_path):
                    entry["images"] = pack_path
                elif os.path.isdir(str(v)):
                    entry["images"] = str(v)
            else:
                entry[k] = v

        if meta and meta.get("supportsImages") and "images" not in entry and default_pack and os.path.isdir(default_pack):
            entry["images"] = default_pack

        plan.append(entry)
    return plan


def build_aux_render_args(proj: dict[str, Any], work_dir: Path, stamp: str, include_sfx: bool = True) -> list[str]:
    """Build --captions / --caption-style / --sfx / --hw CLI flags for fx.py."""
    args: list[str] = ["--hw"]
    cap_style = str(proj.get("captionStyle") or "none")
    transcript = proj.get("transcript") or []
    if cap_style != "none" and transcript:
        cap_file = work_dir / f"captions_{stamp}.json"
        cap_file.write_text(json.dumps(transcript), encoding="utf-8")
        args.extend(["--captions", str(cap_file), "--caption-style", cap_style])

    if include_sfx and proj.get("sfxEnabled", True):
        hidden_lanes = set(proj.get("hiddenLanes") or [])
        sfx_assets = ensure_sfx_assets()
        cues = []
        for item in proj.get("timeline", []):
            if int(item.get("lane", 2)) in hidden_lanes:
                continue
            fx_id = str(item.get("fx", ""))
            sfx_choice = str((item.get("options") or {}).get("sfx") or item.get("sfx") or "auto")
            resolved = resolve_sfx_name(fx_id, sfx_choice)
            if resolved and resolved in sfx_assets:
                cues.append({"path": str(sfx_assets[resolved]), "at": round(float(item.get("start", 0.0)), 3)})
        if cues:
            sfx_file = work_dir / f"sfx_{stamp}.json"
            sfx_file.write_text(json.dumps(cues), encoding="utf-8")
            args.extend(["--sfx", str(sfx_file)])
    return args


def _write_fx_plan(proj: dict[str, Any], plan_path: Path) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    plan = build_fx_plan(proj)
    color_grade = sanitize_color_grade(proj.get("colorGrade"))
    payload: dict[str, Any] = {"effects": plan}
    if color_grade.get("enabled"):
        payload["colorGrade"] = color_grade
    plan_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return plan, color_grade


def render_still_preview(project_id: str, timestamp: float, preview_width: int = 720) -> dict[str, Any]:
    """Render a single composite preview PNG at `timestamp` using fx.py --still."""
    proj = load_project(project_id)
    video = proj.get("video")
    if not video or not os.path.exists(video["path"]):
        raise FileNotFoundError("Upload or link a raw video first.")

    dur = float(video.get("duration") or 10.0)
    t = max(0.0, min(float(timestamp), max(0.05, dur - 0.05)))

    pdir = project_dir(project_id)
    previews_dir = pdir / "previews"
    previews_dir.mkdir(parents=True, exist_ok=True)
    stamp = uuid.uuid4().hex[:8]
    plan_path = previews_dir / f"plan_{stamp}.json"
    out_png = previews_dir / f"preview_{stamp}.png"

    _write_fx_plan(proj, plan_path)

    # Keep preview fast & crisp (capped at 720p short side)
    sw, sh = int(video["width"]), int(video["height"])
    target_short = min(preview_width, min(sw, sh)) if min(sw, sh) > 0 else preview_width
    target_short = max(360, int(target_short // 2) * 2)

    track_cache = _track_cache_path(project_id, video["path"])
    cmd = [
        PYTHON_BIN,
        FX_SCRIPT,
        "--plan",
        str(plan_path),
        video["path"],
        str(out_png),
        "--still",
        f"{t:.3f}",
        "--width",
        str(target_short),
        "--track-cache",
        str(track_cache),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not out_png.exists():
        raise RuntimeError(f"Preview render failed: {res.stderr or res.stdout}")

    # Clean up old preview PNGs (keep latest 5)
    pngs = sorted(previews_dir.glob("preview_*.png"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in pngs[5:]:
        old.unlink(missing_ok=True)
    for old_plan in sorted(previews_dir.glob("plan_*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[5:]:
        old_plan.unlink(missing_ok=True)

    preview_info = {
        "filename": out_png.name,
        "timestamp": round(t, 3),
        "url": f"/api/projects/{project_id}/previews/{out_png.name}",
        "createdAt": time.time(),
    }
    proj["lastPreview"] = preview_info
    save_project(proj)
    return preview_info


def _set_job(job_id: str, **updates: Any) -> None:
    with JOBS_LOCK:
        if job_id in JOBS:
            JOBS[job_id].update(updates)


def get_job(job_id: str) -> dict[str, Any] | None:
    with JOBS_LOCK:
        j = JOBS.get(job_id)
        return dict(j) if j else None


def start_export_job(project_id: str, resolution: str = "1080p") -> dict[str, Any]:
    """Start an async 1080p or 4K render job preserving original layout (vertical or horizontal)."""
    proj = load_project(project_id)
    video = proj.get("video")
    if not video or not os.path.exists(video["path"]):
        raise FileNotFoundError("Upload or link a raw video first.")

    norm_res = "4k" if resolution.lower() in ("4k", "2160p", "uhd") else "1080p"
    short_width = 2160 if norm_res == "4k" else 1080
    out_w, out_h = compute_export_dimensions(int(video["width"]), int(video["height"]), norm_res)

    job_id = f"job_{uuid.uuid4().hex[:10]}"
    pdir = project_dir(project_id)
    exports_dir = pdir / "exports"
    exports_dir.mkdir(parents=True, exist_ok=True)

    stem = Path(video["filename"]).stem
    safe_stem = "".join(c for c in stem if c.isalnum() or c in "-_") or "reel"
    out_name = f"{safe_stem}_{norm_res}_{int(time.time())}.mp4"
    out_path = exports_dir / out_name
    plan_path = exports_dir / f"plan_{job_id}.json"

    _write_fx_plan(proj, plan_path)

    job = {
        "id": job_id,
        "type": "export",
        "projectId": project_id,
        "resolution": norm_res,
        "width": out_w,
        "height": out_h,
        "orientation": video["orientation"],
        "status": "queued",
        "phase": "Preparing render pipeline...",
        "progress": 0,
        "outputFilename": out_name,
        "outputUrl": f"/api/projects/{project_id}/exports/{out_name}",
        "error": None,
        "createdAt": time.time(),
    }
    with JOBS_LOCK:
        JOBS[job_id] = dict(job)
        _prune_old_jobs()

    def worker() -> None:
        try:
            _set_job(job_id, status="running", phase="Pass 1: Tracking face & person mask...", progress=2)
            track_cache = _track_cache_path(project_id, video["path"])
            aux_args = build_aux_render_args(proj, exports_dir, job_id, include_sfx=True)
            cmd = [
                PYTHON_BIN,
                FX_SCRIPT,
                "--plan",
                str(plan_path),
                video["path"],
                str(out_path),
                "--width",
                str(short_width),
                "--track-cache",
                str(track_cache),
                "--progress",
                *aux_args,
            ]
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            with JOBS_LOCK:
                if (JOBS.get(job_id) or {}).get("status") == "cancelled":
                    proc.terminate()
                    out_path.unlink(missing_ok=True)
                    return
                EXPORT_PROCS[job_id] = proc
            tail: list[str] = []
            assert proc.stdout is not None
            for line in proc.stdout:
                s = line.strip()
                if not s:
                    continue
                m = re.search(r"@@PROGRESS pass=(\d+) frame=(\d+) total=(\d+) pct=(\d+)", s)
                if m:
                    pnum = int(m.group(1))
                    pct = int(m.group(4))
                    overall = int(pct * 0.35) if pnum == 1 else int(35 + pct * 0.65)
                    phase = (
                        f"Pass 1: Face & mask tracking ({pct}%)"
                        if pnum == 1
                        else f"Pass 2: Compositing & encoding {norm_res.upper()} ({pct}%)"
                    )
                    cur_j = get_job(job_id)
                    if cur_j and cur_j.get("status") != "cancelled":
                        _set_job(job_id, phase=phase, progress=min(99, overall))
                else:
                    tail.append(s)
                    tail = tail[-20:]
            rc = proc.wait()
            with JOBS_LOCK:
                EXPORT_PROCS.pop(job_id, None)
            cur_j = get_job(job_id)
            if cur_j and cur_j.get("status") == "cancelled":
                out_path.unlink(missing_ok=True)
                plan_path.unlink(missing_ok=True)
                return
            if rc != 0 or not out_path.exists():
                err_msg = "\n".join(tail[-6:]) or f"fx.py exited with code {rc}"
                _set_job(job_id, status="error", phase="Render failed", error=err_msg)
                return

            size_bytes = out_path.stat().st_size
            fresh_proj = load_project(project_id)
            export_rec = {
                "id": job_id,
                "filename": out_name,
                "path": str(out_path),
                "url": f"/api/projects/{project_id}/exports/{out_name}",
                "resolution": norm_res,
                "width": out_w,
                "height": out_h,
                "orientation": video["orientation"],
                "sizeBytes": size_bytes,
                "createdAt": time.time(),
            }
            fresh_proj.setdefault("exports", []).insert(0, export_rec)
            save_project(fresh_proj)
            _set_job(
                job_id,
                status="done",
                phase=f"Exported {norm_res.upper()} ({out_w}×{out_h})",
                progress=100,
                export=export_rec,
            )
        except Exception as exc:
            _set_job(job_id, status="error", phase="Render failed", error=str(exc))

    threading.Thread(target=worker, daemon=True).start()
    return job


def start_transcription_job(project_id: str) -> dict[str, Any]:
    """Run word-level Whisper transcription (words.py) in background."""
    proj = load_project(project_id)
    video = proj.get("video")
    if not video or not os.path.exists(video["path"]):
        raise FileNotFoundError("Upload or link a raw video first.")

    job_id = f"tr_{uuid.uuid4().hex[:10]}"
    job = {
        "id": job_id,
        "type": "transcribe",
        "projectId": project_id,
        "status": "running",
        "phase": "Transcribing speech to word timestamps...",
        "progress": 15,
        "error": None,
        "createdAt": time.time(),
    }
    with JOBS_LOCK:
        JOBS[job_id] = dict(job)

    def worker() -> None:
        try:
            proc = subprocess.run(
                [PYTHON_BIN, WORDS_SCRIPT, video["path"]],
                capture_output=True,
                text=True,
            )
            words_json = os.path.splitext(video["path"])[0] + ".words.json"
            if proc.returncode != 0 or not os.path.exists(words_json):
                _set_job(
                    job_id,
                    status="error",
                    phase="Transcription failed",
                    error=(proc.stderr or proc.stdout or "Could not transcribe video")[-600:],
                )
                return
            words = json.loads(Path(words_json).read_text(encoding="utf-8"))
            fresh_proj = load_project(project_id)
            fresh_proj["transcript"] = words
            save_project(fresh_proj)
            _set_job(job_id, status="done", phase=f"Detected {len(words)} words", progress=100, wordCount=len(words))
        except Exception as exc:
            _set_job(job_id, status="error", phase="Transcription failed", error=str(exc))

    threading.Thread(target=worker, daemon=True).start()
    return job


def start_live_preview_job(project_id: str) -> dict[str, Any]:
    """Render a fast 480p FX-composited preview MP4 so effects appear directly in the video player."""
    proj = load_project(project_id)
    video = proj.get("video")
    if not video or not os.path.exists(video["path"]):
        raise FileNotFoundError("Upload or link a raw video first.")

    # Cancel any earlier preview render in flight for this project
    with JOBS_LOCK:
        prev = LIVE_PREVIEW_PROCS.pop(project_id, None)
        if prev:
            old_job_id, old_proc = prev
            try:
                old_proc.terminate()
            except Exception:
                pass
            if old_job_id in JOBS and JOBS[old_job_id]["status"] in ("queued", "running"):
                JOBS[old_job_id]["status"] = "cancelled"
                JOBS[old_job_id]["phase"] = "Superseded by newer edit"

    plan = build_fx_plan(proj)
    color_grade = sanitize_color_grade(proj.get("colorGrade"))
    has_grade = bool(color_grade.get("enabled"))
    color_hash = grade_signature(color_grade)
    has_captions = (proj.get("captionStyle") or "none") != "none" and bool(proj.get("transcript"))
    if not plan and not has_captions and not has_grade:
        proj["livePreview"] = None
        save_project(proj)
        job_id = f"lp_{uuid.uuid4().hex[:10]}"
        job = {
            "id": job_id,
            "type": "preview_video",
            "projectId": project_id,
            "status": "done",
            "mode": "raw",
            "phase": "No effects on timeline (showing raw footage)",
            "progress": 100,
            "outputUrl": None,
            "error": None,
            "createdAt": time.time(),
        }
        with JOBS_LOCK:
            JOBS[job_id] = dict(job)
        return job

    job_id = f"lp_{uuid.uuid4().hex[:10]}"
    pdir = project_dir(project_id)
    previews_dir = pdir / "previews"
    previews_dir.mkdir(parents=True, exist_ok=True)
    out_name = f"live_{job_id}.mp4"
    out_path = previews_dir / out_name
    plan_path = previews_dir / f"plan_{job_id}.json"
    _write_fx_plan(proj, plan_path)

    sw, sh = int(video["width"]), int(video["height"])
    target_short = min(480, min(sw, sh)) if min(sw, sh) > 0 else 480
    target_short = max(360, int(target_short // 2) * 2)
    track_cache = _track_cache_path(project_id, video["path"])

    job = {
        "id": job_id,
        "type": "preview_video",
        "projectId": project_id,
        "status": "running",
        "mode": "fx",
        "phase": "Tracking face & rendering FX preview...",
        "progress": 4,
        "outputFilename": out_name,
        "outputUrl": f"/api/projects/{project_id}/previews/video/{out_name}",
        "error": None,
        "createdAt": time.time(),
    }
    with JOBS_LOCK:
        JOBS[job_id] = dict(job)

    def worker() -> None:
        try:
            aux_args = build_aux_render_args(proj, previews_dir, job_id, include_sfx=True)
            cmd = [
                PYTHON_BIN,
                FX_SCRIPT,
                "--plan",
                str(plan_path),
                video["path"],
                str(out_path),
                "--width",
                str(target_short),
                "--fast",
                "--track-cache",
                str(track_cache),
                "--progress",
                *aux_args,
            ]
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            with JOBS_LOCK:
                LIVE_PREVIEW_PROCS[project_id] = (job_id, proc)

            tail: list[str] = []
            assert proc.stdout is not None
            for line in proc.stdout:
                s = line.strip()
                if not s:
                    continue
                m = re.search(r"@@PROGRESS pass=(\d+) frame=(\d+) total=(\d+) pct=(\d+)", s)
                if m:
                    pnum = int(m.group(1))
                    pct = int(m.group(4))
                    overall = int(pct * 0.35) if pnum == 1 else int(35 + pct * 0.65)
                    phase = (
                        f"Tracking face & cutout ({pct}%)"
                        if pnum == 1
                        else (
                            f"Applying {len(plan)} effect{'s' if len(plan) > 1 else ''} to preview ({pct}%)"
                            if plan
                            else f"Applying color grade & captions ({pct}%)"
                        )
                    )
                    if get_job(job_id) and get_job(job_id)["status"] != "cancelled":
                        _set_job(job_id, phase=phase, progress=min(99, overall))
                else:
                    tail.append(s)
                    tail = tail[-20:]

            rc = proc.wait()
            with JOBS_LOCK:
                cur = LIVE_PREVIEW_PROCS.get(project_id)
                if cur and cur[0] == job_id:
                    LIVE_PREVIEW_PROCS.pop(project_id, None)

            cur_job = get_job(job_id)
            if cur_job and cur_job["status"] == "cancelled":
                out_path.unlink(missing_ok=True)
                plan_path.unlink(missing_ok=True)
                return

            if rc != 0 or not out_path.exists():
                err_msg = "\n".join(tail[-6:]) or f"Preview fx.py exited with code {rc}"
                _set_job(job_id, status="error", phase="Preview render failed", error=err_msg)
                return

            # Cleanup older live_*.mp4 files (keep latest 2)
            for old in sorted(previews_dir.glob("live_*.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)[2:]:
                old.unlink(missing_ok=True)
            for old_p in sorted(previews_dir.glob("plan_lp_*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[2:]:
                old_p.unlink(missing_ok=True)

            live_info = {
                "filename": out_name,
                "url": f"/api/projects/{project_id}/previews/video/{out_name}",
                "effectsCount": len(plan),
                "colorHash": color_hash,
                "createdAt": time.time(),
            }
            fresh = load_project(project_id)
            fresh["livePreview"] = live_info
            save_project(fresh)
            _set_job(job_id, status="done", phase="FX Preview Ready", progress=100, outputUrl=live_info["url"])
        except Exception as exc:
            _set_job(job_id, status="error", phase="Preview render failed", error=str(exc))

    threading.Thread(target=worker, daemon=True).start()
    return job


def trim_silence_video(project_id: str, noise_db: float = -32.0, min_silence: float = 0.45) -> dict[str, Any]:
    """Detect silent pauses in raw footage and jump-cut dead air using FFmpeg."""
    proj = load_project(project_id)
    video = proj.get("video")
    if not video or not os.path.exists(video["path"]):
        raise FileNotFoundError("Upload or link a raw video first.")

    src = video["path"]
    dur = float(video.get("duration") or 0.0)
    if dur <= 1.0:
        raise ValueError("Video too short to trim.")

    det = subprocess.run(
        ["ffmpeg", "-v", "info", "-i", src, "-af", f"silencedetect=noise={noise_db}dB:d={min_silence}", "-f", "null", "-"],
        capture_output=True,
        text=True,
    )
    silences: list[tuple[float, float]] = []
    cur_start: float | None = None
    for line in det.stderr.splitlines():
        m1 = re.search(r"silence_start:\s*([\d.]+)", line)
        if m1:
            cur_start = float(m1.group(1))
        m2 = re.search(r"silence_end:\s*([\d.]+)", line)
        if m2 and cur_start is not None:
            silences.append((cur_start, float(m2.group(1))))
            cur_start = None
    if cur_start is not None:
        silences.append((cur_start, dur))

    # Build speech keep-segments with 0.12s breathing margin
    pad = 0.12
    keep: list[tuple[float, float]] = []
    cursor = 0.0
    for s0, s1 in silences:
        k0 = max(cursor, 0.0)
        k1 = min(dur, s0 + pad)
        if k1 - k0 >= 0.25:
            keep.append((k0, k1))
        cursor = max(cursor, s1 - pad)
    if dur - cursor >= 0.25:
        keep.append((cursor, dur))

    if not keep or (len(keep) == 1 and keep[0][0] <= 0.15 and keep[0][1] >= dur - 0.15):
        return {"trimmed": False, "savedSeconds": 0.0, "project": proj}

    pdir = project_dir(project_id) / "raw"
    out_path = pdir / f"trimmed_{uuid.uuid4().hex[:6]}.mp4"
    has_audio = bool(video.get("hasAudio", True))
    f_parts = []
    cat_inputs = []
    for idx, (a, b) in enumerate(keep):
        f_parts.append(f"[0:v]trim=start={a:.3f}:end={b:.3f},setpts=PTS-STARTPTS[v{idx}]")
        cat_inputs.append(f"[v{idx}]")
        if has_audio:
            f_parts.append(f"[0:a]atrim=start={a:.3f}:end={b:.3f},asetpts=PTS-STARTPTS[a{idx}]")
            cat_inputs.append(f"[a{idx}]")

    if has_audio:
        f_parts.append(f"{''.join(cat_inputs)}concat=n={len(keep)}:v=1:a=1[vout][aout]")
        maps = ["-map", "[vout]", "-map", "[aout]"]
    else:
        f_parts.append(f"{''.join(cat_inputs)}concat=n={len(keep)}:v=1:a=0[vout]")
        maps = ["-map", "[vout]"]

    cmd = ["ffmpeg", "-y", "-v", "error", "-i", src, "-filter_complex", ";".join(f_parts), *maps]
    if sys.platform == "darwin":
        cmd.extend(["-c:v", "h264_videotoolbox", "-b:v", "12M", "-allow_sw", "1"])
    else:
        cmd.extend(["-c:v", "libx264", "-preset", "fast", "-crf", "18"])
    if has_audio:
        cmd.extend(["-c:a", "aac", "-b:a", "192k"])
    cmd.extend(["-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out_path)])

    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not out_path.is_file():
        raise RuntimeError(f"Silence trim failed: {res.stderr or res.stdout}")

    if not proj.get("originalVideo"):
        proj["originalVideo"] = dict(video)

    new_meta = probe_video(str(out_path))
    new_wave = extract_waveform(str(out_path))
    new_dur = float(new_meta["duration"])
    saved_secs = max(0.0, round(dur - new_dur, 2))

    proj["video"] = {
        "filename": f"{Path(video['filename']).stem}_trimmed.mp4",
        "path": str(out_path),
        "proxyPath": None,
        "url": f"/api/projects/{project_id}/video/stream?t={int(time.time())}",
        **new_meta,
    }
    proj["waveform"] = new_wave
    proj["transcript"] = []
    proj["livePreview"] = None
    proj["lastPreview"] = None
    # Clamp timeline clips to trimmed duration
    clamped = []
    for c in proj.get("timeline", []):
        if float(c["start"]) < new_dur - 0.2:
            clamped.append({**c, "end": min(new_dur, float(c["end"]))})
    proj["timeline"] = clamped
    save_project(proj)
    return {"trimmed": True, "savedSeconds": saved_secs, "segmentsKept": len(keep), "project": proj}


def restore_original_video(project_id: str) -> dict[str, Any]:
    proj = load_project(project_id)
    orig = proj.get("originalVideo")
    if not orig or not os.path.exists(orig["path"]):
        return proj
    proj["video"] = dict(orig)
    proj["video"]["url"] = f"/api/projects/{project_id}/video/stream?t={int(time.time())}"
    proj["waveform"] = extract_waveform(orig["path"])
    proj["transcript"] = []
    proj["livePreview"] = None
    proj["lastPreview"] = None
    return save_project(proj)
