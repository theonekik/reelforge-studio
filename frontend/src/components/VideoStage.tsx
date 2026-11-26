import { useEffect, useRef, useState, type DragEvent, type PointerEvent, type RefObject } from "react";
import {
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  ImagePlus,
  Layers,
  Move,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Sparkles,
  Upload,
} from "lucide-react";
import type { ColorGradeConfig, EffectCatalogItem, JobStatus, PreviewInfo, StudioProject, TimelineClip } from "../types";

function buildLiveColorMatrix(g: ColorGradeConfig): { matrix: string; cssFilter: string; vignetteAmt: number } {
  const temp = g.temperature / 100;
  const tint = g.tint / 100;
  const wbR = 1 + 0.18 * temp + 0.08 * tint;
  const wbG = 1 - 0.14 * tint;
  const wbB = 1 - 0.20 * temp + 0.08 * tint;

  // Include Node 1 Log -> Rec.709 pedestal/gain approximation in 0ms live SVG preview
  const isLog = Boolean(g.logToRec709);
  const bPt = isLog ? Number(g.logBlackPoint ?? 0.16) : 0;
  const wPt = isLog ? Number(g.logWhitePoint ?? 0.84) : 1;
  const logSlope = isLog ? 1 / Math.max(0.25, wPt - bPt) : 1;
  const logOffset = isLog ? -bPt * logSlope : 0;

  const lift = logOffset + Math.max(-0.08, Math.min(0.12, g.blacks * 0.001 + g.shadows * 0.0007));
  const evGain = Math.pow(2, g.exposure * 0.85);
  const bright = Math.max(0.45, Math.min(2.2, evGain * (1 + g.whites * 0.0012 + g.highlights * 0.0006)));
  const logCon = isLog ? 1.15 : 1.0;
  const con = Math.max(0.45, Math.min(2.1, logCon * (1 + g.contrast * 0.0065)));
  const logSat = isLog ? Number(g.logChromaBoost ?? 1.68) * 0.92 : 1.0;
  const sat = Math.max(0, Math.min(2.6, logSat * (1 + g.saturation * 0.01 + g.vibrance * 0.0045)));
  const matrix = [
    (wbR * logSlope).toFixed(3), 0, 0, 0, lift.toFixed(3),
    0, (wbG * logSlope).toFixed(3), 0, 0, lift.toFixed(3),
    0, 0, (wbB * logSlope).toFixed(3), 0, lift.toFixed(3),
    0, 0, 0, 1, 0,
  ].join(" ");
  return {
    matrix,
    cssFilter: `url(#reelforge-live-grade) brightness(${bright.toFixed(3)}) contrast(${con.toFixed(3)}) saturate(${sat.toFixed(3)})`,
    vignetteAmt: Math.max(0, Math.min(1, g.vignette / 100)),
  };
}

interface VideoStageProps {
  project: StudioProject | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  currentTime: number;
  isPlaying: boolean;
  safeZones: boolean;
  showStillPreview: boolean;
  stillPreview: PreviewInfo | null;
  isRenderingPreview: boolean;
  previewJob: JobStatus | null;
  previewMode: "fx" | "raw";
  colorGrade: ColorGradeConfig;
  bypassColor: boolean;
  colorRenderPending: boolean;
  isUploading: boolean;
  activeClips: TimelineClip[];
  selectedClip: TimelineClip | null;
  effectsById: Record<string, EffectCatalogItem>;
  onTogglePlay: () => void;
  onSeek: (t: number) => void;
  onUploadFile: (file: File) => void;
  onImportPath: (path: string) => void;
  onDropEffect: (fxId: string) => void;
  onRenderCheckFrame: () => void;
  onToggleStillPreview: () => void;
  onTogglePreviewMode: () => void;
  onUploadMediaPack: (files: File[]) => void;
  onUpdateClipOptions: (clipId: string, patch: Record<string, string | number>, commit: boolean) => void;
  onTimeSync: (t: number) => void;
  onPlayingSync: (playing: boolean) => void;
}

