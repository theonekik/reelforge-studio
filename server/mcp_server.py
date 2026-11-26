"""Standalone MCP Server so Claude Desktop and Antigravity can control the Video Effects Studio."""
from __future__ import annotations
import json
import sys
import uuid
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from mcp.server.mcpserver import MCPServer

from engine.catalog import EFFECTS_BY_ID, EFFECTS_CATALOG, REEL_TEMPLATES
from server.project_store import (
    ensure_default_project,
    list_projects,
    load_project,
    save_project,
)
from server.render_manager import render_still_preview, start_export_job

mcp = MCPServer("video-effects-studio")


@mcp.tool()
def list_effects(category: str = "All") -> str:
    """List available video effects (54 total) with IDs, descriptions, and option keys."""
    items = [
        {
            "id": e["id"],
            "name": e["name"],
            "category": e["category"],
            "layer": e["layer"],
            "summary": e["summary"],
            "options": [o["key"] for o in e.get("options", [])],
        }
        for e in EFFECTS_CATALOG
        if category == "All" or e["category"].lower() == category.lower()
    ]
    return json.dumps(items, indent=2)


@mcp.tool()
def get_active_project() -> str:
    """Get the active Studio project metadata, video orientation/duration, word transcript, and timeline."""
    proj = ensure_default_project()
    return json.dumps(
        {
            "id": proj["id"],
            "name": proj["name"],
            "video": proj.get("video"),
            "timeline": proj.get("timeline", []),
            "transcriptCount": len(proj.get("transcript", [])),
            "transcriptPreview": proj.get("transcript", [])[:80],
            "exports": proj.get("exports", []),
        },
        indent=2,
    )


@mcp.tool()
def add_effect_to_timeline(
    fx: str,
    start: float,
    end: float,
    options_json: str = "{}",
    project_id: str = "",
) -> str:
    """Add an effect clip to the active project's timeline (syncs live to the Studio UI)."""
    if fx not in EFFECTS_BY_ID:
        return json.dumps({"error": f"Unknown effect '{fx}'. Call list_effects first."})
    proj = load_project(project_id) if project_id else ensure_default_project()
    meta = EFFECTS_BY_ID[fx]
    defaults = {o["key"]: o["default"] for o in meta.get("options", [])}
    custom = json.loads(options_json) if options_json else {}
    lane = 0 if meta["layer"] == "camera" else (1 if meta["layer"] == "grade" else 2)
    clip = {
        "id": f"fx_{uuid.uuid4().hex[:8]}",
        "fx": fx,
        "start": round(float(start), 2),
        "end": round(float(end), 2),
        "lane": lane,
        "options": {**defaults, **custom},
    }
    proj.setdefault("timeline", []).append(clip)
    save_project(proj)
    return json.dumps({"ok": True, "added": clip, "timelineCount": len(proj["timeline"])}, indent=2)


@mcp.tool()
def set_timeline(timeline_json: str, project_id: str = "") -> str:
    """Replace the active project's timeline with a JSON array of effect clips."""
    proj = load_project(project_id) if project_id else ensure_default_project()
    items = json.loads(timeline_json)
    if not isinstance(items, list):
        return json.dumps({"error": "timeline_json must be a JSON array"})
    cleaned = []
    for item in items:
        fx = item.get("fx")
        if fx not in EFFECTS_BY_ID:
            continue
        meta = EFFECTS_BY_ID[fx]
        defaults = {o["key"]: o["default"] for o in meta.get("options", [])}
        cleaned.append(
            {
                "id": item.get("id") or f"fx_{uuid.uuid4().hex[:8]}",
                "fx": fx,
                "start": round(float(item.get("start", 0.0)), 2),
                "end": round(float(item.get("end", 3.0)), 2),
                "lane": int(item.get("lane", 2)),
                "options": {**defaults, **(item.get("options") or {})},
            }
        )
    proj["timeline"] = cleaned
    save_project(proj)
    return json.dumps({"ok": True, "timelineCount": len(cleaned), "timeline": cleaned}, indent=2)


@mcp.tool()
def render_preview_frame(timestamp: float, project_id: str = "") -> str:
    """Render a fast still-frame PNG preview with all active effects at `timestamp` seconds."""
    proj = load_project(project_id) if project_id else ensure_default_project()
    info = render_still_preview(proj["id"], timestamp)
    return json.dumps(info, indent=2)


@mcp.tool()
def export_video(resolution: str = "1080p", project_id: str = "") -> str:
    """Start rendering the final video in 1080p or 4k resolution preserving its original layout (vertical or horizontal)."""
    proj = load_project(project_id) if project_id else ensure_default_project()
    job = start_export_job(proj["id"], resolution)
    return json.dumps(job, indent=2)


@mcp.tool()
def list_reel_templates() -> str:
    """List pre-built viral Instagram Reels / YouTube Shorts effect templates."""
    return json.dumps(REEL_TEMPLATES, indent=2)


@mcp.tool()
def list_studio_projects() -> str:
    """List all projects in the Video Effects Studio."""
    return json.dumps([{"id": p["id"], "name": p["name"], "video": p.get("video")} for p in list_projects()], indent=2)


if __name__ == "__main__":
    mcp.run()
