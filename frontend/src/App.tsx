import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { DEFAULT_COLOR_GRADE } from "./components/ColorLabPanel";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette";
import { ConnectorDialog } from "./components/ConnectorDialog";
import { EffectsLibrary } from "./components/EffectsLibrary";
import { ExportDialog } from "./components/ExportDialog";
import { RightPanel, type AiDiffSummary } from "./components/RightPanel";
import { Timeline } from "./components/Timeline";
import { TopBar, type ActivityLogEntry } from "./components/TopBar";
import { VideoStage } from "./components/VideoStage";
import type {
  CaptionStyle,
  ColorGradeConfig,
  ConnectorsState,
  EffectCatalogItem,
  JobStatus,
  PreviewInfo,
  ReelTemplate,
  StudioProject,
  TimelineClip,
} from "./types";

function computeTimelineDiff(prev: TimelineClip[], next: TimelineClip[]): { added: string[]; modified: string[]; removed: string[] } {
  const prevById = new Map(prev.map((c) => [c.id, c]));
  const nextById = new Map(next.map((c) => [c.id, c]));
  const added: string[] = [];
  const modified: string[] = [];
  const removed: string[] = [];

  for (const [id, c] of nextById) {
    const old = prevById.get(id);
    if (!old) {
      added.push(`${c.fx} (${c.start.toFixed(1)}–${c.end.toFixed(1)}s)`);
    } else if (JSON.stringify(old) !== JSON.stringify(c)) {
      modified.push(`${c.fx} (${c.start.toFixed(1)}–${c.end.toFixed(1)}s)`);
    }
  }
  for (const [id, old] of prevById) {
    if (!nextById.has(id)) {
      removed.push(`${old.fx} (${old.start.toFixed(1)}–${old.end.toFixed(1)}s)`);
    }
  }
  return { added, modified, removed };
}

