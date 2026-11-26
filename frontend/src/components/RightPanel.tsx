import { useState } from "react";
import { Check, Copy, Cpu, ImagePlus, Palette, RotateCcw, Send, Sliders, Sparkles, Trash2, Volume2, Wand2 } from "lucide-react";
import { ColorLabPanel, DEFAULT_COLOR_GRADE } from "./ColorLabPanel";
import type {
  CaptionStyle,
  ColorGradeConfig,
  ConnectorsState,
  EffectCatalogItem,
  StudioProject,
  TimelineClip,
} from "../types";

export interface AiDiffSummary {
  summary: string;
  providerUsed: string;
  modelUsed: string;
  added: string[];
  modified: string[];
  removed: string[];
  prevTimeline: TimelineClip[];
}

interface RightPanelProps {
  project: StudioProject | null;
  selectedClip: TimelineClip | null;
  effectsById: Record<string, EffectCatalogItem>;
  connectors: ConnectorsState | null;
  selectedProvider: string;
  selectedModel: string;
  inspectorTab: "customize" | "color" | "ai";
  onChangeInspectorTab: (tab: "customize" | "color" | "ai") => void;
  colorPresets: Record<string, ColorGradeConfig>;
  bypassColor: boolean;
  isGradingAi: boolean;
  colorDiagnosis: { diagnosis: string; summary: string; usedVision?: boolean; modelUsed?: string } | null;
  onChangeColorGrade: (next: ColorGradeConfig, commit: boolean) => void;
  onAutoBalanceColor: () => void;
  onAiColorGrade: (prompt: string) => void;
  onToggleBypassColor: () => void;
  onUploadLut: (file: File) => void;
  isPrompting: boolean;
  aiDiff: AiDiffSummary | null;
  onDismissDiff: () => void;
  onRevertDiff: () => void;
  onChangeProviderModel: (provider: string, model: string) => void;
  onOpenConnectors: () => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, commit?: boolean) => void;
  onDuplicateClip: (clipId: string) => void;
  onDeleteClip: (clipId: string) => void;
  onRenderCheckFrameAt: (t: number) => void;
  onRunPrompt: (prompt: string) => void;
  onSeek: (t: number) => void;
  onUploadMediaPack: (files: File[]) => void;
  onDeleteMediaPack: (packId: string) => void;
  onChangeCaptionStyle: (style: CaptionStyle) => void;
  onToggleSfx: () => void;
}

