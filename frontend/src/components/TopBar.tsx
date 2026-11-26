import { useEffect, useRef, useState } from "react";
import { Activity, Command, Cpu, Download, Layers, Plus, Redo2, ShieldCheck, Sparkles, Trash2, Undo2 } from "lucide-react";
import type { ConnectorsState, StudioProject } from "../types";

export interface ActivityLogEntry {
  id: string;
  time: string;
  message: string;
  level: "info" | "success" | "error";
}

interface TopBarProps {
  projects: StudioProject[];
  activeProject: StudioProject | null;
  connectors: ConnectorsState | null;
  safeZones: boolean;
  canUndo: boolean;
  canRedo: boolean;
  logs: ActivityLogEntry[];
  onSelectProject: (id: string) => void;
  onNewProject: () => void;
  onDeleteProject: (id: string) => void;
  onToggleSafeZones: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpenCommandPalette: () => void;
  onOpenConnectors: () => void;
  onOpenExport: () => void;
}

export function TopBar({
  projects,
  activeProject,
  connectors,
  safeZones,
  canUndo,
  canRedo,
  logs,
  onSelectProject,
  onNewProject,
  onDeleteProject,
  onToggleSafeZones,
  onUndo,
  onRedo,
  onOpenCommandPalette,
  onOpenConnectors,
  onOpenExport,
}: TopBarProps) {
  const [logOpen, setLogOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const logWrapRef = useRef<HTMLDivElement | null>(null);
  const delWrapRef = useRef<HTMLDivElement | null>(null);
  const video = activeProject?.video;

  useEffect(() => {
    if (!logOpen && !confirmDeleteOpen) return;
    const onDown = (e: PointerEvent) => {
      if (logOpen && logWrapRef.current && !logWrapRef.current.contains(e.target as Node)) {
        setLogOpen(false);
      }
      if (confirmDeleteOpen && delWrapRef.current && !delWrapRef.current.contains(e.target as Node)) {
        setConfirmDeleteOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLogOpen(false);
        setConfirmDeleteOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [logOpen, confirmDeleteOpen]);
  const activeProv = connectors?.activeProvider || "local";
  const provLabel = connectors?.providers?.[activeProv]?.label || "Local Planner";
  const modelName = connectors?.activeModel || "smart-local-planner";

  return (
    <header className="topbar">
      <div className="topbar-group">
        <div className="brand-mark" style={{ whiteSpace: "nowrap", flexShrink: 0 }}>
          <div className="brand-dot" aria-hidden="true">
            <Sparkles size={14} />
          </div>
          <span>ReelForge</span>
        </div>

        <label htmlFor="project-select" className="visually-hidden">
          Active Project
        </label>
        <select
          id="project-select"
          aria-label="Active Project"
          value={activeProject?.id || ""}
          onChange={(e) => {
            setConfirmDeleteOpen(false);
            onSelectProject(e.target.value);
          }}
          style={{ maxWidth: 120, minWidth: 85 }}
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <button type="button" className="btn btn-sm" onClick={onNewProject} style={{ flexShrink: 0 }}>
          <Plus size={14} aria-hidden="true" />
          New Reel
        </button>

        {activeProject && (
          <div ref={delWrapRef} style={{ position: "relative", flexShrink: 0 }}>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-expanded={confirmDeleteOpen}
              aria-label="Delete current reel project"
              title={`Delete "${activeProject.name}"`}
              onClick={() => setConfirmDeleteOpen((v) => !v)}
              style={{ color: "var(--text-secondary)", padding: "3px 6px" }}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
            {confirmDeleteOpen && (
              <div
                className="activity-popover"
                role="dialog"
                aria-label="Confirm project deletion"
                style={{ left: 0, right: "auto", width: 250 }}
              >
                <strong style={{ fontSize: 12, display: "block", marginBottom: 4 }}>
                  Delete &ldquo;{activeProject.name}&rdquo;?
                </strong>
                <p style={{ margin: "0 0 10px", fontSize: 11.5, color: "var(--text-secondary)" }}>
                  This discards the project, timeline, and rendered previews/exports.
                </p>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                  <button type="button" className="btn btn-sm" onClick={() => setConfirmDeleteOpen(false)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-soft"
                    onClick={() => {
                      const targetId = activeProject.id;
                      setConfirmDeleteOpen(false);
                      onDeleteProject(targetId);
                    }}
                  >
                    Delete Reel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {video && (
          <span className="pill" style={{ whiteSpace: "nowrap", flexShrink: 0 }} title="Detected source layout and resolution">
            <Layers size={12} aria-hidden="true" />
            {video.orientation === "vertical" ? "9:16" : "16:9"} · {video.width}×{video.height} · {video.duration.toFixed(1)}s
          </span>
        )}
      </div>

      <div className="topbar-group">
        <button type="button" className="btn btn-sm" onClick={onOpenCommandPalette} title="Quick search effects & commands (Cmd+K)">
          <Command size={13} aria-hidden="true" />
          <span>Search</span>
          <kbd style={{ fontSize: 10, opacity: 0.75 }}>⌘K</kbd>
        </button>

        <button type="button" className="btn btn-sm btn-ghost" onClick={onUndo} disabled={!canUndo} title="Undo (Cmd+Z)">
          <Undo2 size={14} aria-hidden="true" />
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onRedo} disabled={!canRedo} title="Redo (Cmd+Shift+Z)">
          <Redo2 size={14} aria-hidden="true" />
        </button>

        <button
          type="button"
          className={`btn btn-sm ${safeZones ? "btn-active" : ""}`}
          aria-pressed={safeZones}
          onClick={onToggleSafeZones}
          title="Toggle Instagram Reels / YouTube Shorts UI safe zone guides"
        >
          <ShieldCheck size={14} aria-hidden="true" />
          Safe Zone
        </button>

        <div ref={logWrapRef} style={{ position: "relative" }}>
          <button
            type="button"
            className="btn btn-sm"
            aria-expanded={logOpen}
            onClick={() => setLogOpen((o) => !o)}
            title="Activity & Render Log"
          >
            <Activity size={13} aria-hidden="true" />
            Log ({logs.length})
          </button>
          {logOpen && (
            <div className="activity-popover scroller" role="region" aria-label="Studio Activity Log">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <strong style={{ fontSize: 12 }}>Studio Activity &amp; Render Log</strong>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setLogOpen(false)}>Close</button>
              </div>
              {logs.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>No events recorded yet.</div>
              ) : (
                logs.map((entry) => (
                  <div key={entry.id} className="activity-row">
                    <span style={{ color: "var(--text-muted)", fontSize: 10.5, fontVariantNumeric: "tabular-nums" }}>{entry.time}</span>
                    <span
                      style={{
                        fontSize: 11.5,
                        color: entry.level === "error" ? "var(--danger)" : entry.level === "success" ? "var(--success)" : "var(--text-primary)",
                      }}
                    >
                      {entry.message}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <button type="button" className="btn btn-sm" onClick={onOpenConnectors} style={{ minWidth: 0 }} title="Configure AI Model Connectors & 3rd-Party Providers">
          <Cpu size={14} aria-hidden="true" />
          <span style={{ maxWidth: 110, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {provLabel.split(" ")[0]} · {modelName}
          </span>
        </button>

        <button
          type="button"
          className="btn btn-sm btn-primary"
          style={{ flexShrink: 0, whiteSpace: "nowrap" }}
          onClick={onOpenExport}
          disabled={!video}
        >
          <Download size={14} aria-hidden="true" />
          Export 1080p / 4K
        </button>
      </div>
    </header>
  );
}
