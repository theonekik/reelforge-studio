export type OptionKind = "text" | "pipe_list" | "color" | "number" | "select" | "images";

export interface EffectOptionSchema {
  key: string;
  label: string;
  type: OptionKind;
  default: string | number;
  min?: number;
  max?: number;
  step?: number;
  choices?: string[];
}

export interface EffectCatalogItem {
  id: string;
  num: number;
  name: string;
  category: string;
  layer: "camera" | "grade" | "split" | "behind" | "foreground";
  defaultDuration: number;
  supportsImages: boolean;
  accent: string;
  summary: string;
  options: EffectOptionSchema[];
}

export interface ReelTemplate {
  id: string;
  name: string;
  description: string;
  items: Array<{ fx: string; start: number; end: number; [key: string]: unknown }>;
}

export interface TimelineClip {
  id: string;
  fx: string;
  start: number;
  end: number;
  lane: number;
  options: Record<string, string | number>;
}

export interface WordTimestamp {
  w: string;
  s: number;
  e: number;
}

export interface MediaPack {
  id: string;
  name: string;
  path: string;
  files: string[];
}

export interface ExportRecord {
  id: string;
  filename: string;
  path: string;
  url: string;
  resolution: "1080p" | "4k";
  width: number;
  height: number;
  orientation: "vertical" | "horizontal";
  sizeBytes: number;
  createdAt: number;
}

export interface VideoMeta {
  filename: string;
  path: string;
  url: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  orientation: "vertical" | "horizontal";
  hasAudio: boolean;
  aspectLabel: string;
  exportTargets: {
    "1080p": { width: number; height: number };
    "4k": { width: number; height: number };
  };
}

export interface PreviewInfo {
  filename: string;
  timestamp: number;
  url: string;
  createdAt: number;
}

export interface LivePreviewInfo {
  filename: string;
  url: string;
  effectsCount: number;
  colorHash?: string;
  createdAt: number;
}

export interface ColorGradeConfig {
  enabled: boolean;
  preset: string;
  temperature: number;
  tint: number;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  vibrance: number;
  saturation: number;
  skinProtect: number;
  vignette: number;
  halation: number;
  sharpness: number;
  shadowsTint: string;
  shadowsMix: number;
  midtonesTint: string;
  midtonesMix: number;
  highlightsTint: string;
  highlightsMix: number;
  lutPath: string;
  lutName: string;
  lutMix: number;
  logToRec709?: boolean;
  logBlackPoint?: number;
  logWhitePoint?: number;
  logChromaBoost?: number;
}

export interface ColorScopes {
  isLogProfile?: boolean;
  logBlackPoint?: number;
  logWhitePoint?: number;
  lumaMedian: number;
  p05: number;
  p95: number;
  dynamicRange: number;
  highlightClipPct: number;
  shadowCrushPct: number;
  avgSaturationPct: number;
  labA_greenMagenta: number;
  labB_blueYellow: number;
  skinLuma: number | null;
  recommendedEvDelta: number;
  whiteBalanceAssessment: string;
}

export type CaptionStyle = "none" | "pop-word" | "highlight-pill" | "clean-sub";

export interface StudioProject {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  video: VideoMeta | null;
  originalVideo?: VideoMeta | null;
  waveform: number[];
  timeline: TimelineClip[];
  transcript: WordTimestamp[];
  mediaPacks: MediaPack[];
  activeMediaPackId: string | null;
  colorGrade?: ColorGradeConfig | null;
  colorScopes?: ColorScopes | null;
  captionStyle?: CaptionStyle;
  sfxEnabled?: boolean;
  hiddenLanes?: number[];
  lockedLanes?: number[];
  exports: ExportRecord[];
  lastPreview: PreviewInfo | null;
  livePreview?: LivePreviewInfo | null;
}

export interface ProviderConfig {
  label: string;
  apiType?: "anthropic" | "gemini" | "openai" | "ollama" | "local";
  apiKey: string;
  hasKey: boolean;
  baseUrl: string;
  model: string;
  models: string[];
  custom?: boolean;
}

export interface ConnectorsState {
  activeProvider: string;
  activeModel: string;
  providers: Record<string, ProviderConfig>;
}

export interface JobStatus {
  id: string;
  type: "export" | "transcribe" | "preview_video";
  projectId: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  mode?: "raw" | "fx";
  phase: string;
  progress: number;
  resolution?: "1080p" | "4k";
  width?: number;
  height?: number;
  orientation?: "vertical" | "horizontal";
  outputFilename?: string;
  outputUrl?: string;
  export?: ExportRecord;
  wordCount?: number;
  error?: string | null;
}
