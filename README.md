# ReelForge Studio — AI Video Effects & Color Grading System

A Mac & Web Video Studio built around the 54-effect engine from [`Vibha-Ramprakash/claude-video-effects`](https://github.com/Vibha-Ramprakash/claude-video-effects), extended with a 32-bit float Color Lab (automatic Log → Rec.709 CST, `.cube` 3D LUTs, Vision AI grading), Whisper captions, procedural SFX, silence jump-cutting, and Claude Desktop / Antigravity MCP integration—optimized for **Instagram Reels, YouTube Shorts, and TikTok**.

![ReelForge Studio App Preview](docs/app-preview.jpg)

## Key Features

- **Raw Footage Ingestion & Project Management**: Upload or link local vertical (`9:16`) or horizontal (`16:9`) footage (`.mp4`, `.mov`, `.m4v`, `.webm`, `.mkv`). Generates browser playback proxies for 10-bit/HEVC clips, extracts audio waveform peaks, and preserves original orientation on export. Create, switch, or delete projects from the top bar.
- **54 Effects + Viral Reels Presets**: All effects (`Camera & Framing`, `Color & Lighting`, `Typography & Callouts`, `Reels & Media Stacks`, `Social, UI & Data`) rendered with YuNet face tracking + MediaPipe person segmentation.
- **Drag-and-Drop Multi-Lane Timeline**: Drag effects onto `Camera`, `Grade`, or `Overlays` lanes, extend/trim handles directly on the timeline, nudge clips with arrow keys, undo/redo (`⌘Z` / `⌘⇧Z`), or search via `⌘K`.
- **Pro AI Color Lab (`Color` Tab)**:
  - **Automatic Log → Rec.709 CST**: Detects 10-bit/BT.2020 flat Log footage (`Apple Log`, `S-Log`, `C-Log`) and expands tone + perceptual gamut with skin-safe chroma before primary grading.
  - **Scope Telemetry & Vision AI Grading**: **Auto Balance** measures luminance, clipping, LAB color casts, and skin brightness offline; **AI Grade** sends a 6-frame contact sheet + scopes to your connected Vision model.
  - **`.cube` 3D LUTs, Skin Protection & 0 ms Preview**: Import DaVinci/Adobe `.cube` LUTs, preserve faces with MediaPipe + YCrCb `Skin Tone Protection`, and preview adjustments live before rendering.
- **AI Director + Multi-Provider Model Connector**: Connect **Anthropic (Claude)**, **Google Gemini**, **OpenAI**, **OpenRouter**, **NVIDIA NIM**, **Ollama**, any custom OpenAI-compatible endpoint, or the offline **Smart Local Planner**. API keys are stored in **macOS Keychain** when running on macOS.
- **Speech Captions, Auto-SFX & Silence Jump-Cut**: Extract word-level timestamps (`faster-whisper` via FFmpeg PCM decode), render word-synced captions (`pop-word`, `highlight-pill`, `clean-sub`), mix transition SFX, and trim silent pauses (`Cut Dead Air`).
- **1080p & 4K Hardware-Accelerated Export**: Renders MP4s with VideoToolbox (`h264_videotoolbox` on macOS) or `libx264`, live SSE progress, cancel support, and Finder reveal.
- **MCP Server**: Control timelines, previews, and exports directly from **Claude Desktop** or **Antigravity** via `server/mcp_server.py`.

## Prerequisites

- **Python 3.11+** (tested on Python 3.14)
- **FFmpeg & FFprobe** (`brew install ffmpeg` on macOS)
- **Node.js 20+ & npm** (for building the React frontend on first run)
- **Xcode Command Line Tools** *(optional, only if building the native macOS wrapper)*

## Quick Start

```bash
git clone https://github.com/theonekik/reelforge-studio.git
cd reelforge-studio
chmod +x start.sh
./start.sh
```

`start.sh` automatically creates `.venv`, installs `requirements.txt`, builds `frontend/dist` on first run, and opens **`http://127.0.0.1:8765`**.

*(Environment overrides: `REELFORGE_HOST`, `REELFORGE_PORT`, `REELFORGE_CORS_ORIGINS`, `WHISPER_MODEL`.)*

### Optional: Native macOS Desktop App (`ReelForge Studio.app`)

After `./start.sh` sets up `.venv` and builds `frontend/dist`, compile the local `WKWebView` app wrapper:

```bash
chmod +x macos/build_mac_app.sh
./macos/build_mac_app.sh
open "ReelForge Studio.app"
```

## Claude Desktop / Antigravity MCP Setup

Open **Model Connector → Claude Desktop / Antigravity MCP** inside the Studio UI to copy your generated config snippet, or add:

```json
{
  "mcpServers": {
    "video-effects-studio": {
      "command": "/path/to/reelforge-studio/.venv/bin/python",
      "args": ["/path/to/reelforge-studio/server/mcp_server.py"]
    }
  }
}
```

## Adding New Effects

1. Add `@effect('your-id', 'description')` to [`engine/fx.py`](engine/fx.py) (`CARD_FX` if it uses image stacks, `camera_fx_ids` if it warps the camera).
2. Add its metadata & `opt(...)` schema to `EFFECTS_CATALOG` in [`engine/catalog.py`](engine/catalog.py).
3. *(Optional)* Map its default sound effect in [`engine/sfx_captions.py`](engine/sfx_captions.py).
4. Regenerate thumbnails and restart the server:
   ```bash
   .venv/bin/python -c "import sys; sys.path.insert(0, '.'); from engine.thumbnails import generate_all_thumbnails; generate_all_thumbnails(force=False)"
   ```

## Running Tests

```bash
.venv/bin/python -m unittest discover -s tests -v
```

## Credits & Licenses

- Visual effects engine, bundled fonts, and core vision model notices are based on [`Vibha-Ramprakash/claude-video-effects`](https://github.com/Vibha-Ramprakash/claude-video-effects) (MIT License).
- See [`LICENSE`](LICENSE), [`engine/models/NOTICE.md`](engine/models/NOTICE.md), and [`engine/fonts/`](engine/fonts/) for third-party model and font licenses.
