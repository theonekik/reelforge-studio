# ReelForge Studio

A local video editor for Mac and the browser, built on the 54 effects from [Vibha-Ramprakash/claude-video-effects](https://github.com/Vibha-Ramprakash/claude-video-effects). I made it for putting together Instagram Reels, YouTube Shorts, and horizontal cuts quickly without having to script keyframes by hand.

![ReelForge Studio App Preview](docs/app-preview.jpg)

## What it does

Everything runs locally on your machine using Python, OpenCV, MediaPipe, and FFmpeg:

- **Footage and projects:** Drop in or link local `.mp4`, `.mov`, `.m4v`, `.webm`, or `.mkv` clips (vertical `9:16` or horizontal `16:9`). For 10-bit or HEVC files that browsers struggle to scrub, the backend builds a lightweight H.264 proxy while keeping the full-resolution source for export. You can create, switch, and delete projects from the top bar.
- **Timeline and 54 effects:** Drag effects onto Camera, Grade, or Overlays tracks, drag the ends of a clip to trim or extend it, nudge with arrow keys, or search everything with `Cmd+K`. Face tracking runs through YuNet and person cutouts use MediaPipe Selfie Segmenter, so text and card stacks sit cleanly behind you.
- **Captions, SFX, and silence cuts:** Word timestamps come from `faster-whisper` (decoded straight from FFmpeg PCM so Python 3.14 works without PyAV issues). You can burn in `pop-word`, `highlight-pill`, or `clean-sub` captions, mix transition sound effects at effect boundaries, and jump-cut long dead-air pauses.
- **1080p and 4K export:** Keeps your original orientation (`1080x1920` / `2160x3840` for vertical, `1920x1080` / `3840x2160` for horizontal), encodes via Apple VideoToolbox (`h264_videotoolbox`) on macOS or `libx264`, streams progress over SSE, lets you cancel mid-render, and reveals finished MP4s in Finder.

## Color grading

The Color tab runs a 32-bit float pipeline between camera transforms and text/caption overlays, so your titles and captions stay clean white instead of picking up the grade.

- **Log to Rec.709 conversion:** Detects flat 10-bit/BT.2020 Log footage (Apple Log, S-Log, C-Log) from color metadata and pixel percentiles, stretches the black floor and highlight shoulder through an S-curve, and recovers muted Log color before applying creative dials.
- **Scope Auto-Balance and Vision AI:** Auto Balance measures exposure, white balance shifts (in LAB space), highlight clipping, and skin luminance across sample frames offline. AI Grade sends a 6-frame contact sheet alongside those numbers to whichever vision model you have connected.
- **LUTs and skin protection:** Import `.cube` 3D LUTs, tweak exposure/temp/tint/wheels/halation/vignette with instant SVG filter previews while dragging sliders, and keep faces natural using MediaPipe + YCrCb skin masking.

## AI models and MCP

Under **Model Connector**, you can plug in Anthropic, Google Gemini, OpenAI, OpenRouter, NVIDIA NIM, local Ollama, or any OpenAI-compatible server, or stick with the offline rule-based planner. API keys are stored in macOS Keychain on macOS.

If you use Claude Desktop or Antigravity, the project includes an MCP server (`server/mcp_server.py`) so an agent can inspect your transcript, place effects on spoken words, render check frames, and start exports while the UI updates live.

Open **Model Connector -> Claude Desktop / Antigravity MCP** in the app to copy your local path config, or adapt this snippet for `~/Library/Application Support/Claude/claude_desktop_config.json`:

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

You need Python 3.11+ (tested on 3.14), `ffmpeg`/`ffprobe` (`brew install ffmpeg` on Mac), and Node.js 20+ for building the React UI on first launch. Xcode Command Line Tools are only needed if you want to compile the macOS window wrapper.

```bash
git clone https://github.com/theonekik/reelforge-studio.git
cd reelforge-studio
chmod +x start.sh
./start.sh
```

`start.sh` creates `.venv`, installs Python dependencies from `requirements.txt`, builds `frontend/dist` if it isn't built yet, and opens `http://127.0.0.1:8765`. You can override `REELFORGE_HOST`, `REELFORGE_PORT`, `REELFORGE_CORS_ORIGINS`, or `WHISPER_MODEL` via environment variables.

### Mac desktop wrapper (optional)

Once `./start.sh` has set up `.venv` and built the frontend, you can wrap the UI in a native Swift `WKWebView` app (`ReelForge Studio.app`):

```bash
chmod +x macos/build_mac_app.sh
./macos/build_mac_app.sh
open "ReelForge Studio.app"
```

## Adding your own effects

The UI library, `Cmd+K` search, parameter sliders, AI prompt schema, and MCP tools all read from `engine/catalog.py`, so adding an effect only touches Python:

1. Write an `@effect('your-id', 'short description')` function in [`engine/fx.py`](engine/fx.py) (add its ID to `CARD_FX` if it uses cover stacks, or `camera_fx_ids` if it warps the frame before color grading).
2. Register the effect and its `opt(...)` controls inside `EFFECTS_CATALOG` in [`engine/catalog.py`](engine/catalog.py).
3. Optionally assign a default sound cue in [`engine/sfx_captions.py`](engine/sfx_captions.py).
4. Generate its preview thumbnail and restart the server:

```bash
.venv/bin/python -c "import sys; sys.path.insert(0, '.'); from engine.thumbnails import generate_all_thumbnails; generate_all_thumbnails(force=False)"
```

## Tests

The test suite uses temporary directories and never touches `workspace_data/` or your Keychain:

```bash
.venv/bin/python -m unittest discover -s tests -v
```

## Credits and licenses

Built on the visual effects, bundled fonts, and model files from [Vibha-Ramprakash/claude-video-effects](https://github.com/Vibha-Ramprakash/claude-video-effects) (MIT License). Check [`LICENSE`](LICENSE), [`engine/models/NOTICE.md`](engine/models/NOTICE.md), and [`engine/fonts/`](engine/fonts/) for third-party model and font licenses.
