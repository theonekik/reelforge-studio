import { useState } from "react";
import { Activity, Eye, EyeOff, Palette, RotateCcw, Sparkles, Upload, X } from "lucide-react";
import type { ColorGradeConfig, ColorScopes } from "../types";

export const DEFAULT_COLOR_GRADE: ColorGradeConfig = {
  enabled: false,
  preset: "none",
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  vibrance: 0,
  saturation: 0,
  skinProtect: 65,
  vignette: 0,
  halation: 0,
  sharpness: 0,
  shadowsTint: "#000000",
  shadowsMix: 0,
  midtonesTint: "#000000",
  midtonesMix: 0,
  highlightsTint: "#000000",
  highlightsMix: 0,
  lutPath: "",
  lutName: "",
  lutMix: 80,
  logToRec709: false,
  logBlackPoint: 0.16,
  logWhitePoint: 0.84,
  logChromaBoost: 1.68,
};

const PRESET_CARDS: Array<{ id: string; label: string; swatch: string }> = [
  { id: "none", label: "Original", swatch: "#64748b" },
  { id: "rec709-punch", label: "Rec.709 Punch", swatch: "#38bdf8" },
  { id: "clean-studio", label: "Clean Studio", swatch: "#f8fafc" },
  { id: "kodak-warm", label: "Kodak Warm", swatch: "#f59e0b" },
  { id: "moody-teal", label: "Moody Teal", swatch: "#14b8a6" },
  { id: "matte-film", label: "Matte Film", swatch: "#a78bfa" },
  { id: "bw-cinema", label: "B&W Cinema", swatch: "#9ca3af" },
];

interface ColorLabPanelProps {
  hasVideo: boolean;
  grade: ColorGradeConfig;
  scopes: ColorScopes | null;
  presets: Record<string, ColorGradeConfig>;
  bypassColor: boolean;
  isGradingAi: boolean;
  colorDiagnosis: { diagnosis: string; summary: string; usedVision?: boolean; modelUsed?: string } | null;
  onChangeGrade: (next: ColorGradeConfig, commit: boolean) => void;
  onAutoBalance: () => void;
  onAiGrade: (prompt: string) => void;
  onToggleBypass: () => void;
  onUploadLut: (file: File) => void;
}

function SliderDial({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  unit = "",
  defaultVal = 0,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  defaultVal?: number;
  onChange: (val: number, commit: boolean) => void;
}) {
  return (
    <div className="field-group" style={{ gap: 3 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <label htmlFor={id} className="field-label" onDoubleClick={() => onChange(defaultVal, true)} title="Double-click label to reset">
          {label}
        </label>
        <span style={{ fontSize: 11, fontVariantNumeric: "tabular-nums", color: Math.abs(value - defaultVal) > 0.01 ? "var(--accent-hover)" : "var(--text-muted)" }}>
          {step < 1 ? value.toFixed(2) : Math.round(value)}
          {unit}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value), false)}
        onPointerUp={(e) => onChange(Number((e.target as HTMLInputElement).value), true)}
        onKeyUp={(e) => onChange(Number((e.target as HTMLInputElement).value), true)}
        style={{ padding: 0, border: "none", background: "transparent", boxShadow: "none" }}
      />
    </div>
  );
}

