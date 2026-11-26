import { useEffect, useMemo, useRef, useState } from "react";
import { Command, Plus, Search, Sparkles, X } from "lucide-react";
import type { EffectCatalogItem, ReelTemplate } from "../types";

export interface PaletteAction {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  effects: EffectCatalogItem[];
  templates: ReelTemplate[];
  actions: PaletteAction[];
  hasVideo: boolean;
  onClose: () => void;
  onAddEffect: (fxId: string) => void;
  onApplyTemplate: (tpl: ReelTemplate) => void;
}

export function CommandPalette({
  open,
  effects,
  templates,
  actions,
  hasVideo,
  onClose,
  onAddEffect,
  onApplyTemplate,
}: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setQuery("");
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
    const onDown = (e: PointerEvent) => { pressedOutside = outside(e); };
    const onUp = (e: PointerEvent) => { if (pressedOutside && outside(e)) dlg.close(); };
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, []);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: Array<{ key: string; title: string; subtitle: string; badge: string; disabled?: boolean; onPick: () => void }> = [];

    for (const a of actions) {
      if (!q || a.label.toLowerCase().includes(q) || a.category.toLowerCase().includes(q)) {
        out.push({
          key: `act_${a.id}`,
          title: a.label,
          subtitle: a.category,
          badge: a.shortcut || "Action",
          onPick: () => {
            a.run();
            onClose();
          },
        });
      }
    }

    for (const t of templates) {
      if (!q || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)) {
        out.push({
          key: `tpl_${t.id}`,
          title: `Apply Preset: ${t.name}`,
          subtitle: t.description,
          badge: "Preset",
          disabled: !hasVideo,
          onPick: () => {
            onApplyTemplate(t);
            onClose();
          },
        });
      }
    }

    for (const e of effects) {
      if (!q || e.name.toLowerCase().includes(q) || e.id.toLowerCase().includes(q) || e.summary.toLowerCase().includes(q)) {
        out.push({
          key: `fx_${e.id}`,
          title: e.name,
          subtitle: e.summary,
          badge: e.category.split(" ")[0],
          disabled: !hasVideo,
          onPick: () => {
            onAddEffect(e.id);
            onClose();
          },
        });
      }
    }
    return out.slice(0, 30);
  }, [query, actions, templates, effects, hasVideo, onAddEffect, onApplyTemplate, onClose]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="cmd-palette-title"
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
      style={{ width: "min(620px, 92vw)" }}
    >
      <div className="dialog-header" style={{ padding: "12px 14px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1 }}>
          <Search size={16} aria-hidden="true" style={{ color: "var(--accent)" }} />
          <h1 id="cmd-palette-title" className="visually-hidden">Command Palette</h1>
          <label htmlFor="cmd-palette-input" className="visually-hidden">Search effects, presets, and commands</label>
          <input
            id="cmd-palette-input"
            type="search"
            autoFocus
            placeholder="Search 54 effects, presets, or studio actions..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: "100%", border: "none", background: "transparent", boxShadow: "none", fontSize: 14 }}
          />
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close command palette">
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body scroller" style={{ padding: 10, maxHeight: "56vh", gap: 6 }}>
        {results.length === 0 ? (
          <div style={{ padding: 20, textAlign: "center", color: "var(--text-secondary)" }}>No matching effects or commands.</div>
        ) : (
          results.map((r) => (
            <button
              key={r.key}
              type="button"
              className="cmd-row"
              disabled={r.disabled}
              onClick={r.onPick}
            >
              <div style={{ textAlign: "left", minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}>
                  {r.key.startsWith("fx_") ? <Plus size={12} aria-hidden="true" /> : r.key.startsWith("tpl_") ? <Sparkles size={12} aria-hidden="true" /> : <Command size={12} aria-hidden="true" />}
                  {r.title}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {r.subtitle}
                </div>
              </div>
              <span className="tag-chip">{r.badge}</span>
            </button>
          ))
        )}
      </div>
    </dialog>
  );
}
