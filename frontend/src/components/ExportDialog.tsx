import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Download, Film, FolderSearch, Play, X } from "lucide-react";
import { api } from "../api";
import type { JobStatus, StudioProject } from "../types";

interface ExportDialogProps {
  open: boolean;
  project: StudioProject | null;
  onClose: () => void;
  onExportComplete: () => void;
}

export function ExportDialog({ open, project, onClose, onExportComplete }: ExportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [resolution, setResolution] = useState<"1080p" | "4k">("1080p");
  const [job, setJob] = useState<JobStatus | null>(null);
  const [playingUrl, setPlayingUrl] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg || "closedBy" in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const outside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) dlg.close();
    };
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, []);

  useEffect(() => {
    setJob(null);
    setPlayingUrl(null);
  }, [project?.id]);

  useEffect(() => {
    if (!job || job.status === "done" || job.status === "error" || job.status === "cancelled") return;
    return api.subscribeJobEvents(job.id, (next) => {
      setJob(next);
      if (next.status === "done") {
        onExportComplete();
        if (next.outputUrl) setPlayingUrl(next.outputUrl);
      }
    });
  }, [job?.id, job?.status, onExportComplete]);

  const video = project?.video;
  const target1080 = video?.exportTargets?.["1080p"];
  const target4k = video?.exportTargets?.["4k"];
  const isRendering = job?.status === "queued" || job?.status === "running";

  const handleStartExport = async () => {
    if (!project) return;
    setPlayingUrl(null);
    try {
      const created = await api.startExport(project.id, resolution);
      setJob(created);
    } catch (err) {
      setJob({
        id: "export_err",
        type: "export",
        projectId: project.id,
        status: "error",
        phase: "Export failed to start",
        progress: 0,
        error: err instanceof Error ? err.message : "Could not start export",
      });
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="export-dialog-title"
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      <div className="dialog-header">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Film size={18} aria-hidden="true" />
          <h1 id="export-dialog-title">Export Video (Hardware Accelerated · Original Layout)</h1>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close dialog" autoFocus>
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body scroller">
        {video && (
          <div className="card-box">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontWeight: 600 }}>Source Layout: {video.aspectLabel}</span>
              <span className="pill">{video.orientation.toUpperCase()} · {video.fps} fps</span>
            </div>
            <div className="row-2" style={{ marginTop: 4 }}>
              <button
                type="button"
                className={`card-box ${resolution === "1080p" ? "btn-active" : ""}`}
                style={{ textAlign: "left", cursor: "pointer", borderColor: resolution === "1080p" ? "var(--accent)" : undefined }}
                onClick={() => setResolution("1080p")}
                disabled={isRendering}
              >
                <strong>1080p Full HD</strong>
                <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {target1080 ? `${target1080.width} × ${target1080.height}` : "1080p"} · Ideal for Reels &amp; Shorts
                </span>
              </button>

              <button
                type="button"
                className={`card-box ${resolution === "4k" ? "btn-active" : ""}`}
                style={{ textAlign: "left", cursor: "pointer", borderColor: resolution === "4k" ? "var(--accent)" : undefined }}
                onClick={() => setResolution("4k")}
                disabled={isRendering}
              >
                <strong>4K Ultra HD</strong>
                <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {target4k ? `${target4k.width} × ${target4k.height}` : "4K"} · Maximum crispness
                </span>
              </button>
            </div>
          </div>
        )}

        {job && (
          <div className="card-box">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>{job.phase}</strong>
              <span style={{ fontVariantNumeric: "tabular-nums" }}>{job.progress}%</span>
            </div>
            <progress value={job.progress} max={100} />
            {job.status === "error" && (
              <div style={{ color: "var(--danger)", fontSize: 12 }}>{job.error}</div>
            )}
            {job.status === "done" && job.outputUrl && (
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span className="pill" style={{ color: "var(--success)", borderColor: "var(--success)" }}>
                  <CheckCircle2 size={12} aria-hidden="true" />
                  Render Complete
                </span>
                <a className="btn btn-sm btn-primary" href={`${job.outputUrl}?download=1`} download={job.outputFilename}>
                  <Download size={13} aria-hidden="true" />
                  Download MP4
                </a>
                {project && job.outputFilename && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => api.revealExport(project.id, job.outputFilename!)}
                  >
                    <FolderSearch size={13} aria-hidden="true" />
                    Reveal in Finder
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {playingUrl && (
          <div className="card-box">
            <strong style={{ fontSize: 12 }}>Exported Preview</strong>
            <video src={playingUrl} controls playsInline style={{ maxHeight: 280, width: "100%", borderRadius: 8 }} />
          </div>
        )}

        {project && project.exports.length > 0 && (
          <div className="card-box">
            <strong style={{ fontSize: 12.5 }}>Previous Exports ({project.exports.length})</strong>
            {project.exports.map((ex) => (
              <div
                key={ex.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "5px 0",
                  borderTop: "1px solid var(--border-subtle)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis" }}>
                    {ex.filename}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {ex.resolution.toUpperCase()} · {ex.width}×{ex.height} · {(ex.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="btn btn-sm" onClick={() => setPlayingUrl(ex.url)}>
                    <Play size={12} aria-hidden="true" />
                    Watch
                  </button>
                  <a className="btn btn-sm" href={`${ex.url}?download=1`} download={ex.filename}>
                    <Download size={12} aria-hidden="true" />
                  </a>
                  <button type="button" className="btn btn-sm" onClick={() => api.revealExport(project.id, ex.filename)} title="Reveal in Finder">
                    <FolderSearch size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="dialog-footer">
        {isRendering && job && (
          <button
            type="button"
            className="btn btn-danger-soft"
            onClick={async () => {
              try {
                const updated = await api.cancelJob(job.id);
                setJob(updated);
              } catch {
                // ignore
              }
            }}
          >
            Cancel Render
          </button>
        )}
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
        <button type="button" className="btn btn-primary" onClick={handleStartExport} disabled={!video || isRendering}>
          <Download size={14} aria-hidden="true" />
          {isRendering ? "Rendering..." : `Render ${resolution.toUpperCase()} MP4`}
        </button>
      </div>
    </dialog>
  );
}
