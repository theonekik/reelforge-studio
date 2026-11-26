import { useRef, useState, type DragEvent, type PointerEvent } from "react";
import {
  Captions,
  Eye,
  EyeOff,
  Lock,
  Mic,
  RotateCcw,
  Scissors,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { CaptionStyle, EffectCatalogItem, StudioProject, TimelineClip } from "../types";

interface TimelineProps {
  project: StudioProject | null;
  currentTime: number;
  selectedClipId: string | null;
  effectsById: Record<string, EffectCatalogItem>;
  isTranscribing: boolean;
  isTrimmingSilence: boolean;
  onSeek: (t: number) => void;
  onSelectClip: (id: string | null) => void;
  onDropNewEffect: (fxId: string, start: number, lane: number) => void;
  onUpdateClips: (next: TimelineClip[], commit?: boolean, undoBase?: TimelineClip[]) => void;
  onDeleteClip: (clipId: string) => void;
  onDeleteSelected: () => void;
  onTranscribe: () => void;
  onTrimSilence: () => void;
  onRestoreOriginal: () => void;
  onToggleLaneHidden: (laneId: number) => void;
  onToggleLaneLocked: (laneId: number) => void;
  onChangeCaptionStyle: (style: CaptionStyle) => void;
  onToggleSfx: () => void;
}

const LANES = [
  { id: 0, label: "Camera" },
  { id: 1, label: "Grade" },
  { id: 2, label: "Overlays" },
];

const CAPTION_CYCLE: CaptionStyle[] = ["none", "pop-word", "highlight-pill", "clean-sub"];

interface DragSession {
  clipId: string;
  mode: "move" | "trim-start" | "trim-end";
  startX: number;
  origStart: number;
  origEnd: number;
  moved: boolean;
  baseClips: TimelineClip[];
  latestClips: TimelineClip[];
}

export function Timeline({
  project,
  currentTime,
  selectedClipId,
  effectsById,
  isTranscribing,
  isTrimmingSilence,
  onSeek,
  onSelectClip,
  onDropNewEffect,
  onUpdateClips,
  onDeleteClip,
  onDeleteSelected,
  onTranscribe,
  onTrimSilence,
  onRestoreOriginal,
  onToggleLaneHidden,
  onToggleLaneLocked,
  onChangeCaptionStyle,
  onToggleSfx,
}: TimelineProps) {
  const [pxPerSec, setPxPerSec] = useState(56);
  const [hoverLane, setHoverLane] = useState<number | null>(null);
  const [draggingClipId, setDraggingClipId] = useState<string | null>(null);
  const [snapLineTime, setSnapLineTime] = useState<number | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const scrubbingRef = useRef(false);

  const duration = Math.max(5, project?.video?.duration || 15);
  const totalWidth = Math.max(760, Math.ceil(duration * pxPerSec) + 80);
  const clips = project?.timeline || [];
  const transcript = project?.transcript || [];
  const waveform = project?.waveform || [];
  const hiddenLanes = new Set(project?.hiddenLanes || []);
  const lockedLanes = new Set(project?.lockedLanes || []);
  const captionStyle = project?.captionStyle || "none";
  const sfxEnabled = project?.sfxEnabled !== false;

  const snapPoints = (excludeId: string): number[] => {
    const pts = [0, duration, currentTime];
    for (const c of clips) {
      if (c.id !== excludeId) pts.push(c.start, c.end);
    }
    for (const w of transcript) pts.push(w.s);
    return pts;
  };

  const applySnap = (val: number, points: number[]): { snapped: number; line: number | null } => {
    const tol = 0.14;
    let best = val;
    let bestDist = tol;
    let line: number | null = null;
    for (const p of points) {
      const d = Math.abs(val - p);
      if (d < bestDist) {
        bestDist = d;
        best = p;
        line = p;
      }
    }
    return { snapped: Math.round(best * 20) / 20, line };
  };

  const timeFromClientX = (clientX: number) => {
    const el = canvasRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, clientX - rect.left);
    return Math.min(duration, Math.round((x / pxPerSec) * 20) / 20);
  };

  const handleRulerPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubbingRef.current = true;
    onSeek(timeFromClientX(e.clientX));
  };

  const handleRulerPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    onSeek(timeFromClientX(e.clientX));
  };

  const handleRulerPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const startClipPointer = (
    e: PointerEvent<HTMLDivElement>,
    clip: TimelineClip,
    mode: "move" | "trim-start" | "trim-end"
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelectClip(clip.id);
    if (lockedLanes.has(clip.lane ?? 2)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingClipId(clip.id);
    dragSessionRef.current = {
      clipId: clip.id,
      mode,
      startX: e.clientX,
      origStart: clip.start,
      origEnd: clip.end,
      moved: false,
      baseClips: clips,
      latestClips: clips,
    };
  };

  const moveClipPointer = (e: PointerEvent<HTMLDivElement>) => {
    const sess = dragSessionRef.current;
    if (!sess) return;
    const dx = e.clientX - sess.startX;
    if (Math.abs(dx) > 2) sess.moved = true;
    const dt = dx / pxPerSec;
    const origDur = sess.origEnd - sess.origStart;
    const pts = snapPoints(sess.clipId);
    let activeSnap: number | null = null;

    const next = sess.baseClips.map((c) => {
      if (c.id !== sess.clipId) return c;
      if (sess.mode === "move") {
        const rawStart = Math.max(0, Math.min(duration - origDur, sess.origStart + dt));
        const sSnap = applySnap(rawStart, pts);
        activeSnap = sSnap.line;
        const ns = Math.max(0, Math.min(duration - origDur, sSnap.snapped));
        return { ...c, start: ns, end: Math.round((ns + origDur) * 20) / 20 };
      }
      if (sess.mode === "trim-start") {
        const rawStart = Math.max(0, Math.min(sess.origEnd - 0.3, sess.origStart + dt));
        const sSnap = applySnap(rawStart, pts);
        activeSnap = sSnap.line;
        const ns = Math.max(0, Math.min(sess.origEnd - 0.3, sSnap.snapped));
        return { ...c, start: ns };
      }
      const rawEnd = Math.min(duration, Math.max(sess.origStart + 0.3, sess.origEnd + dt));
      const eSnap = applySnap(rawEnd, pts);
      activeSnap = eSnap.line;
      const ne = Math.min(duration, Math.max(sess.origStart + 0.3, eSnap.snapped));
      return { ...c, end: ne };
    });
    setSnapLineTime(activeSnap);
    sess.latestClips = next;
    onUpdateClips(next, false);
  };

  const endClipPointer = (e: PointerEvent<HTMLDivElement>, clip: TimelineClip) => {
    const sess = dragSessionRef.current;
    if (!sess) return;
    dragSessionRef.current = null;
    setDraggingClipId(null);
    setSnapLineTime(null);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (sess.moved) {
      onUpdateClips(sess.latestClips, true, sess.baseClips);
    } else if (sess.mode === "move") {
      onSeek(clip.start + (clip.end - clip.start) / 2);
    }
  };

  const extractDraggedFx = (e: DragEvent): string | null => {
    const raw =
      e.dataTransfer.getData("application/x-fx-id") ||
      e.dataTransfer.getData("text/plain") ||
      (window as unknown as { __reelforgeDragFx?: string }).__reelforgeDragFx ||
      "";
    const clean = raw.trim();
    return clean && effectsById[clean] ? clean : null;
  };

  const handleLaneDrop = (e: DragEvent, laneId?: number) => {
    e.preventDefault();
    e.stopPropagation();
    setHoverLane(null);
    const fxId = extractDraggedFx(e);
    (window as unknown as { __reelforgeDragFx?: string }).__reelforgeDragFx = undefined;
    if (!fxId) return;
    const t = timeFromClientX(e.clientX);
    const meta = effectsById[fxId];
    const targetLane =
      laneId !== undefined
        ? laneId
        : meta?.layer === "camera"
          ? 0
          : meta?.layer === "grade"
            ? 1
            : 2;
    onDropNewEffect(fxId, t, targetLane);
  };

  const tickStep = pxPerSec >= 70 ? 1 : pxPerSec >= 35 ? 2 : 5;
  const ticks: number[] = [];
  for (let t = 0; t <= Math.ceil(duration); t += tickStep) ticks.push(t);

  return (
    <section className="timeline-panel" aria-label="Multi-Track Effects Timeline">
      <div className="timeline-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
          <strong style={{ fontSize: 12 }}>Timeline</strong>
          <span className="pill">{clips.length} FX</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!project?.video || isTranscribing}
            onClick={onTranscribe}
            title="Transcribe voice into word timestamps for synced captions & AI beat placement"
          >
            <Mic size={13} aria-hidden="true" />
            {isTranscribing ? "Transcribing..." : transcript.length ? `Words (${transcript.length})` : "Transcribe Words"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!project?.video || isTrimmingSilence}
            onClick={onTrimSilence}
            title="Detect and jump-cut silent pauses (>0.45s) for snappy Reels pacing"
          >
            <Scissors size={13} aria-hidden="true" />
            {isTrimmingSilence ? "Cutting Dead Air..." : "Cut Dead Air"}
          </button>
          {project?.originalVideo && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onRestoreOriginal}
              title="Restore pre-trimmed original video"
            >
              <RotateCcw size={12} aria-hidden="true" />
              Restore Original
            </button>
          )}
          {selectedClipId && (
            <button type="button" className="btn btn-sm btn-danger-soft" onClick={onDeleteSelected} title="Delete selected effect (Del)">
              <Trash2 size={13} aria-hidden="true" />
              Remove
            </button>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setPxPerSec((p) => Math.max(20, p - 12))}
            aria-label="Zoom out timeline"
          >
            <ZoomOut size={14} aria-hidden="true" />
          </button>
          <span style={{ fontSize: 11, color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>{pxPerSec}px/s</span>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setPxPerSec((p) => Math.min(140, p + 12))}
            aria-label="Zoom in timeline"
          >
            <ZoomIn size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="timeline-body">
        {/* Fixed Left Track Headers */}
        <div className="track-headers" aria-label="Track controls">
          <div className="track-header-ruler">TIME</div>
          {waveform.length > 0 && <div className="track-header-wave">Audio</div>}
          <div className="track-header-captions">
            <Captions size={12} aria-hidden="true" />
            <button
              type="button"
              className="track-mini-btn"
              onClick={() => {
                const idx = CAPTION_CYCLE.indexOf(captionStyle);
                onChangeCaptionStyle(CAPTION_CYCLE[(idx + 1) % CAPTION_CYCLE.length]);
              }}
              title="Cycle viral Reels caption style"
            >
              {captionStyle === "none" ? "Captions: Off" : captionStyle}
            </button>
          </div>
          {LANES.map((lane) => {
            const isHidden = hiddenLanes.has(lane.id);
            const isLocked = lockedLanes.has(lane.id);
            return (
              <div key={lane.id} className="track-header-lane">
                <span style={{ fontSize: 11, fontWeight: 600, color: isHidden ? "var(--text-muted)" : "var(--text-secondary)" }}>
                  {lane.label}
                </span>
                <div style={{ display: "flex", gap: 3 }}>
                  <button
                    type="button"
                    className={`track-icon-btn ${isHidden ? "active" : ""}`}
                    aria-pressed={isHidden}
                    aria-label={`${isHidden ? "Show" : "Hide"} ${lane.label} lane`}
                    onClick={() => onToggleLaneHidden(lane.id)}
                    title={isHidden ? "Show lane in render" : "Mute/hide lane"}
                  >
                    {isHidden ? <EyeOff size={11} /> : <Eye size={11} />}
                  </button>
                  <button
                    type="button"
                    className={`track-icon-btn ${isLocked ? "active" : ""}`}
                    aria-pressed={isLocked}
                    aria-label={`${isLocked ? "Unlock" : "Lock"} ${lane.label} lane`}
                    onClick={() => onToggleLaneLocked(lane.id)}
                    title={isLocked ? "Unlock lane" : "Lock lane"}
                  >
                    {isLocked ? <Lock size={11} /> : <Unlock size={11} />}
                  </button>
                </div>
              </div>
            );
          })}
          <div className="track-header-sfx">
            <span style={{ fontSize: 11, fontWeight: 600, color: sfxEnabled ? "var(--text-secondary)" : "var(--text-muted)" }}>
              SFX Mix
            </span>
            <button
              type="button"
              className={`track-icon-btn ${!sfxEnabled ? "active" : ""}`}
              aria-pressed={sfxEnabled}
              onClick={onToggleSfx}
              title={sfxEnabled ? "Mute auto SFX" : "Enable auto SFX"}
            >
              {sfxEnabled ? <Volume2 size={11} /> : <VolumeX size={11} />}
            </button>
          </div>
        </div>

        {/* Scrollable Multi-Track Canvas */}
        <div
          className="timeline-scroll scroller"
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }}
          onDrop={(e) => handleLaneDrop(e)}
        >
          <div ref={canvasRef} className="timeline-canvas" style={{ width: totalWidth }}>
            {/* Ruler */}
            <div
              className="timeline-ruler"
              onPointerDown={handleRulerPointerDown}
              onPointerMove={handleRulerPointerMove}
              onPointerUp={handleRulerPointerUp}
            >
              {ticks.map((t) => (
                <div key={t} className="ruler-tick" style={{ left: t * pxPerSec }}>
                  {t}s
                </div>
              ))}
            </div>

            {/* Audio Waveform Strip */}
            {waveform.length > 0 && (
              <div className="waveform-strip" style={{ width: duration * pxPerSec }} aria-hidden="true">
                {waveform.map((v, i) => (
                  <div key={i} className="wave-bar" style={{ height: `${Math.max(8, v * 100)}%` }} />
                ))}
              </div>
            )}

            {/* Captions / Transcript Strip */}
            <div className="transcript-strip" aria-label="Voice word timestamps">
              {transcript.length === 0 ? (
                <span style={{ fontSize: 10.5, color: "var(--text-muted)", paddingLeft: 8, lineHeight: "24px" }}>
                  Click &ldquo;Transcribe Words&rdquo; to sync animated Reels captions &amp; AI word triggers
                </span>
              ) : (
                transcript.map((w, idx) => (
                  <button
                    key={`${idx}_${w.s}`}
                    type="button"
                    className="word-marker"
                    style={{ left: w.s * pxPerSec }}
                    onClick={() => onSeek(w.s)}
                    title={`${w.w} (${w.s.toFixed(2)}s – ${w.e.toFixed(2)}s)`}
                  >
                    {w.w}
                  </button>
                ))
              )}
            </div>

            {/* 3 Effect Lanes */}
            {LANES.map((lane) => {
              const isHidden = hiddenLanes.has(lane.id);
              const isLocked = lockedLanes.has(lane.id);
              return (
                <div
                  key={lane.id}
                  className={`lane-row ${hoverLane === lane.id ? "drop-target" : ""} ${isHidden ? "lane-muted" : ""}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "copy";
                    if (!isLocked && hoverLane !== lane.id) setHoverLane(lane.id);
                  }}
                  onDragLeave={() => {
                    if (hoverLane === lane.id) setHoverLane(null);
                  }}
                  onDrop={(e) => {
                    if (isLocked) {
                      e.preventDefault();
                      e.stopPropagation();
                      return;
                    }
                    handleLaneDrop(e, lane.id);
                  }}
                  onClick={() => onSelectClip(null)}
                >
                  {clips
                    .filter((c) => (c.lane ?? 2) === lane.id)
                    .map((clip) => {
                      const meta = effectsById[clip.fx];
                      const left = clip.start * pxPerSec;
                      const width = Math.max(44, (clip.end - clip.start) * pxPerSec);
                      const isSel = clip.id === selectedClipId;
                      const isDragging = clip.id === draggingClipId;
                      return (
                        <div
                          key={clip.id}
                          className={`clip-block ${isSel ? "selected" : ""} ${isDragging ? "dragging" : ""}`}
                          style={{
                            left,
                            width,
                            borderLeft: `4px solid ${meta?.accent || "var(--accent)"}`,
                            opacity: isHidden ? 0.35 : 1,
                          }}
                          onPointerDown={(e) => startClipPointer(e, clip, "move")}
                          onPointerMove={moveClipPointer}
                          onPointerUp={(e) => endClipPointer(e, clip)}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isDragging && (
                            <div className="clip-floating-time">
                              {clip.start.toFixed(2)}s → {clip.end.toFixed(2)}s ({(clip.end - clip.start).toFixed(2)}s)
                            </div>
                          )}
                          {!isLocked && (
                            <div
                              className="clip-handle clip-handle-left"
                              onPointerDown={(e) => startClipPointer(e, clip, "trim-start")}
                              onPointerMove={moveClipPointer}
                              onPointerUp={(e) => endClipPointer(e, clip)}
                              title="Drag left/right to extend or trim start time"
                            />
                          )}
                          <span className="clip-label-text">
                            {meta?.name || clip.fx}
                            {clip.options?.text ? ` · "${String(clip.options.text).split("|")[0]}"` : ""}
                          </span>
                          <span className="clip-dur-badge">{(clip.end - clip.start).toFixed(1)}s</span>
                          {!isLocked && (
                            <button
                              type="button"
                              className="clip-remove-btn"
                              aria-label={`Remove ${meta?.name || clip.fx}`}
                              title="Remove effect"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteClip(clip.id);
                              }}
                            >
                              <X size={11} aria-hidden="true" />
                            </button>
                          )}
                          {!isLocked && (
                            <div
                              className="clip-handle clip-handle-right"
                              onPointerDown={(e) => startClipPointer(e, clip, "trim-end")}
                              onPointerMove={moveClipPointer}
                              onPointerUp={(e) => endClipPointer(e, clip)}
                              title="Drag left/right to extend or trim end time"
                            />
                          )}
                        </div>
                      );
                    })}
                </div>
              );
            })}

            {/* SFX Cue Markers Lane */}
            <div className="sfx-strip" style={{ opacity: sfxEnabled ? 1 : 0.35 }}>
              {clips
                .filter((c) => !hiddenLanes.has(c.lane ?? 2) && String(c.options?.sfx || "auto") !== "none")
                .map((c) => (
                  <span
                    key={`sfx_${c.id}`}
                    className="sfx-pill"
                    style={{ left: c.start * pxPerSec }}
                    onClick={() => onSelectClip(c.id)}
                    title={`SFX at ${c.start.toFixed(2)}s (${c.options?.sfx || "auto"})`}
                  >
                    ♪ {String(c.options?.sfx || "auto")}
                  </span>
                ))}
            </div>

            {/* Magnetic Snap Line */}
            {snapLineTime !== null && (
              <div className="snap-guide-line" style={{ left: snapLineTime * pxPerSec }} aria-hidden="true" />
            )}

            {/* Playhead */}
            <div className="playhead-line" style={{ left: currentTime * pxPerSec }}>
              <div className="playhead-cap" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
