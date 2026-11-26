# ReelForge Studio

ReelForge Studio is a local video editor for Mac and web browsers. It wraps the 54 effects from [Vibha-Ramprakash/claude-video-effects](https://github.com/Vibha-Ramprakash/claude-video-effects). You can use it to edit Instagram Reels, YouTube Shorts, and horizontal videos without manual keyframes.

![ReelForge Studio App Preview](docs/app-preview.jpg)

## What it does

The backend runs on your computer with Python, OpenCV, MediaPipe, and FFmpeg.

- **Footage and projects:** Add or link local `.mp4`, `.mov`, `.m4v`, `.webm`, or `.mkv` files (`9:16` vertical or `16:9` horizontal). The backend creates an H.264 proxy for 10-bit or HEVC clips so browsers scrub smoothly. Full-resolution source files remain untouched for final export. Create, switch, and delete projects from the top bar.
- **Timeline and 54 effects:** Drag effects onto the Camera, Grade, or Overlays tracks. Drag clip edges to trim or extend timing, nudge clips with arrow keys, or press `Cmd+K` to search. YuNet tracks faces and MediaPipe Selfie Segmenter separates you from the background. Text and media cards then render behind you.
- **Captions, SFX, and silence cuts:** Word timestamps come from `faster-whisper` over FFmpeg PCM audio, which avoids PyAV errors on Python 3.14. Render `pop-word`, `highlight-pill`, or `clean-sub` captions into frames, mix entry sound effects, and cut silent pauses.
- **1080p and 4K export:** Exports keep your original video orientation (`1080x1920` or `2160x3840` vertical, `1920x1080` or `3840x2160` horizontal). FFmpeg encodes video through `h264_videotoolbox` on macOS or `libx264` elsewhere. Progress streams over SSE, and you can cancel a running render or reveal finished MP4 files in Finder.

## Color grading

The Color tab applies 32-bit float math after camera transforms and before text or caption overlays. Titles and captions stay pure white instead of taking the color tint.

- **Log to Rec.709 conversion:** The analyzer detects flat 10-bit or BT.2020 Log clips (`Apple Log`, `S-Log`, `C-Log`) from stream metadata and pixel percentiles. It expands black and white points through a smooth S-curve and restores muted Log colors before primary dials run.
- **Scope Auto-Balance and Vision AI:** Auto Balance measures exposure, LAB color casts, highlight clipping, and skin brightness across sample frames offline. AI Grade sends a 6-frame contact sheet and those scope numbers to the vision model you connect.
- **LUTs and skin protection:** Import `.cube` 3D LUT files and adjust Exposure, Temperature, Tint, color wheels, halation, and vignette. Browser SVG filters preview changes at once while you drag sliders. MediaPipe masks and YCrCb skin detection keep faces natural.

## AI models and MCP

In **Model Connector**, connect Anthropic, Google Gemini, OpenAI, OpenRouter, NVIDIA NIM, local Ollama, or another OpenAI-compatible endpoint. You can also use the offline rule planner with no API key. On macOS, the server stores API keys in macOS Keychain.

The project includes an MCP server (`server/mcp_server.py`) for Claude Desktop and Antigravity. An agent can read your word transcript, place effects on spoken words, render check frames, and start exports. The Studio UI reflects timeline edits live.

Open **Model Connector -> Claude Desktop / Antigravity MCP** in the app to copy your config snippet. You can also adapt this JSON for `~/Library/Application Support/Claude/claude_desktop_config.json`:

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

## Setup

Install Python 3.11+ (tested on 3.14), `ffmpeg` with `ffprobe` (`brew install ffmpeg` on Mac), and Node.js 20+. You need Xcode Command Line Tools only if you compile the native macOS wrapper.

```bash
git clone https://github.com/theonekik/reelforge-studio.git
cd reelforge-studio
chmod +x start.sh
./start.sh
```

The `start.sh` script creates `.venv`, installs packages from `requirements.txt`, builds `frontend/dist` on first run, and opens `http://127.0.0.1:8765`. Override `REELFORGE_HOST`, `REELFORGE_PORT`, `REELFORGE_CORS_ORIGINS`, or `WHISPER_MODEL` with environment variables.

### Mac desktop wrapper (optional)

After `./start.sh` creates `.venv` and builds `frontend/dist`, compile the Swift `WKWebView` app (`ReelForge Studio.app`):

```bash
chmod +x macos/build_mac_app.sh
./macos/build_mac_app.sh
open "ReelForge Studio.app"
```

## Adding your own effects

The UI library, `Cmd+K` search, parameter sliders, AI prompt schema, and MCP tools read directly from `engine/catalog.py`.

1. Write an `@effect('your-id', 'short description')` function in [`engine/fx.py`](engine/fx.py). Add its ID to `CARD_FX` if it reads cover images, or to `camera_fx_ids` if it moves the camera before color grading.
2. Add metadata and `opt(...)` fields to `EFFECTS_CATALOG` in [`engine/catalog.py`](engine/catalog.py).
3. Optionally assign a default sound cue in [`engine/sfx_captions.py`](engine/sfx_captions.py).
4. Generate thumbnails and restart the server:

```bash
.venv/bin/python -c "import sys; sys.path.insert(0, '.'); from engine.thumbnails import generate_all_thumbnails; generate_all_thumbnails(force=False)"
```

## Tests

The test suite runs inside temporary folders and never modifies `workspace_data/` or your Keychain:

```bash
.venv/bin/python -m unittest discover -s tests -v
```

## Credits and licenses

Visual effects, bundled fonts, and core vision models come from [Vibha-Ramprakash/claude-video-effects](https://github.com/Vibha-Ramprakash/claude-video-effects) (MIT License). Read [`LICENSE`](LICENSE), [`engine/models/NOTICE.md`](engine/models/NOTICE.md), and [`engine/fonts/`](engine/fonts/) for third-party model and font licenses.