export function VideoStage({
  project,
  videoRef,
  currentTime,
  isPlaying,
  safeZones,
  showStillPreview,
  stillPreview,
  isRenderingPreview,
  previewJob,
  previewMode,
  colorGrade,
  bypassColor,
  colorRenderPending,
  isUploading,
  activeClips,
  selectedClip,
  effectsById,
  onTogglePlay,
  onSeek,
  onUploadFile,
  onImportPath,
  onDropEffect,
  onRenderCheckFrame,
  onToggleStillPreview,
  onTogglePreviewMode,
  onUploadMediaPack,
  onUpdateClipOptions,
  onTimeSync,
  onPlayingSync,
}: VideoStageProps) {
  const [dragOver, setDragOver] = useState(false);
  const [localPath, setLocalPath] = useState("");
  const [videoError, setVideoError] = useState<string | null>(null);
  const [snapGuides, setSnapGuides] = useState<{ x: boolean; y: boolean }>({ x: false, y: false });
  const frameBoxRef = useRef<HTMLDivElement | null>(null);
  const draggingOverlayRef = useRef(false);
  const video = project?.video;

  const hasLiveFxVideo = Boolean(
    project?.livePreview?.url &&
      ((project?.timeline?.length || 0) > 0 ||
        (project?.captionStyle && project.captionStyle !== "none") ||
        Boolean(project?.colorGrade?.enabled))
  );
  // Show ungraded raw stream with 0ms live SVG/CSS grade whenever bypassing, in raw mode, or while a color edit is still rendering on backend
  const useLiveCssGrade = Boolean(
    video &&
      colorGrade.enabled &&
      !bypassColor &&
      (previewMode === "raw" || !hasLiveFxVideo || colorRenderPending)
  );
  const liveColor = useLiveCssGrade ? buildLiveColorMatrix(colorGrade) : null;
  const activeVideoSrc = video
    ? !bypassColor && !colorRenderPending && previewMode === "fx" && hasLiveFxVideo
      ? project!.livePreview!.url
      : video.url
    : "";

  const resumeStateRef = useRef<{ time: number; wasPlaying: boolean; pending: boolean }>({
    time: 0,
    wasPlaying: false,
    pending: false,
  });
  const prevSrcRef = useRef<string>("");
  const prevProjectIdRef = useRef<string | undefined>(undefined);
  const latestTimeRef = useRef<number>(currentTime);
  const latestPlayingRef = useRef<boolean>(isPlaying);
  latestTimeRef.current = currentTime;
  latestPlayingRef.current = isPlaying;

  // Imperatively swap <video>.src without remounting the element so playback time & state are never lost
  useEffect(() => {
    const v = videoRef.current;
    const projChanged = prevProjectIdRef.current !== project?.id;
    prevProjectIdRef.current = project?.id;

    if (!v || !activeVideoSrc) {
      prevSrcRef.current = "";
      resumeStateRef.current = { time: 0, wasPlaying: false, pending: false };
      if (v && v.hasAttribute("src")) {
        v.removeAttribute("src");
        v.load();
      }
      return;
    }
    if (prevSrcRef.current === activeVideoSrc) return;
    const isSwap = !projChanged && Boolean(prevSrcRef.current);
    prevSrcRef.current = activeVideoSrc;
    setVideoError(null);
    if (isSwap) {
      resumeStateRef.current = {
        time: v.currentTime > 0 ? v.currentTime : latestTimeRef.current,
        wasPlaying: !v.paused || latestPlayingRef.current,
        pending: true,
      };
    } else {
      resumeStateRef.current = { time: 0, wasPlaying: false, pending: false };
    }
    v.src = activeVideoSrc;
    v.load();
  }, [activeVideoSrc, project?.id, videoRef]);

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!dragOver) setDragOver(true);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const fxId = (
      e.dataTransfer.getData("application/x-fx-id") ||
      e.dataTransfer.getData("text/plain") ||
      (window as unknown as { __reelforgeDragFx?: string }).__reelforgeDragFx ||
      ""
    ).trim();
    (window as unknown as { __reelforgeDragFx?: string }).__reelforgeDragFx = undefined;
    if (fxId && effectsById[fxId] && video) {
      onDropEffect(fxId);
      return;
    }
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onUploadFile(file);
    }
  };

  // Direct on-canvas WYSIWYG position handle when selected clip has x/y/label_x options
  const selectedIsVisible =
    selectedClip && currentTime >= selectedClip.start && currentTime <= selectedClip.end;
  const selMeta = selectedClip ? effectsById[selectedClip.fx] : null;
  const optKeys = new Set((selMeta?.options || []).map((o) => o.key));
  const supportsX = optKeys.has("x") || optKeys.has("label_x");
  const supportsY = optKeys.has("y");
  const showCanvasHandle = Boolean(selectedIsVisible && (supportsX || supportsY));

  const posX = supportsX
    ? Number(selectedClip?.options?.[optKeys.has("label_x") ? "label_x" : "x"] ?? 0.5)
    : 0.5;
  const posY = supportsY ? Number(selectedClip?.options?.y ?? 0.65) : 0.45;

  const updateCanvasPos = (e: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const box = frameBoxRef.current;
    if (!box || !selectedClip) return;
    const rect = box.getBoundingClientRect();
    let nx = Math.max(0.1, Math.min(0.9, (e.clientX - rect.left) / Math.max(1, rect.width)));
    let ny = Math.max(0.1, Math.min(0.9, (e.clientY - rect.top) / Math.max(1, rect.height)));
    const snapX = Math.abs(nx - 0.5) < 0.03;
    const snapY = Math.abs(ny - 0.5) < 0.03;
    if (snapX) nx = 0.5;
    if (snapY) ny = 0.5;
    setSnapGuides({ x: snapX, y: snapY });

    const patch: Record<string, string | number> = {};
    if (optKeys.has("x")) patch.x = Number(nx.toFixed(2));
    if (optKeys.has("label_x")) patch.label_x = Number(nx.toFixed(2));
    if (optKeys.has("y")) patch.y = Number(ny.toFixed(2));
    onUpdateClipOptions(selectedClip.id, patch, commit);
  };

  const isRenderingLive = previewJob?.status === "running" || previewJob?.status === "queued";

  return (
    <section className="stage-wrap" aria-label="Video Preview Stage">
      <div
        className={`stage-viewport ${dragOver ? "drag-over" : ""}`}
        onDragOver={handleDragOver}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        {!video ? (
          <div className="upload-hero">
            <div
              style={{
                width: 56,
                height: 56,
                borderRadius: 14,
                background: "var(--accent-soft)",
                display: "grid",
                placeItems: "center",
                color: "var(--accent)",
              }}
            >
              <Film size={28} aria-hidden="true" />
            </div>
            <h2 style={{ margin: 0, fontSize: 18 }}>Drop your raw footage video here</h2>
            <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: 13 }}>
              Supports vertical (9:16 Reels / Shorts) and horizontal (16:9) MP4, MOV, or WebM.
              Your original orientation is automatically preserved on 1080p &amp; 4K export.
            </p>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
              <label className="btn btn-primary" style={{ cursor: "pointer" }}>
                <Upload size={15} aria-hidden="true" />
                {isUploading ? "Analyzing Footage..." : "Choose Video File"}
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/x-m4v,.mp4,.mov,.m4v,.webm"
                  style={{ display: "none" }}
                  disabled={isUploading}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) {
                      setVideoError(null);
                      onUploadFile(f);
                    }
                  }}
                />
              </label>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (localPath.trim()) onImportPath(localPath.trim());
              }}
              style={{ display: "flex", gap: 6, width: "100%", marginTop: 4 }}
            >
              <label htmlFor="local-video-path" className="visually-hidden">
                Or import local Mac file path
              </label>
              <input
                id="local-video-path"
                type="text"
                placeholder="Or paste local path: ~/Movies/raw_reel.mov"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                style={{ flex: 1 }}
              />
              <button type="submit" className="btn" disabled={isUploading || !localPath.trim()}>
                <FolderOpen size={14} aria-hidden="true" />
                Link
              </button>
            </form>
          </div>
        ) : (
          <div ref={frameBoxRef} className="video-frame-box">
            {liveColor && (
              <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
                <defs>
                  <filter id="reelforge-live-grade" colorInterpolationFilters="sRGB">
                    <feColorMatrix type="matrix" values={liveColor.matrix} />
                  </filter>
                </defs>
              </svg>
            )}
            <video
              ref={videoRef}
              playsInline
              preload="auto"
              style={{
                display: showStillPreview && stillPreview ? "none" : "block",
                filter: liveColor ? liveColor.cssFilter : undefined,
              }}
              onClick={onTogglePlay}
              onTimeUpdate={(e) => onTimeSync(e.currentTarget.currentTime)}
              onPlay={() => onPlayingSync(true)}
              onPause={() => onPlayingSync(false)}
              onEnded={() => onPlayingSync(false)}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                const { time, wasPlaying, pending } = resumeStateRef.current;
                if (pending) {
                  resumeStateRef.current.pending = false;
                  if (time > 0 && time < v.duration) {
                    v.currentTime = time;
                  }
                  if (wasPlaying) {
                    v.play().catch(() => {});
                  }
                }
              }}
              onLoadedData={() => setVideoError(null)}
              onError={() => setVideoError("Could not decode video stream in browser.")}
            />
            {videoError && !showStillPreview && (
              <div
                role="alert"
                style={{
                  position: "absolute",
                  inset: 12,
                  display: "grid",
                  placeItems: "center",
                  background: "rgba(12, 13, 16, 0.85)",
                  color: "var(--danger)",
                  padding: 12,
                  borderRadius: 8,
                  textAlign: "center",
                }}
              >
                {videoError}
              </div>
            )}
            {liveColor && liveColor.vignetteAmt > 0.01 && !showStillPreview && (
              <div
                aria-hidden="true"
                style={{
                  position: "absolute",
                  inset: 0,
                  pointerEvents: "none",
                  background: `radial-gradient(ellipse at center, transparent 48%, rgba(0, 0, 0, ${(liveColor.vignetteAmt * 0.58).toFixed(3)}) 100%)`,
                }}
              />
            )}
            {showStillPreview && stillPreview && (
              <img
                className="preview-still"
                src={stillPreview.url}
                alt={`Rendered effects check frame at ${stillPreview.timestamp}s`}
              />
            )}

            {/* Center alignment snap guides during canvas drag */}
            {snapGuides.x && (
              <div
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: "50%",
                  width: 1,
                  background: "rgba(56, 189, 248, 0.85)",
                  pointerEvents: "none",
                }}
              />
            )}
            {snapGuides.y && (
              <div
                aria-hidden="true"
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: "50%",
                  height: 1,
                  background: "rgba(56, 189, 248, 0.85)",
                  pointerEvents: "none",
                }}
              />
            )}

            {/* Direct On-Canvas WYSIWYG Drag Handle for positional effects */}
            {showCanvasHandle && selectedClip && (
              <div
                className="canvas-drag-reticle"
                style={{ left: `${posX * 100}%`, top: `${posY * 100}%` }}
                title={`Drag to move ${selMeta?.name || selectedClip.fx} position on frame`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  draggingOverlayRef.current = true;
                  updateCanvasPos(e, false);
                }}
                onPointerMove={(e) => {
                  if (!draggingOverlayRef.current) return;
                  updateCanvasPos(e, false);
                }}
                onPointerUp={(e) => {
                  if (!draggingOverlayRef.current) return;
                  draggingOverlayRef.current = false;
                  setSnapGuides({ x: false, y: false });
                  e.currentTarget.releasePointerCapture(e.pointerId);
                  updateCanvasPos(e, true);
                }}
              >
                <Move size={13} aria-hidden="true" />
                <span>{selMeta?.name}</span>
              </div>
            )}

            {isRenderingLive && (
              <div
                aria-hidden="true"
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: 0,
                  height: 4,
                  background: "rgba(255,255,255,0.12)",
                  pointerEvents: "none",
                  zIndex: 15,
                }}
              >
                <div
                  style={{
                    height: "100%",
                    width: `${Math.max(5, previewJob?.progress ?? 10)}%`,
                    background: "linear-gradient(90deg, var(--warning), var(--accent))",
                    transition: "width 0.25s ease",
                  }}
                />
              </div>
            )}

            {/* Instagram Reels / YouTube Shorts Safe Zone Overlay */}
            {safeZones && (
              <div className="safe-zone-overlay" aria-hidden="true">
                <div className="safe-zone-top">TOP UI SAFE MARGIN</div>
                <div className="safe-zone-right">
                  <div className="safe-zone-icon" />
                  <div className="safe-zone-icon" />
                  <div className="safe-zone-icon" />
                </div>
                <div className="safe-zone-bottom">REELS / SHORTS CAPTION &amp; AUDIO ZONE</div>
              </div>
            )}
          </div>
        )}
        {video && activeClips.length > 0 && (
          <div className="active-fx-hud">
            {activeClips.map((c) => {
              const meta = effectsById[c.fx];
              return (
                <span
                  key={c.id}
                  className="pill"
                  style={{
                    background: "rgba(12, 13, 16, 0.86)",
                    borderColor: meta?.accent || "var(--accent)",
                    color: "#fff",
                  }}
                >
                  <span className="fx-dot" style={{ background: meta?.accent || "var(--accent)" }} />
                  {meta?.name || c.fx}
                </span>
              );
            })}
          </div>
        )}
        {video && (
          <div
            style={{
              position: "absolute",
              top: 10,
              right: 10,
              display: "flex",
              gap: 6,
              pointerEvents: "none",
              zIndex: 8,
            }}
          >
            {isRenderingLive ? (
              <span
                className="pill"
                style={{
                  background: "rgba(12, 13, 16, 0.90)",
                  borderColor: "var(--warning)",
                  color: "var(--warning)",
                }}
              >
                {previewJob?.phase || `Rendering FX Preview... ${previewJob?.progress ?? 0}%`}
              </span>
            ) : hasLiveFxVideo && previewMode === "fx" ? (
              <span
                className="pill"
                style={{
                  background: "rgba(12, 13, 16, 0.84)",
                  borderColor: "var(--success)",
                  color: "var(--success)",
                }}
              >
                FX Ready ({project?.timeline?.length || 0})
              </span>
            ) : null}
          </div>
        )}
      </div>

      {video && (
        <div className="stage-controls">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onSeek(Math.max(0, currentTime - 1))}
              title="Back 1s"
              aria-label="Back 1 second"
            >
              <SkipBack size={14} aria-hidden="true" />
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={onTogglePlay} title="Play / Pause (Space)">
              {isPlaying ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
              {isPlaying ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onSeek(Math.min(video.duration, currentTime + 1))}
              title="Forward 1s"
              aria-label="Forward 1 second"
            >
              <SkipForward size={14} aria-hidden="true" />
            </button>
            <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 12, color: "var(--text-secondary)", marginLeft: 4 }}>
              {currentTime.toFixed(2)}s / {video.duration.toFixed(2)}s
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {hasLiveFxVideo && (
              <button
                type="button"
                className={`btn btn-sm ${previewMode === "fx" ? "btn-active" : ""}`}
                aria-pressed={previewMode === "fx"}
                onClick={onTogglePreviewMode}
                title="Switch between FX-rendered preview video and original raw footage"
              >
                <Layers size={13} aria-hidden="true" />
                {previewMode === "fx" ? "FX Preview" : "Raw Footage"}
              </button>
            )}

            <button
              type="button"
              className="btn btn-sm"
              onClick={onRenderCheckFrame}
              disabled={isRenderingPreview}
              title="Render a high-res single still frame at the playhead (P)"
            >
              <Sparkles size={13} aria-hidden="true" />
              {isRenderingPreview ? "Rendering Frame..." : "Check Frame"}
            </button>

            {stillPreview && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={onToggleStillPreview}
                aria-pressed={showStillPreview}
              >
                {showStillPreview ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                {showStillPreview ? "Back to Video" : "Show Still"}
              </button>
            )}

            <label className="btn btn-sm" style={{ cursor: "pointer" }} title="Upload reel covers / B-roll screenshots">
              <ImagePlus size={13} aria-hidden="true" />
              Media ({project?.mediaPacks.length || 0})
              <input
                type="file"
                multiple
                accept="image/*,video/mp4,video/quicktime"
                style={{ display: "none" }}
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  e.target.value = "";
                  if (files.length) onUploadMediaPack(files);
                }}
              />
            </label>

            <label className="btn btn-sm" style={{ cursor: "pointer" }} title="Replace raw video footage">
              <Upload size={13} aria-hidden="true" />
              {isUploading ? "Uploading..." : "Replace Video"}
              <input
                type="file"
                accept="video/mp4,video/quicktime,video/webm,video/x-m4v,.mp4,.mov,.m4v,.webm"
                style={{ display: "none" }}
                disabled={isUploading}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) {
                    setVideoError(null);
                    onUploadFile(f);
                  }
                }}
              />
            </label>
          </div>
        </div>
      )}
    </section>
  );
}