export function RightPanel({
  project,
  selectedClip,
  effectsById,
  connectors,
  selectedProvider,
  selectedModel,
  inspectorTab: tab,
  onChangeInspectorTab: setTab,
  colorPresets,
  bypassColor,
  isGradingAi,
  colorDiagnosis,
  onChangeColorGrade,
  onAutoBalanceColor,
  onAiColorGrade,
  onToggleBypassColor,
  onUploadLut,
  isPrompting,
  aiDiff,
  onDismissDiff,
  onRevertDiff,
  onChangeProviderModel,
  onOpenConnectors,
  onUpdateClip,
  onDuplicateClip,
  onDeleteClip,
  onRenderCheckFrameAt,
  onRunPrompt,
  onSeek,
  onUploadMediaPack,
  onDeleteMediaPack,
  onChangeCaptionStyle,
  onToggleSfx,
}: RightPanelProps) {
  const [promptText, setPromptText] = useState("");

  const fxMeta = selectedClip ? effectsById[selectedClip.fx] : null;
  const duration = project?.video?.duration || 30;
  const mediaPacks = project?.mediaPacks || [];
  const transcript = project?.transcript || [];
  const captionStyle = project?.captionStyle || "none";
  const sfxEnabled = project?.sfxEnabled !== false;

  const handleOptionChange = (key: string, val: string | number) => {
    if (!selectedClip) return;
    onUpdateClip(
      selectedClip.id,
      { options: { ...selectedClip.options, [key]: val } },
      true
    );
  };

  const providers = connectors?.providers || {};
  const activeProvObj = providers[selectedProvider];
  const modelChoices = activeProvObj?.models || [selectedModel];

  return (
    <aside className="panel panel-right" aria-label="Inspector and AI Director">
      <div className="panel-header">
        <div className="tab-row" role="tablist" aria-label="Inspector modes">
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === "customize"}
            onClick={() => setTab("customize")}
          >
            <Sliders size={12} style={{ marginRight: 4, verticalAlign: "-1px" }} aria-hidden="true" />
            Customize
          </button>
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === "color"}
            onClick={() => setTab("color")}
          >
            <Palette size={12} style={{ marginRight: 4, verticalAlign: "-1px" }} aria-hidden="true" />
            Color
          </button>
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === "ai"}
            onClick={() => setTab("ai")}
          >
            <Wand2 size={12} style={{ marginRight: 4, verticalAlign: "-1px" }} aria-hidden="true" />
            AI Director
          </button>
        </div>
      </div>

      {tab === "color" ? (
        <ColorLabPanel
          hasVideo={Boolean(project?.video)}
          grade={project?.colorGrade || DEFAULT_COLOR_GRADE}
          scopes={project?.colorScopes || null}
          presets={colorPresets}
          bypassColor={bypassColor}
          isGradingAi={isGradingAi}
          colorDiagnosis={colorDiagnosis}
          onChangeGrade={onChangeColorGrade}
          onAutoBalance={onAutoBalanceColor}
          onAiGrade={onAiColorGrade}
          onToggleBypass={onToggleBypassColor}
          onUploadLut={onUploadLut}
        />
      ) : tab === "customize" ? (
        <div className="inspector-body scroller">
          {!selectedClip || !fxMeta ? (
            <>
              <div className="card-box">
                <strong style={{ fontSize: 13 }}>No effect selected</strong>
                <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: 12 }}>
                  Drag an effect onto the timeline or click any effect block to customize text, colors, timing, zoom, and SFX. Use arrow keys (`←` / `→`) to nudge a selected clip.
                </p>
                <button type="button" className="btn btn-sm" onClick={() => setTab("ai")}>
                  <Wand2 size={13} aria-hidden="true" />
                  Customize via AI Prompt
                </button>
              </div>

              {/* Project Captions & Audio Settings */}
              <div className="card-box">
                <strong style={{ fontSize: 12.5 }}>Reels Captions &amp; Sound Design</strong>
                <div className="field-group">
                  <label htmlFor="proj-caption-style" className="field-label">Synced Word Captions Style</label>
                  <select
                    id="proj-caption-style"
                    value={captionStyle}
                    onChange={(e) => onChangeCaptionStyle(e.target.value as CaptionStyle)}
                  >
                    <option value="none">Off (No burned captions)</option>
                    <option value="pop-word">Pop Word (Hormozi / Viral Yellow)</option>
                    <option value="highlight-pill">Highlight Pill (Glass Bar)</option>
                    <option value="clean-sub">Clean Subtitle</option>
                  </select>
                  {captionStyle !== "none" && transcript.length === 0 && (
                    <span style={{ fontSize: 11, color: "var(--warning)" }}>
                      Click &ldquo;Transcribe Words&rdquo; on the timeline to generate timestamps for captions.
                    </span>
                  )}
                </div>

                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, cursor: "pointer" }}>
                  <input type="checkbox" checked={sfxEnabled} onChange={onToggleSfx} />
                  Mix transition SFX (pop, whoosh, slam, chime) at effect starts
                </label>
              </div>
            </>
          ) : (
            <>
              <div className="card-box">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span className="fx-dot" style={{ background: fxMeta.accent }} />
                    <strong style={{ fontSize: 13.5 }}>{fxMeta.name}</strong>
                  </div>
                  <span className="tag-chip">{fxMeta.layer}</span>
                </div>
                <p style={{ margin: 0, fontSize: 11.5, color: "var(--text-secondary)" }}>{fxMeta.summary}</p>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-active"
                    onClick={() => onRenderCheckFrameAt((selectedClip.start + selectedClip.end) / 2)}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    Preview Mid-Frame
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onDuplicateClip(selectedClip.id)}
                    title="Duplicate clip"
                  >
                    <Copy size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-soft"
                    onClick={() => onDeleteClip(selectedClip.id)}
                    title="Remove effect"
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Timing, Lane & SFX */}
              <div className="card-box">
                <div className="row-2">
                  <div className="field-group">
                    <label htmlFor="clip-start" className="field-label">Start (s)</label>
                    <input
                      id="clip-start"
                      type="number"
                      min={0}
                      max={Math.max(0, selectedClip.end - 0.2)}
                      step={0.1}
                      value={selectedClip.start}
                      onChange={(e) => {
                        const raw = e.target.valueAsNumber;
                        if (!Number.isFinite(raw)) return;
                        const s = Math.max(0, Math.min(selectedClip.end - 0.2, raw));
                        onUpdateClip(selectedClip.id, { start: Number(s.toFixed(2)) }, true);
                      }}
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor="clip-end" className="field-label">End (s)</label>
                    <input
                      id="clip-end"
                      type="number"
                      min={selectedClip.start + 0.2}
                      max={duration}
                      step={0.1}
                      value={selectedClip.end}
                      onChange={(e) => {
                        const raw = e.target.valueAsNumber;
                        if (!Number.isFinite(raw)) return;
                        const en = Math.min(duration, Math.max(selectedClip.start + 0.2, raw));
                        onUpdateClip(selectedClip.id, { end: Number(en.toFixed(2)) }, true);
                      }}
                    />
                  </div>
                </div>

                <div className="row-2">
                  <div className="field-group">
                    <label htmlFor="clip-lane" className="field-label">Track Lane</label>
                    <select
                      id="clip-lane"
                      value={selectedClip.lane}
                      onChange={(e) => onUpdateClip(selectedClip.id, { lane: Number(e.target.value) }, true)}
                    >
                      <option value={0}>Camera</option>
                      <option value={1}>Grade</option>
                      <option value={2}>Overlays</option>
                    </select>
                  </div>
                  <div className="field-group">
                    <label htmlFor="clip-sfx" className="field-label">
                      <Volume2 size={11} style={{ verticalAlign: "-1px", marginRight: 3 }} aria-hidden="true" />
                      Entry SFX
                    </label>
                    <select
                      id="clip-sfx"
                      value={String(selectedClip.options?.sfx || "auto")}
                      onChange={(e) => handleOptionChange("sfx", e.target.value)}
                    >
                      <option value="auto">Auto (Matched)</option>
                      <option value="none">None (Silent)</option>
                      <option value="pop">Pop</option>
                      <option value="whoosh">Whoosh</option>
                      <option value="slam">Slam</option>
                      <option value="tick">Tick</option>
                      <option value="chime">Chime</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Dynamic Effect Parameters */}
              {fxMeta.options.length > 0 && (
                <div className="card-box">
                  <strong style={{ fontSize: 12.5 }}>Effect Parameters</strong>
                  {fxMeta.options.map((opt) => {
                    const val = selectedClip.options?.[opt.key] ?? opt.default;
                    const inputId = `opt-${selectedClip.id}-${opt.key}`;

                    if (opt.type === "pipe_list") {
                      const linesVal = String(val ?? "").split("|").join("\n");
                      return (
                        <div key={opt.key} className="field-group">
                          <label htmlFor={inputId} className="field-label">{opt.label} (one per line)</label>
                          <textarea
                            id={inputId}
                            rows={3}
                            value={linesVal}
                            onChange={(e) =>
                              handleOptionChange(opt.key, e.target.value.split("\n").join("|"))
                            }
                          />
                        </div>
                      );
                    }

                    if (opt.type === "color") {
                      const hex = String(val || opt.default || "#FFFFFF");
                      return (
                        <div key={opt.key} className="field-group">
                          <label htmlFor={inputId} className="field-label">{opt.label}</label>
                          <div className="color-row">
                            <input
                              type="color"
                              aria-label={`${opt.label} color picker`}
                              value={/^#[0-9a-fA-F]{6}$/.test(hex) ? hex : "#ffffff"}
                              onChange={(e) => handleOptionChange(opt.key, e.target.value.toUpperCase())}
                            />
                            <input
                              id={inputId}
                              type="text"
                              value={hex}
                              onChange={(e) => handleOptionChange(opt.key, e.target.value)}
                              style={{ flex: 1 }}
                            />
                          </div>
                        </div>
                      );
                    }

                    if (opt.type === "number") {
                      return (
                        <div key={opt.key} className="field-group">
                          <label htmlFor={inputId} className="field-label">
                            {opt.label}: <strong>{val}</strong>
                          </label>
                          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                            <input
                              type="range"
                              aria-label={`${opt.label} slider`}
                              min={opt.min ?? 0}
                              max={opt.max ?? 10}
                              step={opt.step ?? 0.1}
                              value={Number(val)}
                              onChange={(e) => handleOptionChange(opt.key, Number(e.target.value))}
                              style={{ flex: 1, padding: 0, border: "none", background: "transparent", boxShadow: "none" }}
                            />
                            <input
                              id={inputId}
                              type="number"
                              min={opt.min}
                              max={opt.max}
                              step={opt.step ?? 0.1}
                              value={Number(val)}
                              onChange={(e) => {
                                const raw = e.target.valueAsNumber;
                                if (!Number.isFinite(raw)) return;
                                handleOptionChange(opt.key, raw);
                              }}
                              style={{ width: 74 }}
                            />
                          </div>
                        </div>
                      );
                    }

                    if (opt.type === "select") {
                      return (
                        <div key={opt.key} className="field-group">
                          <label htmlFor={inputId} className="field-label">{opt.label}</label>
                          <select
                            id={inputId}
                            value={String(val)}
                            onChange={(e) => handleOptionChange(opt.key, e.target.value)}
                          >
                            {(opt.choices || []).map((ch) => (
                              <option key={ch} value={ch}>
                                {ch}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    }

                    if (opt.type === "images") {
                      return (
                        <div key={opt.key} className="field-group">
                          <label htmlFor={inputId} className="field-label">{opt.label}</label>
                          <select
                            id={inputId}
                            value={String(val || "")}
                            onChange={(e) => handleOptionChange(opt.key, e.target.value)}
                          >
                            <option value="">Auto (Video Frame Cutouts)</option>
                            {mediaPacks.map((pack) => (
                              <option key={pack.id} value={pack.id}>
                                {pack.name} ({pack.files.length} items)
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    }

                    return (
                      <div key={opt.key} className="field-group">
                        <label htmlFor={inputId} className="field-label">{opt.label}</label>
                        <input
                          id={inputId}
                          type="text"
                          value={String(val ?? "")}
                          onChange={(e) => handleOptionChange(opt.key, e.target.value)}
                        />
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Media Packs Manager */}
              <div className="card-box">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <strong style={{ fontSize: 12 }}>Reel Covers &amp; B-Roll Packs</strong>
                  <label className="btn btn-sm" style={{ cursor: "pointer" }}>
                    <ImagePlus size={12} aria-hidden="true" />
                    Upload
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
                </div>
                {mediaPacks.length === 0 ? (
                  <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    No custom covers uploaded yet. Effects sample frames from your video until you upload a pack.
                  </span>
                ) : (
                  mediaPacks.map((p) => (
                    <div key={p.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12 }}>
                      <span>{p.name} ({p.files.length})</span>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => onDeleteMediaPack(p.id)} aria-label={`Delete ${p.name}`}>
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="inspector-body scroller">
          {/* Model Selector Card */}
          <div className="card-box">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <strong style={{ fontSize: 12.5 }}>Model Selector</strong>
              <button type="button" className="btn btn-sm" onClick={onOpenConnectors}>
                <Cpu size={12} aria-hidden="true" />
                Connect Models
              </button>
            </div>

            <div className="field-group">
              <label htmlFor="ai-provider-select" className="field-label">Provider</label>
              <select
                id="ai-provider-select"
                value={selectedProvider}
                onChange={(e) => {
                  const pid = e.target.value;
                  const defModel = providers[pid]?.model || providers[pid]?.models?.[0] || "";
                  onChangeProviderModel(pid, defModel);
                }}
              >
                {Object.entries(providers).map(([pid, p]) => (
                  <option key={pid} value={pid}>
                    {p.label} {pid !== "local" && pid !== "ollama" ? (p.hasKey ? "✓" : "(No Key)") : ""}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="ai-model-select" className="field-label">Model</label>
              <select
                id="ai-model-select"
                value={selectedModel}
                onChange={(e) => onChangeProviderModel(selectedProvider, e.target.value)}
              >
                {modelChoices.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Prompt Editor */}
          <form
            className="card-box"
            onSubmit={(e) => {
              e.preventDefault();
              if (promptText.trim()) onRunPrompt(promptText.trim());
            }}
          >
            <label htmlFor="ai-director-prompt" className="field-label">
              Customize Timeline via Prompt
            </label>
            <textarea
              id="ai-director-prompt"
              rows={4}
              placeholder="e.g. Add locked-on from 0 to 3s, spotlight when I say 'magic' with word STUDIO, and comment-box at the end typing REELS"
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={isPrompting || !promptText.trim()}>
              <Send size={13} aria-hidden="true" />
              {isPrompting ? "Generating Effects Plan..." : "Apply Prompt to Timeline"}
            </button>
          </form>

          {/* AI Diff Review Card */}
          {aiDiff && (
            <div className="card-box" style={{ borderColor: "rgba(56, 189, 248, 0.4)" }} role="status" aria-live="polite">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <strong style={{ fontSize: 12.5, color: "var(--info)" }}>AI Changes Applied</strong>
                <span className="tag-chip">{aiDiff.providerUsed}</span>
              </div>
              <div style={{ fontSize: 12 }}>{aiDiff.summary}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                {aiDiff.added.map((a, i) => (
                  <span key={`a_${i}`} style={{ color: "var(--success)" }}>+ Added {a}</span>
                ))}
                {aiDiff.modified.map((m, i) => (
                  <span key={`m_${i}`} style={{ color: "var(--warning)" }}>~ Updated {m}</span>
                ))}
                {aiDiff.removed.map((r, i) => (
                  <span key={`r_${i}`} style={{ color: "var(--danger)" }}>− Removed {r}</span>
                ))}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="btn btn-sm btn-primary" onClick={onDismissDiff}>
                  <Check size={12} aria-hidden="true" />
                  Keep
                </button>
                <button type="button" className="btn btn-sm btn-danger-soft" onClick={onRevertDiff}>
                  <RotateCcw size={12} aria-hidden="true" />
                  Revert
                </button>
              </div>
            </div>
          )}

          {/* Quick Prompt Starters */}
          <div className="card-box">
            <strong style={{ fontSize: 12 }}>Quick Prompts</strong>
            {[
              "Apply Hook + Proof + CTA preset",
              "Add spotlight from 2 to 5s with text STUDIO",
              "Add orbit from 3 to 6s, then reject-stamp at 6s",
              "Change selected text to 'STOP SCROLLING' in #FF6B4A",
            ].map((sample) => (
              <button
                key={sample}
                type="button"
                className="btn btn-sm"
                style={{ justifyContent: "flex-start", textAlign: "left", whiteSpace: "normal", height: "auto", padding: "6px 8px" }}
                onClick={() => setPromptText(sample)}
              >
                {sample}
              </button>
            ))}
          </div>

          {/* Clickable Word Transcript */}
          {transcript.length > 0 && (
            <div className="card-box">
              <strong style={{ fontSize: 12 }}>Transcript ({transcript.length} words)</strong>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4, maxHeight: 170, overflowY: "auto" }} className="scroller">
                {transcript.map((w, i) => (
                  <button
                    key={`${i}_${w.s}`}
                    type="button"
                    className="cat-pill"
                    onClick={() => onSeek(w.s)}
                    title={`Jump to ${w.s.toFixed(2)}s`}
                  >
                    {w.w}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