export function App() {
  const [categories, setCategories] = useState<string[]>(["All"]);
  const [effects, setEffects] = useState<EffectCatalogItem[]>([]);
  const [templates, setTemplates] = useState<ReelTemplate[]>([]);
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [activeProject, setActiveProject] = useState<StudioProject | null>(null);
  const [connectors, setConnectors] = useState<ConnectorsState | null>(null);
  const [selectedProvider, setSelectedProvider] = useState("local");
  const [selectedModel, setSelectedModel] = useState("smart-local-planner");

  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [safeZones, setSafeZones] = useState(true);

  const [stillPreview, setStillPreview] = useState<PreviewInfo | null>(null);
  const [showStillPreview, setShowStillPreview] = useState(false);
  const [isRenderingPreview, setIsRenderingPreview] = useState(false);
  const [previewJob, setPreviewJob] = useState<JobStatus | null>(null);
  const [previewMode, setPreviewMode] = useState<"fx" | "raw">("fx");
  const [isUploading, setIsUploading] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isTrimmingSilence, setIsTrimmingSilence] = useState(false);
  const [isPrompting, setIsPrompting] = useState(false);
  const [aiDiff, setAiDiff] = useState<AiDiffSummary | null>(null);
  const [inspectorTab, setInspectorTab] = useState<"customize" | "color" | "ai">("customize");
  const [colorPresets, setColorPresets] = useState<Record<string, ColorGradeConfig>>({});
  const [bypassColor, setBypassColor] = useState(false);
  const [colorRenderPending, setColorRenderPending] = useState(false);
  const [isGradingAi, setIsGradingAi] = useState(false);
  const [colorDiagnosis, setColorDiagnosis] = useState<{ diagnosis: string; summary: string; usedVision?: boolean; modelUsed?: string } | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);

  const [connectorsOpen, setConnectorsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Resizable panel dimensions
  const [leftWidth, setLeftWidth] = useState(312);
  const [rightWidth, setRightWidth] = useState(356);
  const [timelineHeight, setTimelineHeight] = useState(292);

  const [undoStack, setUndoStack] = useState<TimelineClip[][]>([]);
  const [redoStack, setRedoStack] = useState<TimelineClip[][]>([]);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const previewUnsubRef = useRef<(() => void) | null>(null);
  const previewSeqRef = useRef(0);

  const effectsById = useMemo(() => {
    const map: Record<string, EffectCatalogItem> = {};
    for (const e of effects) map[e.id] = e;
    return map;
  }, [effects]);

  const showToast = useCallback((msg: string, level: "info" | "success" | "error" = "info") => {
    setStatusToast(msg);
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    setLogs((prev) => [{ id: `${Date.now()}_${Math.random()}`, time, message: msg, level }, ...prev].slice(0, 40));
    window.setTimeout(() => setStatusToast((cur) => (cur === msg ? null : cur)), 3500);
  }, []);

  const refreshProjects = useCallback(async (targetId?: string) => {
    const res = await api.listProjects();
    setProjects(res.projects);
    const id = targetId || res.activeProjectId;
    const found = res.projects.find((p) => p.id === id) || res.projects[0] || null;
    setActiveProject(found);
    if (found?.lastPreview) setStillPreview(found.lastPreview);
  }, []);

  const scheduleLivePreview = useCallback(
    (projectId: string, delayMs = 380) => {
      const seq = ++previewSeqRef.current;
      if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
      if (previewUnsubRef.current) {
        previewUnsubRef.current();
        previewUnsubRef.current = null;
      }
      setPreviewJob({
        id: `pending_${seq}`,
        type: "preview_video",
        projectId,
        status: "queued",
        phase: "Preparing FX preview...",
        progress: 2,
      });
      previewTimerRef.current = window.setTimeout(async () => {
        if (previewSeqRef.current !== seq) return;
        try {
          const job = await api.startPreviewVideo(projectId);
          if (previewSeqRef.current !== seq) return;
          setPreviewJob(job);
          if (job.status === "done") {
            setActiveProject((p) => (p && p.id === projectId ? { ...p, livePreview: null } : p));
            return;
          }
          previewUnsubRef.current = api.subscribeJobEvents(job.id, async (next) => {
            if (previewSeqRef.current !== seq) return;
            setPreviewJob(next);
            if (next.status === "done") {
              setColorRenderPending(false);
              setPreviewMode("fx");
              setShowStillPreview(false);
              const refreshed = await api.getProject(projectId);
              if (previewSeqRef.current !== seq) return;
              setActiveProject(refreshed);
              showToast("FX preview video updated", "success");
            } else if (next.status === "error") {
              setColorRenderPending(false);
              showToast(next.error || "FX preview render failed", "error");
            }
          });
        } catch (err) {
          if (previewSeqRef.current === seq) {
            setPreviewJob(null);
            showToast(err instanceof Error ? err.message : "Could not start FX preview", "error");
          }
        }
      }, delayMs);
    },
    [showToast]
  );

  useEffect(() => {
    Promise.all([
      api.getCatalog(),
      api.listProjects(),
      api.getConnectors(),
      api.getColorPresets().catch(() => ({ presets: {} })),
    ])
      .then(([cat, projs, conn, cPres]) => {
        setCategories(cat.categories);
        setEffects(cat.effects);
        setTemplates(cat.templates);
        setColorPresets(cPres.presets || {});
        setProjects(projs.projects);
        const active = projs.projects.find((p) => p.id === projs.activeProjectId) || projs.projects[0] || null;
        setActiveProject(active);
        if (active?.lastPreview) setStillPreview(active.lastPreview);
        if (active?.video && (active.timeline?.length > 0 || active.colorGrade?.enabled) && !active.livePreview) {
          scheduleLivePreview(active.id, 150);
        }
        setConnectors(conn);
        setSelectedProvider(conn.activeProvider);
        setSelectedModel(conn.activeModel);
      })
      .catch((err) => {
        showToast(err instanceof Error ? `Startup error: ${err.message}` : "Failed to connect to Studio backend", "error");
      });
  }, [scheduleLivePreview, showToast]);

  // Real-time SSE project sync for Claude Desktop / Antigravity MCP edits
  useEffect(() => {
    if (!activeProject?.id) return;
    return api.subscribeProjectEvents(activeProject.id, (latest) => {
      setActiveProject((cur) => {
        if (!cur || latest.updatedAt <= cur.updatedAt) return cur;
        if (latest.lastPreview) setStillPreview(latest.lastPreview);
        return latest;
      });
    });
  }, [activeProject?.id]);

  // Video time/play state is synced directly via React props on <video> in VideoStage.tsx

  const handleSeek = useCallback((t: number) => {
    setShowStillPreview(false);
    setCurrentTime(t);
    if (videoRef.current) {
      videoRef.current.currentTime = t;
    }
  }, []);

  const handleTogglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    setShowStillPreview(false);
    if (v.paused) v.play();
    else v.pause();
  }, []);

  const commitTimeline = useCallback(
    async (next: TimelineClip[], pushUndo = true, undoBase?: TimelineClip[]) => {
      if (!activeProject) return;
      if (pushUndo) {
        setUndoStack((s) => [...s.slice(-24), undoBase ?? activeProject.timeline]);
        setRedoStack([]);
      }
      setActiveProject({ ...activeProject, timeline: next });
      try {
        const saved = await api.saveTimeline(activeProject.id, next);
        setActiveProject(saved);
        if (saved.video) {
          scheduleLivePreview(saved.id);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to save timeline", "error");
      }
    },
    [activeProject, scheduleLivePreview, showToast]
  );

  const handleUndo = useCallback(() => {
    if (!activeProject || !undoStack.length) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, activeProject.timeline]);
    commitTimeline(prev, false);
  }, [activeProject, undoStack, commitTimeline]);

  const handleRedo = useCallback(() => {
    if (!activeProject || !redoStack.length) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, activeProject.timeline]);
    commitTimeline(next, false);
  }, [activeProject, redoStack, commitTimeline]);

  const addEffect = useCallback(
    (fxId: string, atStart?: number, laneOverride?: number) => {
      if (!activeProject?.video) return;
      const meta = effectsById[fxId];
      if (!meta) return;
      const dur = activeProject.video.duration;
      const start = Math.max(0, Math.min(dur - 0.5, Number((atStart ?? currentTime).toFixed(2))));
      const end = Math.min(dur, Number((start + meta.defaultDuration).toFixed(2)));
      const defaults: Record<string, string | number> = { sfx: "auto" };
      for (const o of meta.options) defaults[o.key] = o.default;
      const lane =
        laneOverride ?? (meta.layer === "camera" ? 0 : meta.layer === "grade" ? 1 : 2);
      const newClip: TimelineClip = {
        id: `fx_${Math.random().toString(36).slice(2, 10)}`,
        fx: fxId,
        start,
        end,
        lane,
        options: defaults,
      };
      commitTimeline([...activeProject.timeline, newClip]);
      setSelectedClipId(newClip.id);
      showToast(`Added ${meta.name} (${start.toFixed(1)}s – ${end.toFixed(1)}s)`);
    },
    [activeProject, effectsById, currentTime, commitTimeline, showToast]
  );

  const handleApplyTemplate = useCallback(
    (tpl: ReelTemplate) => {
      if (!activeProject?.video) return;
      const dur = activeProject.video.duration;
      const clips: TimelineClip[] = tpl.items.map((it) => {
        const meta = effectsById[it.fx];
        const defaults: Record<string, string | number> = { sfx: "auto" };
        for (const o of meta?.options || []) defaults[o.key] = o.default;
        const { fx, start, end, ...rest } = it;
        return {
          id: `fx_${Math.random().toString(36).slice(2, 10)}`,
          fx,
          start: Math.min(dur - 0.3, Number(start)),
          end: Math.min(dur, Number(end)),
          lane: meta?.layer === "camera" ? 0 : meta?.layer === "grade" ? 1 : 2,
          options: { ...defaults, ...(rest as Record<string, string | number>) },
        };
      });
      commitTimeline(clips);
      showToast(`Applied '${tpl.name}' template`, "success");
    },
    [activeProject?.video, effectsById, commitTimeline, showToast]
  );

  const handleUpdateClip = useCallback(
    (clipId: string, patch: Partial<TimelineClip>, commit = true) => {
      if (!activeProject) return;
      const next = activeProject.timeline.map((c) => (c.id === clipId ? { ...c, ...patch } : c));
      if (commit) commitTimeline(next, true);
      else setActiveProject({ ...activeProject, timeline: next });
    },
    [activeProject, commitTimeline]
  );

  const handleUpdateClipOptions = useCallback(
    (clipId: string, optPatch: Record<string, string | number>, commit: boolean) => {
      if (!activeProject) return;
      const next = activeProject.timeline.map((c) =>
        c.id === clipId ? { ...c, options: { ...c.options, ...optPatch } } : c
      );
      if (commit) commitTimeline(next, true);
      else setActiveProject({ ...activeProject, timeline: next });
    },
    [activeProject, commitTimeline]
  );

  const handleDeleteClip = useCallback(
    (clipId: string) => {
      if (!activeProject) return;
      commitTimeline(activeProject.timeline.filter((c) => c.id !== clipId));
      if (selectedClipId === clipId) setSelectedClipId(null);
    },
    [activeProject, selectedClipId, commitTimeline]
  );

  const handleDuplicateClip = useCallback(
    (clipId: string) => {
      if (!activeProject?.video) return;
      const src = activeProject.timeline.find((c) => c.id === clipId);
      if (!src) return;
      const dur = activeProject.video.duration;
      const len = src.end - src.start;
      const start = Math.min(dur - 0.3, src.end);
      const end = Math.min(dur, start + len);
      const copy: TimelineClip = {
        ...src,
        id: `fx_${Math.random().toString(36).slice(2, 10)}`,
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        options: { ...src.options },
      };
      commitTimeline([...activeProject.timeline, copy]);
      setSelectedClipId(copy.id);
    },
    [activeProject, commitTimeline]
  );

  const handleRenderCheckFrame = useCallback(
    async (tOverride?: number) => {
      if (!activeProject?.video) return;
      setIsRenderingPreview(true);
      try {
        const t = tOverride ?? currentTime;
        const info = await api.renderPreview(activeProject.id, t);
        setStillPreview(info);
        setShowStillPreview(true);
        showToast(`Rendered check frame at ${t.toFixed(2)}s`, "success");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Preview render failed", "error");
      } finally {
        setIsRenderingPreview(false);
      }
    },
    [activeProject, currentTime, showToast]
  );

  const handleTranscribe = useCallback(async () => {
    if (!activeProject?.video) return;
    setIsTranscribing(true);
    try {
      const job = await api.transcribe(activeProject.id);
      api.subscribeJobEvents(job.id, async (s) => {
        if (s.status === "done") {
          setIsTranscribing(false);
          await refreshProjects(activeProject.id);
          showToast(`Transcribed ${s.wordCount || 0} words`, "success");
        } else if (s.status === "error") {
          setIsTranscribing(false);
          showToast(s.error || "Transcription failed", "error");
        }
      });
    } catch (err) {
      setIsTranscribing(false);
      showToast(err instanceof Error ? err.message : "Transcription failed", "error");
    }
  }, [activeProject, refreshProjects, showToast]);

  const handleTrimSilence = useCallback(async () => {
    if (!activeProject?.video) return;
    setIsTrimmingSilence(true);
    try {
      const res = await api.trimSilence(activeProject.id);
      setActiveProject(res.project);
      if (res.trimmed) {
        showToast(`Cut ${res.savedSeconds}s of dead air (${res.segmentsKept} speech segments)`, "success");
        if (res.project.timeline.length > 0) scheduleLivePreview(res.project.id, 150);
      } else {
        showToast("No long silences detected (>0.45s)");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Silence trim failed", "error");
    } finally {
      setIsTrimmingSilence(false);
    }
  }, [activeProject, scheduleLivePreview, showToast]);

  // Global keyboard shortcuts (including Cmd+K palette and Arrow key clip nudging!)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if (e.code === "Space") {
        e.preventDefault();
        handleTogglePlay();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedClipId) {
        e.preventDefault();
        handleDeleteClip(selectedClipId);
      } else if (e.key.toLowerCase() === "p" && activeProject?.video) {
        e.preventDefault();
        handleRenderCheckFrame();
      } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && selectedClipId && activeProject?.video) {
        e.preventDefault();
        const step = e.shiftKey ? 0.5 : 0.1;
        const delta = e.key === "ArrowRight" ? step : -step;
        const dur = activeProject.video.duration;
        const clip = activeProject.timeline.find((c) => c.id === selectedClipId);
        if (!clip) return;
        const len = clip.end - clip.start;
        const ns = Math.max(0, Math.min(dur - len, Number((clip.start + delta).toFixed(2))));
        handleUpdateClip(clip.id, { start: ns, end: Number((ns + len).toFixed(2)) }, true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handleUndo,
    handleRedo,
    handleTogglePlay,
    selectedClipId,
    handleDeleteClip,
    activeProject,
    handleRenderCheckFrame,
    handleUpdateClip,
  ]);

  const handleRunPrompt = async (prompt: string) => {
    if (!activeProject) return;
    setIsPrompting(true);
    const prevTimeline = activeProject.timeline;
    try {
      const res = await api.aiPrompt(activeProject.id, {
        prompt,
        provider: selectedProvider,
        model: selectedModel,
        selectedClipId,
        apply: true,
      });
      setUndoStack((s) => [...s.slice(-24), prevTimeline]);
      setActiveProject((p) => (p ? { ...p, timeline: res.timeline } : p));
      const diff = computeTimelineDiff(prevTimeline, res.timeline);
      setAiDiff({
        summary: res.summary,
        providerUsed: res.providerUsed,
        modelUsed: res.modelUsed,
        ...diff,
        prevTimeline,
      });
      showToast(res.summary, "success");
      if (activeProject.video) {
        scheduleLivePreview(activeProject.id, 150);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Prompt failed";
      showToast(msg, "error");
    } finally {
      setIsPrompting(false);
    }
  };

  const selectedClip = useMemo(
    () => activeProject?.timeline.find((c) => c.id === selectedClipId) || null,
    [activeProject?.timeline, selectedClipId]
  );

  const activeClipsAtPlayhead = useMemo(
    () => (activeProject?.timeline || []).filter((c) => currentTime >= c.start && currentTime <= c.end),
    [activeProject?.timeline, currentTime]
  );

  const startResize = (which: "left" | "right" | "timeline", startPos: number) => {
    const initLeft = leftWidth;
    const initRight = rightWidth;
    const initTimeline = timelineHeight;
    const onMove = (ev: MouseEvent) => {
      if (which === "left") setLeftWidth(Math.max(240, Math.min(440, initLeft + (ev.clientX - startPos))));
      else if (which === "right") setRightWidth(Math.max(280, Math.min(480, initRight - (ev.clientX - startPos))));
      else setTimelineHeight(Math.max(200, Math.min(440, initTimeline - (ev.clientY - startPos))));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleUpdateColorGrade = useCallback(
    async (nextGrade: ColorGradeConfig, commit: boolean) => {
      if (!activeProject) return;
      setBypassColor(false);
      setColorRenderPending(true);
      setActiveProject((p) => (p ? { ...p, colorGrade: nextGrade } : p));
      if (!commit) return;
      try {
        const saved = await api.patchProject(activeProject.id, { colorGrade: nextGrade });
        setActiveProject(saved);
        if (saved.video) {
          scheduleLivePreview(saved.id, 320);
        } else {
          setColorRenderPending(false);
        }
      } catch (err) {
        setColorRenderPending(false);
        showToast(err instanceof Error ? err.message : "Failed to save color grade", "error");
      }
    },
    [activeProject, scheduleLivePreview, showToast]
  );

  const handleAutoBalanceColor = useCallback(async () => {
    if (!activeProject?.video) return;
    setIsGradingAi(true);
    setBypassColor(false);
    setColorRenderPending(true);
    try {
      const res = await api.analyzeColor(activeProject.id, true);
      setActiveProject(res.project);
      setColorDiagnosis({ diagnosis: res.scopes.whiteBalanceAssessment, summary: res.summary, usedVision: false });
      showToast(res.summary, "success");
      scheduleLivePreview(res.project.id, 150);
    } catch (err) {
      setColorRenderPending(false);
      showToast(err instanceof Error ? err.message : "Color analysis failed", "error");
    } finally {
      setIsGradingAi(false);
    }
  }, [activeProject, scheduleLivePreview, showToast]);

  const handleAiColorGrade = useCallback(
    async (prompt: string) => {
      if (!activeProject?.video) return;
      setIsGradingAi(true);
      setBypassColor(false);
      setColorRenderPending(true);
      try {
        const res = await api.aiColorGrade(activeProject.id, {
          prompt,
          provider: selectedProvider,
          model: selectedModel,
        });
        setActiveProject(res.project);
        setColorDiagnosis({
          diagnosis: res.diagnosis,
          summary: res.summary,
          usedVision: res.usedVision,
          modelUsed: res.modelUsed,
        });
        showToast(res.summary, "success");
        scheduleLivePreview(res.project.id, 150);
      } catch (err) {
        setColorRenderPending(false);
        showToast(err instanceof Error ? err.message : "AI color grading failed", "error");
      } finally {
        setIsGradingAi(false);
      }
    },
    [activeProject, selectedProvider, selectedModel, scheduleLivePreview, showToast]
  );

  const handleUploadLut = useCallback(
    async (file: File) => {
      if (!activeProject?.video) return;
      setBypassColor(false);
      setColorRenderPending(true);
      try {
        const updated = await api.uploadLut(activeProject.id, file);
        setActiveProject(updated);
        showToast(`Loaded 3D LUT: ${file.name}`, "success");
        scheduleLivePreview(updated.id, 150);
      } catch (err) {
        setColorRenderPending(false);
        showToast(err instanceof Error ? err.message : "Could not load .cube LUT", "error");
      }
    },
    [activeProject, scheduleLivePreview, showToast]
  );

  const paletteActions: PaletteAction[] = useMemo(
    () => [
      { id: "check-frame", label: "Render Check Frame (AI Preview)", category: "Preview", shortcut: "P", run: () => handleRenderCheckFrame() },
      { id: "color-lab", label: "Open AI Color Grading Lab", category: "Color", run: () => setInspectorTab("color") },
      { id: "auto-balance", label: "Auto Color Balance from Scopes", category: "Color", run: handleAutoBalanceColor },
      { id: "export", label: "Export Video (1080p / 4K)", category: "Export", run: () => setExportOpen(true) },
      { id: "connectors", label: "Configure Model Connector & 3rd-Party AI", category: "AI", run: () => setConnectorsOpen(true) },
      { id: "transcribe", label: "Transcribe Voice Words", category: "Audio", run: handleTranscribe },
      { id: "trim-silence", label: "Cut Dead Air (Silence Jump-Cut)", category: "Editing", run: handleTrimSilence },
      { id: "safe-zones", label: "Toggle IG / YT Shorts Safe Zones", category: "View", run: () => setSafeZones((s) => !s) },
    ],
    [handleRenderCheckFrame, handleAutoBalanceColor, handleTranscribe, handleTrimSilence]
  );

  return (
    <div className="studio-shell">
      <TopBar
        projects={projects}
        activeProject={activeProject}
        connectors={connectors}
        safeZones={safeZones}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        logs={logs}
        onSelectProject={async (id) => {
          const proj = await api.activateProject(id);
          setActiveProject(proj);
          setCurrentTime(0);
          setSelectedClipId(null);
          setShowStillPreview(false);
          setStillPreview(proj.lastPreview || null);
          setPreviewJob(null);
          setBypassColor(false);
          setColorDiagnosis(null);
          setColorRenderPending(false);
          if (proj.video && (proj.timeline?.length > 0 || proj.colorGrade?.enabled) && !proj.livePreview) {
            scheduleLivePreview(proj.id, 150);
          }
        }}
        onNewProject={async () => {
          const created = await api.createProject(`Reel ${projects.length + 1}`);
          await refreshProjects(created.id);
          setCurrentTime(0);
          setSelectedClipId(null);
          setPreviewJob(null);
          setStillPreview(null);
          setShowStillPreview(false);
          setBypassColor(false);
          setColorDiagnosis(null);
          setColorRenderPending(false);
        }}
        onDeleteProject={async (id) => {
          try {
            const deletedName = projects.find((p) => p.id === id)?.name || "project";
            const res = await api.deleteProject(id);
            await refreshProjects(res.activeProjectId);
            setCurrentTime(0);
            setSelectedClipId(null);
            setPreviewJob(null);
            setStillPreview(null);
            setShowStillPreview(false);
            setBypassColor(false);
            setColorDiagnosis(null);
            setColorRenderPending(false);
            showToast(`Deleted "${deletedName}"`, "info");
          } catch (err) {
            showToast(err instanceof Error ? err.message : "Could not delete project", "error");
          }
        }}
        onToggleSafeZones={() => setSafeZones((s) => !s)}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenConnectors={() => setConnectorsOpen(true)}
        onOpenExport={() => setExportOpen(true)}
      />

      <main
        className="studio-main"
        style={{ gridTemplateColumns: `${leftWidth}px 5px minmax(0, 1fr) 5px ${rightWidth}px` }}
      >
        <EffectsLibrary
          categories={categories}
          effects={effects}
          templates={templates}
          timeline={activeProject?.timeline || []}
          hasVideo={Boolean(activeProject?.video)}
          onAddEffectAtPlayhead={(fxId) => addEffect(fxId)}
          onRemoveEffectByFx={(fxId) => {
            if (!activeProject) return;
            const matches = activeProject.timeline.filter((c) => c.fx === fxId);
            const target = matches[matches.length - 1];
            if (target) {
              handleDeleteClip(target.id);
              showToast(`Removed ${effectsById[fxId]?.name || fxId}`);
            }
          }}
          onApplyTemplate={handleApplyTemplate}
        />

        <div
          className="split-resizer-v"
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize Effects Library"
          onMouseDown={(e) => startResize("left", e.clientX)}
        />

        <div
          className="center-workspace"
          style={{ gridTemplateRows: `minmax(0, 1fr) 5px ${timelineHeight}px` }}
        >
          <VideoStage
            project={activeProject}
            videoRef={videoRef}
            currentTime={currentTime}
            isPlaying={isPlaying}
            safeZones={safeZones}
            showStillPreview={showStillPreview}
            stillPreview={stillPreview}
            isRenderingPreview={isRenderingPreview}
            previewJob={previewJob}
            previewMode={previewMode}
            colorGrade={activeProject?.colorGrade || DEFAULT_COLOR_GRADE}
            bypassColor={bypassColor}
            colorRenderPending={colorRenderPending}
            isUploading={isUploading}
            activeClips={activeClipsAtPlayhead}
            selectedClip={selectedClip}
            effectsById={effectsById}
            onTogglePlay={handleTogglePlay}
            onSeek={handleSeek}
            onUploadFile={async (file) => {
              setIsUploading(true);
              try {
                const targetProj = activeProject || (await api.createProject(file.name.replace(/\.[^.]+$/, "")));
                const updated = await api.uploadVideo(targetProj.id, file);
                setActiveProject(updated);
                await refreshProjects(updated.id);
                showToast(`Loaded ${updated.video?.filename} (${updated.video?.aspectLabel})`, "success");
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Upload failed", "error");
              } finally {
                setIsUploading(false);
              }
            }}
            onImportPath={async (path) => {
              setIsUploading(true);
              try {
                const targetProj = activeProject || (await api.createProject("Imported Reel"));
                const updated = await api.importVideoPath(targetProj.id, path);
                setActiveProject(updated);
                await refreshProjects(updated.id);
                showToast(`Linked ${updated.video?.filename}`, "success");
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Path import failed", "error");
              } finally {
                setIsUploading(false);
              }
            }}
            onDropEffect={(fxId) => addEffect(fxId)}
            onRenderCheckFrame={() => handleRenderCheckFrame()}
            onToggleStillPreview={() => setShowStillPreview((s) => !s)}
            onTogglePreviewMode={() => setPreviewMode((m) => (m === "fx" ? "raw" : "fx"))}
            onUploadMediaPack={async (files) => {
              if (!activeProject) return;
              try {
                const updated = await api.uploadMediaPack(activeProject.id, `Covers Pack ${(activeProject.mediaPacks?.length || 0) + 1}`, files);
                setActiveProject(updated);
                showToast(`Added ${files.length} media assets`, "success");
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Media pack upload failed", "error");
              }
            }}
            onUpdateClipOptions={handleUpdateClipOptions}
            onTimeSync={setCurrentTime}
            onPlayingSync={(playing) => {
              setIsPlaying(playing);
              if (playing) setShowStillPreview(false);
            }}
          />

          <div
            className="split-resizer-h"
            role="separator"
            aria-orientation="horizontal"
            title="Drag to resize Timeline height"
            onMouseDown={(e) => startResize("timeline", e.clientY)}
          />

          <Timeline
            project={activeProject}
            currentTime={currentTime}
            selectedClipId={selectedClipId}
            effectsById={effectsById}
            isTranscribing={isTranscribing}
            isTrimmingSilence={isTrimmingSilence}
            onSeek={handleSeek}
            onSelectClip={setSelectedClipId}
            onDropNewEffect={(fxId, start, lane) => addEffect(fxId, start, lane)}
            onUpdateClips={(next, commit = true, undoBase) => {
              if (commit) commitTimeline(next, true, undoBase);
              else setActiveProject((p) => (p ? { ...p, timeline: next } : p));
            }}
            onDeleteClip={handleDeleteClip}
            onDeleteSelected={() => selectedClipId && handleDeleteClip(selectedClipId)}
            onTranscribe={handleTranscribe}
            onTrimSilence={handleTrimSilence}
            onRestoreOriginal={async () => {
              if (!activeProject) return;
              try {
                const restored = await api.restoreOriginalVideo(activeProject.id);
                setActiveProject(restored);
                setStillPreview(null);
                setShowStillPreview(false);
                showToast("Restored original uncut video");
                if (restored.video && restored.timeline.length > 0) {
                  scheduleLivePreview(restored.id, 150);
                }
              } catch (err) {
                showToast(err instanceof Error ? err.message : "Could not restore original video", "error");
              }
            }}
            onToggleLaneHidden={async (laneId) => {
              if (!activeProject) return;
              const cur = new Set(activeProject.hiddenLanes || []);
              if (cur.has(laneId)) cur.delete(laneId);
              else cur.add(laneId);
              const updated = await api.patchProject(activeProject.id, { hiddenLanes: Array.from(cur) });
              setActiveProject(updated);
              if (updated.video) scheduleLivePreview(updated.id, 150);
            }}
            onToggleLaneLocked={async (laneId) => {
              if (!activeProject) return;
              const cur = new Set(activeProject.lockedLanes || []);
              if (cur.has(laneId)) cur.delete(laneId);
              else cur.add(laneId);
              const updated = await api.patchProject(activeProject.id, { lockedLanes: Array.from(cur) });
              setActiveProject(updated);
            }}
            onChangeCaptionStyle={async (style: CaptionStyle) => {
              if (!activeProject) return;
              const updated = await api.patchProject(activeProject.id, { captionStyle: style });
              setActiveProject(updated);
              showToast(`Captions: ${style}`);
              if (updated.video) scheduleLivePreview(updated.id, 150);
            }}
            onToggleSfx={async () => {
              if (!activeProject) return;
              const nextVal = !(activeProject.sfxEnabled !== false);
              const updated = await api.patchProject(activeProject.id, { sfxEnabled: nextVal });
              setActiveProject(updated);
              showToast(nextVal ? "Auto-SFX enabled" : "Auto-SFX muted");
              if (updated.video) scheduleLivePreview(updated.id, 150);
            }}
          />
        </div>

        <div
          className="split-resizer-v"
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize Inspector"
          onMouseDown={(e) => startResize("right", e.clientX)}
        />

        <RightPanel
          project={activeProject}
          selectedClip={selectedClip}
          effectsById={effectsById}
          connectors={connectors}
          selectedProvider={selectedProvider}
          selectedModel={selectedModel}
          inspectorTab={inspectorTab}
          onChangeInspectorTab={setInspectorTab}
          colorPresets={colorPresets}
          bypassColor={bypassColor}
          isGradingAi={isGradingAi}
          colorDiagnosis={colorDiagnosis}
          onChangeColorGrade={handleUpdateColorGrade}
          onAutoBalanceColor={handleAutoBalanceColor}
          onAiColorGrade={handleAiColorGrade}
          onToggleBypassColor={() => setBypassColor((b) => !b)}
          onUploadLut={handleUploadLut}
          isPrompting={isPrompting}
          aiDiff={aiDiff}
          onDismissDiff={() => setAiDiff(null)}
          onRevertDiff={() => {
            if (!aiDiff) return;
            commitTimeline(aiDiff.prevTimeline, false);
            setAiDiff(null);
            showToast("Reverted AI changes");
          }}
          onChangeProviderModel={(p, m) => {
            setSelectedProvider(p);
            setSelectedModel(m);
            api.saveConnectors({ activeProvider: p, activeModel: m }).then(setConnectors).catch(() => {});
          }}
          onOpenConnectors={() => setConnectorsOpen(true)}
          onUpdateClip={handleUpdateClip}
          onDuplicateClip={handleDuplicateClip}
          onDeleteClip={handleDeleteClip}
          onRenderCheckFrameAt={(t) => {
            handleSeek(t);
            handleRenderCheckFrame(t);
          }}
          onRunPrompt={handleRunPrompt}
          onSeek={handleSeek}
          onUploadMediaPack={async (files) => {
            if (!activeProject) return;
            try {
              const updated = await api.uploadMediaPack(activeProject.id, `Covers Pack ${(activeProject.mediaPacks?.length || 0) + 1}`, files);
              setActiveProject(updated);
              showToast(`Added ${files.length} media assets`, "success");
            } catch (err) {
              showToast(err instanceof Error ? err.message : "Media pack upload failed", "error");
            }
          }}
          onDeleteMediaPack={async (packId) => {
            if (!activeProject) return;
            try {
              const updated = await api.deleteMediaPack(activeProject.id, packId);
              setActiveProject(updated);
            } catch (err) {
              showToast(err instanceof Error ? err.message : "Failed to delete media pack", "error");
            }
          }}
          onChangeCaptionStyle={async (style: CaptionStyle) => {
            if (!activeProject) return;
            const updated = await api.patchProject(activeProject.id, { captionStyle: style });
            setActiveProject(updated);
            if (updated.video) scheduleLivePreview(updated.id, 150);
          }}
          onToggleSfx={async () => {
            if (!activeProject) return;
            const updated = await api.patchProject(activeProject.id, { sfxEnabled: !(activeProject.sfxEnabled !== false) });
            setActiveProject(updated);
            if (updated.video) scheduleLivePreview(updated.id, 150);
          }}
        />
      </main>

      {statusToast && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "fixed",
            bottom: 18,
            left: "50%",
            transform: "translateX(-50%)",
            background: "rgba(22, 25, 36, 0.92)",
            backdropFilter: "blur(18px)",
            border: "1px solid var(--border-strong)",
            padding: "7px 14px",
            borderRadius: 999,
            fontSize: 12.5,
            boxShadow: "0 10px 30px rgba(0,0,0,0.6)",
            zIndex: 40,
          }}
        >
          {statusToast}
        </div>
      )}

      <CommandPalette
        open={paletteOpen}
        effects={effects}
        templates={templates}
        actions={paletteActions}
        hasVideo={Boolean(activeProject?.video)}
        onClose={() => setPaletteOpen(false)}
        onAddEffect={(fxId) => addEffect(fxId)}
        onApplyTemplate={handleApplyTemplate}
      />

      <ConnectorDialog
        open={connectorsOpen}
        connectors={connectors}
        onClose={() => setConnectorsOpen(false)}
        onSaved={(next) => {
          setConnectors(next);
          setSelectedProvider(next.activeProvider);
          setSelectedModel(next.activeModel);
        }}
      />

      <ExportDialog
        open={exportOpen}
        project={activeProject}
        onClose={() => setExportOpen(false)}
        onExportComplete={() => activeProject && refreshProjects(activeProject.id)}
      />
    </div>
  );
}