export function ColorLabPanel({
  hasVideo,
  grade,
  scopes,
  presets,
  bypassColor,
  isGradingAi,
  colorDiagnosis,
  onChangeGrade,
  onAutoBalance,
  onAiGrade,
  onToggleBypass,
  onUploadLut,
}: ColorLabPanelProps) {
  const [colorPrompt, setColorPrompt] = useState("");

  const patch = (fields: Partial<ColorGradeConfig>, commit: boolean) => {
    onChangeGrade({ ...grade, ...fields, enabled: true, preset: fields.preset ?? "custom" }, commit);
  };

  return (
    <div className="inspector-body scroller">
      {/* AI Vision Colorist + Scope Telemetry */}
      <div className="card-box">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Palette size={14} style={{ color: "var(--accent)" }} aria-hidden="true" />
            <strong style={{ fontSize: 12.5 }}>AI Colorist &amp; Scopes</strong>
          </div>
          {grade.enabled && (
            <button
              type="button"
              className={`btn btn-sm ${bypassColor ? "btn-active" : ""}`}
              onClick={onToggleBypass}
              title="Toggle Before / After grade comparison"
            >
              {bypassColor ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
              {bypassColor ? "Original" : "Graded"}
            </button>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onAiGrade(colorPrompt.trim());
          }}
          style={{ display: "flex", flexDirection: "column", gap: 6 }}
        >
          <input
            type="text"
            aria-label="Color grading direction"
            placeholder="Optional look: e.g. Apple clean studio, warm Kodak..."
            value={colorPrompt}
            onChange={(e) => setColorPrompt(e.target.value)}
            disabled={!hasVideo || isGradingAi}
          />
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              disabled={!hasVideo || isGradingAi}
              onClick={onAutoBalance}
              title="Analyze frame luminance, white balance, clipping & skin tones offline"
            >
              <Activity size={12} aria-hidden="true" />
              Auto Balance
            </button>
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              style={{ flex: 1 }}
              disabled={!hasVideo || isGradingAi}
              title="Send 6-frame contact sheet + measured scopes to connected Vision AI model"
            >
              <Sparkles size={12} aria-hidden="true" />
              {isGradingAi ? "Analyzing..." : "AI Grade"}
            </button>
          </div>
        </form>

        {scopes && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {scopes.isLogProfile && (
              <span className="tag-chip" style={{ color: "var(--accent-hover)", borderColor: "rgba(255, 110, 77, 0.45)" }}>
                LOG → REC.709 CST
              </span>
            )}
            <span className="tag-chip" title="White balance assessment">{scopes.whiteBalanceAssessment}</span>
            <span className="tag-chip">Mid {Math.round(scopes.lumaMedian * 100)}%</span>
            <span className="tag-chip">DR {Math.round(scopes.dynamicRange * 100)}%</span>
            {scopes.highlightClipPct > 0.5 && (
              <span className="tag-chip" style={{ color: "var(--warning)" }}>Clip {scopes.highlightClipPct}%</span>
            )}
            {scopes.skinLuma !== null && (
              <span className="tag-chip" style={{ color: "var(--success)" }}>Skin {Math.round(scopes.skinLuma * 100)}%</span>
            )}
          </div>
        )}

        {colorDiagnosis && (
          <div style={{ fontSize: 11.5, color: "var(--text-secondary)", lineHeight: 1.4, borderTop: "1px solid var(--border-subtle)", paddingTop: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 2 }}>
              <strong style={{ fontSize: 11, color: "var(--info)" }}>Colorist Report</strong>
              <span className="tag-chip">{colorDiagnosis.usedVision ? "Vision + Scopes" : "Pixel Scopes"}</span>
            </div>
            <div>{colorDiagnosis.summary}</div>
          </div>
        )}
      </div>

      {/* Curated Looks + .cube 3D LUT */}
      <div className="card-box">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong style={{ fontSize: 12 }}>Base Looks &amp; 3D LUT (.cube)</strong>
          {grade.enabled && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => onChangeGrade({ ...DEFAULT_COLOR_GRADE }, true)}
              title="Reset all color controls"
            >
              <RotateCcw size={11} aria-hidden="true" />
              Reset
            </button>
          )}
        </div>

        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11.5, cursor: "pointer", padding: "3px 0" }}>
          <input
            type="checkbox"
            checked={Boolean(grade.logToRec709)}
            disabled={!hasVideo}
            onChange={(e) => {
              const on = e.target.checked;
              onChangeGrade(
                {
                  ...grade,
                  enabled: on ? true : grade.enabled,
                  logToRec709: on,
                  logBlackPoint: grade.logBlackPoint ?? scopes?.logBlackPoint ?? 0.16,
                  logWhitePoint: grade.logWhitePoint ?? scopes?.logWhitePoint ?? 0.84,
                  logChromaBoost: grade.logChromaBoost ?? 1.68,
                },
                true
              );
            }}
          />
          <span>Convert Log Footage → Rec.709 (Apple / S-Log / C-Log)</span>
        </label>

        <div className="cat-pills">
          {PRESET_CARDS.map((pr) => (
            <button
              key={pr.id}
              type="button"
              className="cat-pill"
              aria-pressed={(grade.preset || "none") === pr.id && (pr.id === "none" ? !grade.enabled : grade.enabled)}
              disabled={!hasVideo}
              onClick={() => {
                const keepLog = {
                  logToRec709: pr.id === "none" ? false : Boolean(grade.logToRec709 || scopes?.isLogProfile),
                  logBlackPoint: grade.logBlackPoint ?? scopes?.logBlackPoint ?? 0.16,
                  logWhitePoint: grade.logWhitePoint ?? scopes?.logWhitePoint ?? 0.84,
                  logChromaBoost: grade.logChromaBoost ?? 1.68,
                };
                if (pr.id === "none") {
                  onChangeGrade({ ...DEFAULT_COLOR_GRADE, ...keepLog, lutPath: grade.lutPath, lutName: grade.lutName, lutMix: grade.lutMix }, true);
                } else {
                  const base = presets[pr.id] || DEFAULT_COLOR_GRADE;
                  onChangeGrade({ ...base, ...keepLog, enabled: true, preset: pr.id, lutPath: grade.lutPath, lutName: grade.lutName, lutMix: grade.lutMix }, true);
                }
              }}
            >
              <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: 99, background: pr.swatch, marginRight: 4 }} />
              {pr.label}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 2 }}>
          <label className="btn btn-sm" style={{ cursor: hasVideo ? "pointer" : "not-allowed", flex: 1 }}>
            <Upload size={12} aria-hidden="true" />
            {grade.lutName ? `LUT: ${grade.lutName}` : "Import .cube 3D LUT"}
            <input
              type="file"
              accept=".cube"
              style={{ display: "none" }}
              disabled={!hasVideo}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) onUploadLut(f);
              }}
            />
          </label>
          {grade.lutPath && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="Clear LUT"
              onClick={() => patch({ lutPath: "", lutName: "" }, true)}
            >
              <X size={12} />
            </button>
          )}
        </div>
        {grade.lutPath && (
          <SliderDial
            id="cg-lut-mix"
            label="LUT Intensity"
            value={grade.lutMix}
            min={0}
            max={100}
            unit="%"
            defaultVal={80}
            onChange={(v, c) => patch({ lutMix: v }, c)}
          />
        )}
      </div>

      {/* Primary Tone & White Balance */}
      <div className="card-box">
        <strong style={{ fontSize: 12 }}>White Balance &amp; Exposure</strong>
        <SliderDial id="cg-ev" label="Exposure (EV)" value={grade.exposure} min={-2} max={2} step={0.05} onChange={(v, c) => patch({ exposure: v }, c)} />
        <SliderDial id="cg-temp" label="Temperature" value={grade.temperature} min={-100} max={100} onChange={(v, c) => patch({ temperature: v }, c)} />
        <SliderDial id="cg-tint" label="Tint" value={grade.tint} min={-100} max={100} onChange={(v, c) => patch({ tint: v }, c)} />
        <SliderDial id="cg-contrast" label="Contrast" value={grade.contrast} min={-100} max={100} onChange={(v, c) => patch({ contrast: v }, c)} />
        <SliderDial id="cg-hi" label="Highlights" value={grade.highlights} min={-100} max={100} onChange={(v, c) => patch({ highlights: v }, c)} />
        <SliderDial id="cg-sh" label="Shadows" value={grade.shadows} min={-100} max={100} onChange={(v, c) => patch({ shadows: v }, c)} />
        <SliderDial id="cg-wh" label="Whites" value={grade.whites} min={-100} max={100} onChange={(v, c) => patch({ whites: v }, c)} />
        <SliderDial id="cg-bl" label="Blacks / Matte" value={grade.blacks} min={-100} max={100} onChange={(v, c) => patch({ blacks: v }, c)} />
      </div>

      {/* Color, Skin Protection & Finish */}
      <div className="card-box">
        <strong style={{ fontSize: 12 }}>Color &amp; Skin Protection</strong>
        <SliderDial id="cg-vib" label="Vibrance" value={grade.vibrance} min={-100} max={100} onChange={(v, c) => patch({ vibrance: v }, c)} />
        <SliderDial id="cg-sat" label="Saturation" value={grade.saturation} min={-100} max={100} onChange={(v, c) => patch({ saturation: v }, c)} />
        <SliderDial id="cg-skin" label="Skin Tone Protection (MediaPipe)" value={grade.skinProtect} min={0} max={100} unit="%" defaultVal={65} onChange={(v, c) => patch({ skinProtect: v }, c)} />
        <SliderDial id="cg-hal" label="Film Halation" value={grade.halation} min={0} max={100} onChange={(v, c) => patch({ halation: v }, c)} />
        <SliderDial id="cg-vig" label="Vignette" value={grade.vignette} min={0} max={100} onChange={(v, c) => patch({ vignette: v }, c)} />
        <SliderDial id="cg-sharp" label="Crisp Detail" value={grade.sharpness} min={0} max={100} onChange={(v, c) => patch({ sharpness: v }, c)} />
      </div>

      {/* 3-Way Color Tinting */}
      <div className="card-box">
        <strong style={{ fontSize: 12 }}>3-Way Split Toning</strong>
        {(
          [
            { label: "Shadows Tint", cKey: "shadowsTint", mKey: "shadowsMix" },
            { label: "Midtones Tint", cKey: "midtonesTint", mKey: "midtonesMix" },
            { label: "Highlights Tint", cKey: "highlightsTint", mKey: "highlightsMix" },
          ] as const
        ).map(({ label, cKey, mKey }) => (
          <div key={cKey} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="color"
              aria-label={label}
              value={grade[cKey]}
              onChange={(e) => patch({ [cKey]: e.target.value.toUpperCase() }, true)}
              style={{ width: 28, height: 24, padding: 1 }}
            />
            <div style={{ flex: 1 }}>
              <SliderDial
                id={`cg-${mKey}`}
                label={label}
                value={grade[mKey]}
                min={0}
                max={100}
                unit="%"
                onChange={(v, c) => patch({ [mKey]: v }, c)}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
