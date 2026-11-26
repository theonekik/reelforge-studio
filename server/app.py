"""FastAPI backend for the Video Effects Studio."""
from __future__ import annotations
import asyncio
from contextlib import asynccontextmanager
import json
import os
import shutil
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from engine.catalog import CATEGORIES, EFFECTS_BY_ID, EFFECTS_CATALOG, REEL_TEMPLATES
from engine.color_grade import (
    COLOR_LOOK_PRESETS,
    analyze_video_scopes,
    auto_balance_grade_from_scopes,
    load_cube_lut,
    sanitize_color_grade,
)
from server.ai_planner import run_ai_color_grade, run_ai_prompt, test_connector
from server.project_store import (
    create_project,
    delete_connector,
    delete_project,
    ensure_default_project,
    get_active_project_id,
    list_projects,
    load_connectors,
    load_project,
    project_dir,
    sanitize_connectors,
    save_connectors,
    save_project,
    set_active_project_id,
)
from server.render_manager import (
    cancel_job,
    ensure_browser_proxy,
    extract_waveform,
    get_job,
    probe_video,
    render_still_preview,
    restore_original_video,
    shutdown_active_processes,
    start_export_job,
    start_live_preview_job,
    start_transcription_job,
    trim_silence_video,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    shutdown_active_processes()


app = FastAPI(title="ReelForge Studio", version="1.0.0", lifespan=lifespan)

_default_origins = [
    "http://127.0.0.1:8765",
    "http://localhost:8765",
    "http://127.0.0.1:5173",
    "http://localhost:5173",
]
_extra_origins = [o.strip() for o in os.environ.get("REELFORGE_CORS_ORIGINS", "").split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_default_origins + _extra_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "effectsCount": len(EFFECTS_CATALOG),
        "ffmpegAvailable": bool(shutil.which("ffmpeg") and shutil.which("ffprobe")),
    }


@app.get("/api/catalog")
def get_catalog() -> dict[str, Any]:
    return {
        "categories": CATEGORIES,
        "effects": EFFECTS_CATALOG,
        "templates": REEL_TEMPLATES,
    }


@app.get("/api/catalog/thumbs/{fx_id}.png")
def get_effect_thumb(fx_id: str):
    safe_id = "".join(c for c in fx_id if c.isalnum() or c == "-")
    path = ROOT_DIR / "engine" / "thumbs" / f"{safe_id}.png"
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Thumbnail not found")
    return FileResponse(path, media_type="image/png")


@app.get("/api/projects")
def api_list_projects() -> dict[str, Any]:
    active = ensure_default_project()
    return {"activeProjectId": active["id"], "projects": list_projects()}


@app.post("/api/projects")
def api_create_project(payload: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    proj = create_project(str(payload.get("name") or "Untitled Reel"))
    return proj


def _load_or_404(project_id: str) -> dict[str, Any]:
    try:
        return load_project(project_id)
    except (FileNotFoundError, ValueError):
        raise HTTPException(status_code=404, detail="Project not found")


@app.get("/api/projects/{project_id}")
def api_get_project(project_id: str) -> dict[str, Any]:
    return _load_or_404(project_id)


@app.post("/api/projects/{project_id}/activate")
def api_activate_project(project_id: str) -> dict[str, Any]:
    proj = _load_or_404(project_id)
    set_active_project_id(project_id)
    return proj


@app.delete("/api/projects/{project_id}")
def api_delete_project(project_id: str) -> dict[str, Any]:
    delete_project(project_id)
    active = ensure_default_project()
    return {"ok": True, "activeProjectId": active["id"]}


@app.patch("/api/projects/{project_id}")
def api_rename_project(project_id: str, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proj = _load_or_404(project_id)
    if "name" in payload and str(payload["name"]).strip():
        proj["name"] = str(payload["name"]).strip()
    if "activeMediaPackId" in payload:
        proj["activeMediaPackId"] = payload["activeMediaPackId"]
    if "captionStyle" in payload:
        proj["captionStyle"] = str(payload["captionStyle"] or "none")
    if "sfxEnabled" in payload:
        proj["sfxEnabled"] = bool(payload["sfxEnabled"])
    if "hiddenLanes" in payload and isinstance(payload["hiddenLanes"], list):
        proj["hiddenLanes"] = [int(x) for x in payload["hiddenLanes"]]
    if "lockedLanes" in payload and isinstance(payload["lockedLanes"], list):
        proj["lockedLanes"] = [int(x) for x in payload["lockedLanes"]]
    if "colorGrade" in payload:
        proj["colorGrade"] = sanitize_color_grade(payload["colorGrade"])
    return save_project(proj)


@app.put("/api/projects/{project_id}/timeline")
def api_update_timeline(project_id: str, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proj = _load_or_404(project_id)
    timeline = payload.get("timeline")
    if not isinstance(timeline, list):
        raise HTTPException(status_code=400, detail="timeline must be a list")
    proj["timeline"] = timeline
    return save_project(proj)


def _attach_video_to_project(proj: dict[str, Any], video_path: Path, display_name: str) -> dict[str, Any]:
    meta = probe_video(str(video_path))
    waveform = extract_waveform(str(video_path))
    proxy_path = ensure_browser_proxy(proj["id"], str(video_path), str(meta.get("codec") or ""))
    proj["video"] = {
        "filename": display_name,
        "path": str(video_path),
        "proxyPath": proxy_path,
        "url": f"/api/projects/{proj['id']}/video/stream?t={int(os.path.getmtime(video_path))}",
        **meta,
    }
    proj["waveform"] = waveform
    proj["lastPreview"] = None
    proj["livePreview"] = None
    # If project is still named "Untitled Reel" or "My First Reel", adopt video stem
    if proj.get("name") in ("Untitled Reel", "My First Reel"):
        proj["name"] = Path(display_name).stem[:40]
    return save_project(proj)


@app.post("/api/projects/{project_id}/video")
async def api_upload_video(project_id: str, file: UploadFile = File(...)) -> dict[str, Any]:
    proj = _load_or_404(project_id)

    raw_dir = project_dir(project_id) / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    orig_name = Path(file.filename or "footage.mp4").name
    ext = Path(orig_name).suffix.lower() or ".mp4"
    if ext not in (".mp4", ".mov", ".m4v", ".webm", ".mkv"):
        raise HTTPException(status_code=400, detail=f"Unsupported video format '{ext}'. Use MP4, MOV, M4V, or WebM.")

    dest = raw_dir / f"source_{uuid.uuid4().hex[:6]}{ext}"
    with dest.open("wb") as f:
        while chunk := await file.read(1024 * 1024):
            f.write(chunk)

    try:
        return _attach_video_to_project(proj, dest, orig_name)
    except Exception as exc:
        dest.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"Could not read video: {exc}")


@app.post("/api/projects/{project_id}/video-path")
def api_import_video_path(project_id: str, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    proj = _load_or_404(project_id)
    src_path = Path(str(payload.get("path") or "")).expanduser()
    if not src_path.is_file():
        raise HTTPException(status_code=404, detail=f"File not found: {src_path}")
    if src_path.suffix.lower() not in (".mp4", ".mov", ".m4v", ".webm", ".mkv"):
        raise HTTPException(status_code=400, detail="Unsupported video format. Use MP4, MOV, M4V, WebM, or MKV.")
    try:
        return _attach_video_to_project(proj, src_path, src_path.name)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not read video: {exc}")


@app.get("/api/projects/{project_id}/video/stream")
def api_stream_video(project_id: str):
    proj = _load_or_404(project_id)
    video = proj.get("video")
    if not video or not os.path.exists(video["path"]):
        raise HTTPException(status_code=404, detail="No video attached")
    proxy_path = video.get("proxyPath")
    if not proxy_path or not os.path.exists(proxy_path):
        proxy_path = ensure_browser_proxy(project_id, video["path"], str(video.get("codec") or ""))
        if proxy_path:
            video["proxyPath"] = proxy_path
            save_project(proj)
    stream_path = proxy_path if (proxy_path and os.path.exists(proxy_path)) else video["path"]
    ext = Path(stream_path).suffix.lower()
    mime = "video/mp4" if ext == ".mp4" else ("video/webm" if ext == ".webm" else "video/quicktime")
    return FileResponse(stream_path, media_type=mime)


@app.post("/api/projects/{project_id}/media-packs")
async def api_upload_media_pack(
    project_id: str,
    name: str = Form("My Reel Covers"),
    files: list[UploadFile] = File(...),
) -> dict[str, Any]:
    proj = _load_or_404(project_id)
    pack_id = f"pack_{uuid.uuid4().hex[:8]}"
    pack_dir = project_dir(project_id) / "media" / pack_id
    pack_dir.mkdir(parents=True, exist_ok=True)

    saved_files: list[str] = []
    for idx, uf in enumerate(files):
        ext = Path(uf.filename or "img.png").suffix.lower() or ".png"
        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".mp4", ".mov"):
            continue
        out = pack_dir / f"{idx:02d}_{Path(uf.filename or 'asset').stem}{ext}"
        with out.open("wb") as f:
            while chunk := await uf.read(512 * 1024):
                f.write(chunk)
        saved_files.append(out.name)

    if not saved_files:
        shutil.rmtree(pack_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail="No supported images/clips found in upload.")

    pack = {"id": pack_id, "name": name.strip() or "Media Pack", "path": str(pack_dir), "files": saved_files}
    proj.setdefault("mediaPacks", []).append(pack)
    proj["activeMediaPackId"] = pack_id
    return save_project(proj)


@app.delete("/api/projects/{project_id}/media-packs/{pack_id}")
def api_delete_media_pack(project_id: str, pack_id: str) -> dict[str, Any]:
    proj = _load_or_404(project_id)
    packs = proj.get("mediaPacks", [])
    target = next((p for p in packs if p["id"] == pack_id), None)
    if target:
        shutil.rmtree(target["path"], ignore_errors=True)
    proj["mediaPacks"] = [p for p in packs if p["id"] != pack_id]
    if proj.get("activeMediaPackId") == pack_id:
        proj["activeMediaPackId"] = proj["mediaPacks"][0]["id"] if proj["mediaPacks"] else None
    return save_project(proj)


@app.post("/api/projects/{project_id}/preview")
def api_render_preview(project_id: str, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    t = float(payload.get("timestamp", 0.0))
    try:
        return render_still_preview(project_id, t)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/projects/{project_id}/previews/{filename}")
def api_get_preview(project_id: str, filename: str):
    path = project_dir(project_id) / "previews" / Path(filename).name
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Preview not found")
    return FileResponse(path, media_type="image/png")


@app.post("/api/projects/{project_id}/preview-video")
def api_start_preview_video(project_id: str) -> dict[str, Any]:
    try:
        return start_live_preview_job(project_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/projects/{project_id}/previews/video/{filename}")
def api_get_preview_video(project_id: str, filename: str):
    path = project_dir(project_id) / "previews" / Path(filename).name
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Preview video not found")
    return FileResponse(path, media_type="video/mp4")


@app.post("/api/projects/{project_id}/transcribe")
def api_transcribe(project_id: str) -> dict[str, Any]:
    try:
        return start_transcription_job(project_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/projects/{project_id}/export")
def api_export(project_id: str, payload: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    resolution = str(payload.get("resolution") or "1080p")
    try:
        return start_export_job(project_id, resolution)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/projects/{project_id}/exports/{filename}")
def api_get_export(project_id: str, filename: str, download: int = 0):
    path = project_dir(project_id) / "exports" / Path(filename).name
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Export not found")
    if download:
        return FileResponse(path, media_type="video/mp4", filename=path.name)
    return FileResponse(path, media_type="video/mp4")


@app.post("/api/projects/{project_id}/exports/{filename}/reveal")
def api_reveal_export(project_id: str, filename: str) -> dict[str, Any]:
    path = project_dir(project_id) / "exports" / Path(filename).name
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Export not found")
    if sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(path)])
    return {"ok": True, "path": str(path)}


@app.get("/api/jobs/{job_id}")
def api_job_status(job_id: str) -> dict[str, Any]:
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@app.post("/api/jobs/{job_id}/cancel")
def api_cancel_job(job_id: str) -> dict[str, Any]:
    job = cancel_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@app.get("/api/jobs/{job_id}/events")
async def api_job_events(job_id: str):
    async def event_stream():
        last_payload = ""
        while True:
            job = get_job(job_id)
            if not job:
                yield f"data: {json.dumps({'status': 'error', 'error': 'Job not found'})}\n\n"
                break
            encoded = json.dumps(job)
            if encoded != last_payload:
                yield f"data: {encoded}\n\n"
                last_payload = encoded
            if job.get("status") in ("done", "error", "cancelled"):
                break
            await asyncio.sleep(0.25)

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@app.get("/api/projects/{project_id}/events")
async def api_project_events(project_id: str):
    async def event_stream():
        last_ts = 0.0
        try:
            p0 = load_project(project_id)
            last_ts = float(p0.get("updatedAt", 0.0))
        except Exception:
            return
        while True:
            await asyncio.sleep(0.8)
            try:
                cur = load_project(project_id)
                ts = float(cur.get("updatedAt", 0.0))
                if ts > last_ts:
                    last_ts = ts
                    yield f"data: {json.dumps({'type': 'project_updated', 'project': cur})}\n\n"
            except Exception:
                break

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@app.post("/api/projects/{project_id}/trim-silence")
def api_trim_silence(project_id: str, payload: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    try:
        noise_db = float(payload.get("noiseDb", -32.0))
        min_sil = float(payload.get("minSilence", 0.45))
        return trim_silence_video(project_id, noise_db=noise_db, min_silence=min_sil)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/projects/{project_id}/restore-original-video")
def api_restore_original(project_id: str) -> dict[str, Any]:
    _load_or_404(project_id)
    return restore_original_video(project_id)


@app.get("/api/connectors")
def api_get_connectors() -> dict[str, Any]:
    return sanitize_connectors(load_connectors())


@app.put("/api/connectors")
def api_save_connectors(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return save_connectors(payload)


@app.delete("/api/connectors/{provider_id}")
def api_delete_connector(provider_id: str) -> dict[str, Any]:
    return delete_connector(provider_id)


@app.post("/api/connectors/test")
async def api_test_connector(payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    return await test_connector(
        provider=str(payload.get("provider") or "local"),
        api_key=str(payload.get("apiKey") or ""),
        base_url=str(payload.get("baseUrl") or ""),
        model=str(payload.get("model") or ""),
    )


@app.get("/api/mcp-config")
def api_mcp_config() -> dict[str, Any]:
    py_path = str(ROOT_DIR / ".venv" / "bin" / "python")
    srv_path = str(ROOT_DIR / "server" / "mcp_server.py")
    snippet = {
        "mcpServers": {
            "video-effects-studio": {
                "command": py_path,
                "args": [srv_path],
            }
        }
    }
    return {
        "activeProjectId": get_active_project_id(),
        "pythonPath": py_path,
        "serverPath": srv_path,
        "claudeDesktopConfigPath": "~/Library/Application Support/Claude/claude_desktop_config.json",
        "snippet": snippet,
    }


@app.post("/api/projects/{project_id}/ai-prompt")
async def api_ai_prompt(project_id: str, payload: dict[str, Any] = Body(...)) -> dict[str, Any]:
    prompt = str(payload.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="Prompt is required")
    proj = _load_or_404(project_id)
    try:
        res = await run_ai_prompt(
            prompt=prompt,
            proj=proj,
            provider=payload.get("provider"),
            model=payload.get("model"),
            selected_clip_id=payload.get("selectedClipId"),
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    if payload.get("apply", True):
        proj["timeline"] = res["timeline"]
        save_project(proj)
    return res


@app.get("/api/color/presets")
def api_color_presets() -> dict[str, Any]:
    return {"presets": COLOR_LOOK_PRESETS}


@app.post("/api/projects/{project_id}/color/analyze")
def api_color_analyze(project_id: str, payload: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    proj = _load_or_404(project_id)
    video = proj.get("video")
    if not video or not os.path.exists(video["path"]):
        raise HTTPException(status_code=404, detail="Upload or link a raw video first.")
    try:
        scopes, _ = analyze_video_scopes(video["path"])
        grade, summary = auto_balance_grade_from_scopes(scopes)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Color scope analysis failed: {exc}")

    proj["colorScopes"] = scopes
    if payload.get("apply", True):
        # Preserve any loaded LUT if user kept one
        prev = sanitize_color_grade(proj.get("colorGrade"))
        if prev.get("lutPath"):
            grade["lutPath"] = prev["lutPath"]
            grade["lutName"] = prev["lutName"]
            grade["lutMix"] = prev["lutMix"]
        proj["colorGrade"] = grade
    saved = save_project(proj)
    return {"project": saved, "scopes": scopes, "grade": grade, "summary": summary}


@app.post("/api/projects/{project_id}/color/ai-grade")
async def api_color_ai_grade(project_id: str, payload: dict[str, Any] = Body(default={})) -> dict[str, Any]:
    proj = _load_or_404(project_id)
    try:
        res = await run_ai_color_grade(
            prompt=str(payload.get("prompt") or ""),
            proj=proj,
            provider=payload.get("provider"),
            model=payload.get("model"),
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    proj["colorScopes"] = res["scopes"]
    proj["colorGrade"] = res["grade"]
    saved = save_project(proj)
    return {**res, "project": saved}


@app.post("/api/projects/{project_id}/color/lut")
async def api_upload_lut(project_id: str, file: UploadFile = File(...)) -> dict[str, Any]:
    proj = _load_or_404(project_id)
    orig_name = Path(file.filename or "look.cube").name
    if Path(orig_name).suffix.lower() != ".cube":
        raise HTTPException(status_code=400, detail="Only Adobe / DaVinci .cube 3D LUT files are supported.")
    lut_dir = project_dir(project_id) / "luts"
    lut_dir.mkdir(parents=True, exist_ok=True)
    dest = lut_dir / f"lut_{uuid.uuid4().hex[:6]}.cube"
    data = await file.read()
    dest.write_bytes(data)
    if load_cube_lut(str(dest)) is None:
        dest.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Invalid or unsupported .cube 3D LUT file (expected LUT_3D_SIZE).")

    grade = sanitize_color_grade(proj.get("colorGrade"))
    grade["enabled"] = True
    grade["lutPath"] = str(dest)
    grade["lutName"] = orig_name
    grade["lutMix"] = 80.0
    proj["colorGrade"] = grade
    return save_project(proj)


# Serve built React frontend in production
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"
if FRONTEND_DIST.is_dir():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            return JSONResponse({"detail": "Not found"}, status_code=404)
        dist_root = FRONTEND_DIST.resolve()
        candidate = (dist_root / full_path).resolve()
        if full_path and candidate.is_relative_to(dist_root) and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(dist_root / "index.html")
