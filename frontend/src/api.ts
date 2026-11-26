import type {
  ColorGradeConfig,
  ColorScopes,
  ConnectorsState,
  EffectCatalogItem,
  JobStatus,
  PreviewInfo,
  ReelTemplate,
  StudioProject,
  TimelineClip,
} from "./types";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) msg = String(data.detail);
    } catch {
      // ignore non-json
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getCatalog: () =>
    req<{ categories: string[]; effects: EffectCatalogItem[]; templates: ReelTemplate[] }>("/api/catalog"),

  listProjects: () =>
    req<{ activeProjectId: string; projects: StudioProject[] }>("/api/projects"),

  createProject: (name: string) =>
    req<StudioProject>("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }),

  getProject: (id: string) => req<StudioProject>(`/api/projects/${id}`),

  activateProject: (id: string) =>
    req<StudioProject>(`/api/projects/${id}/activate`, { method: "POST" }),

  deleteProject: (id: string) =>
    req<{ ok: boolean; activeProjectId: string }>(`/api/projects/${id}`, { method: "DELETE" }),

  patchProject: (
    id: string,
    data: Partial<{
      name: string;
      activeMediaPackId: string | null;
      captionStyle: string;
      sfxEnabled: boolean;
      hiddenLanes: number[];
      lockedLanes: number[];
      colorGrade: ColorGradeConfig;
    }>
  ) =>
    req<StudioProject>(`/api/projects/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),

  getColorPresets: () =>
    req<{ presets: Record<string, ColorGradeConfig> }>("/api/color/presets"),

  analyzeColor: (id: string, apply = true) =>
    req<{ project: StudioProject; scopes: ColorScopes; grade: ColorGradeConfig; summary: string }>(
      `/api/projects/${id}/color/analyze`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apply }),
      }
    ),

  aiColorGrade: (
    id: string,
    payload: { prompt?: string; provider?: string; model?: string }
  ) =>
    req<{
      project: StudioProject;
      grade: ColorGradeConfig;
      scopes: ColorScopes;
      diagnosis: string;
      summary: string;
      usedVision: boolean;
      providerUsed: string;
      modelUsed: string;
    }>(`/api/projects/${id}/color/ai-grade`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  uploadLut: (id: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req<StudioProject>(`/api/projects/${id}/color/lut`, { method: "POST", body: fd });
  },

  trimSilence: (id: string) =>
    req<{ trimmed: boolean; savedSeconds: number; segmentsKept?: number; project: StudioProject }>(
      `/api/projects/${id}/trim-silence`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
    ),

  restoreOriginalVideo: (id: string) =>
    req<StudioProject>(`/api/projects/${id}/restore-original-video`, { method: "POST" }),

  saveTimeline: (id: string, timeline: TimelineClip[]) =>
    req<StudioProject>(`/api/projects/${id}/timeline`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timeline }),
    }),

  uploadVideo: (id: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req<StudioProject>(`/api/projects/${id}/video`, { method: "POST", body: fd });
  },

  importVideoPath: (id: string, path: string) =>
    req<StudioProject>(`/api/projects/${id}/video-path`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    }),

  uploadMediaPack: (id: string, name: string, files: File[]) => {
    const fd = new FormData();
    fd.append("name", name);
    for (const f of files) fd.append("files", f);
    return req<StudioProject>(`/api/projects/${id}/media-packs`, { method: "POST", body: fd });
  },

  deleteMediaPack: (id: string, packId: string) =>
    req<StudioProject>(`/api/projects/${id}/media-packs/${packId}`, { method: "DELETE" }),

  renderPreview: (id: string, timestamp: number) =>
    req<PreviewInfo>(`/api/projects/${id}/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timestamp }),
    }),

  startPreviewVideo: (id: string) =>
    req<JobStatus>(`/api/projects/${id}/preview-video`, { method: "POST" }),

  transcribe: (id: string) =>
    req<JobStatus>(`/api/projects/${id}/transcribe`, { method: "POST" }),

  startExport: (id: string, resolution: "1080p" | "4k") =>
    req<JobStatus>(`/api/projects/${id}/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolution }),
    }),

  revealExport: (id: string, filename: string) =>
    req<{ ok: boolean; path: string }>(`/api/projects/${id}/exports/${encodeURIComponent(filename)}/reveal`, {
      method: "POST",
    }),

  getJob: (jobId: string) => req<JobStatus>(`/api/jobs/${jobId}`),

  cancelJob: (jobId: string) =>
    req<JobStatus>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }),

  subscribeJobEvents: (jobId: string, onUpdate: (job: JobStatus) => void): (() => void) => {
    let closed = false;
    let pollTimer: number | null = null;
    const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);

    const startPolling = () => {
      if (closed || pollTimer !== null) return;
      pollTimer = window.setInterval(async () => {
        if (closed) return;
        try {
          const job = await req<JobStatus>(`/api/jobs/${encodeURIComponent(jobId)}`);
          onUpdate(job);
          if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
            cleanup();
          }
        } catch {
          // ignore transient poll errors
        }
      }, 450);
    };

    const cleanup = () => {
      closed = true;
      es.close();
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    es.onmessage = (ev) => {
      if (closed) return;
      try {
        const job = JSON.parse(ev.data) as JobStatus;
        onUpdate(job);
        if (job.status === "done" || job.status === "error" || job.status === "cancelled") {
          cleanup();
        }
      } catch {
        // ignore parse errors
      }
    };
    es.onerror = () => {
      es.close();
      startPolling();
    };
    return cleanup;
  },

  subscribeProjectEvents: (projectId: string, onProject: (proj: StudioProject) => void): (() => void) => {
    const es = new EventSource(`/api/projects/${encodeURIComponent(projectId)}/events`);
    es.onmessage = (ev) => {
      try {
        const payload = JSON.parse(ev.data) as { type: string; project?: StudioProject };
        if (payload.type === "project_updated" && payload.project) {
          onProject(payload.project);
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  },

  getConnectors: () => req<ConnectorsState>("/api/connectors"),

  saveConnectors: (data: Partial<ConnectorsState>) =>
    req<ConnectorsState>("/api/connectors", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),

  deleteConnector: (providerId: string) =>
    req<ConnectorsState>(`/api/connectors/${encodeURIComponent(providerId)}`, {
      method: "DELETE",
    }),

  testConnector: (payload: { provider: string; apiKey?: string; baseUrl?: string; model?: string }) =>
    req<{ ok: boolean; message: string; models?: string[] }>("/api/connectors/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  getMcpConfig: () =>
    req<{
      activeProjectId: string | null;
      pythonPath: string;
      serverPath: string;
      claudeDesktopConfigPath: string;
      snippet: Record<string, unknown>;
    }>("/api/mcp-config"),

  aiPrompt: (
    id: string,
    payload: { prompt: string; provider?: string; model?: string; selectedClipId?: string | null; apply?: boolean }
  ) =>
    req<{ summary: string; timeline: TimelineClip[]; providerUsed: string; modelUsed: string }>(
      `/api/projects/${id}/ai-prompt`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    ),
};
