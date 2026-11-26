import { useMemo, useState } from "react";
import { Image, Plus, Search, Sparkles, Trash2 } from "lucide-react";
import type { EffectCatalogItem, ReelTemplate, TimelineClip } from "../types";

interface EffectsLibraryProps {
  categories: string[];
  effects: EffectCatalogItem[];
  templates: ReelTemplate[];
  timeline: TimelineClip[];
  hasVideo: boolean;
  onAddEffectAtPlayhead: (fxId: string) => void;
  onRemoveEffectByFx: (fxId: string) => void;
  onApplyTemplate: (template: ReelTemplate) => void;
}

export function EffectsLibrary({
  categories,
  effects,
  templates,
  timeline,
  hasVideo,
  onAddEffectAtPlayhead,
  onRemoveEffectByFx,
  onApplyTemplate,
}: EffectsLibraryProps) {
  const [tab, setTab] = useState<"effects" | "templates">("effects");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");

  const activeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of timeline) {
      counts[c.fx] = (counts[c.fx] || 0) + 1;
    }
    return counts;
  }, [timeline]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return effects.filter((e) => {
      if (category !== "All" && e.category !== category) return false;
      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q) ||
        e.summary.toLowerCase().includes(q)
      );
    });
  }, [effects, category, query]);

  return (
    <aside className="panel panel-left" aria-label="Effects Library">
      <div className="panel-header">
        <div className="tab-row" role="tablist" aria-label="Library sections">
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === "effects"}
            onClick={() => setTab("effects")}
          >
            Effects ({effects.length})
          </button>
          <button
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === "templates"}
            onClick={() => setTab("templates")}
          >
            Reels Presets ({templates.length})
          </button>
        </div>

        {tab === "effects" && (
          <>
            <div style={{ position: "relative" }}>
              <Search
                size={14}
                aria-hidden="true"
                style={{ position: "absolute", left: 10, top: 9, color: "var(--text-muted)" }}
              />
              <label htmlFor="fx-search" className="visually-hidden">
                Search effects
              </label>
              <input
                id="fx-search"
                type="search"
                placeholder="Search 54 effects (orbit, spotlight...)"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ width: "100%", paddingLeft: 30 }}
              />
            </div>

            <div className="cat-pills" role="group" aria-label="Effect categories">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className="cat-pill"
                  aria-pressed={category === cat}
                  onClick={() => setCategory(cat)}
                >
                  {cat === "All" ? "All" : cat.split(/[\s,]+/)[0]}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {tab === "effects" ? (
        <div className="library-list scroller">
          <div style={{ fontSize: 11, color: "var(--text-muted)", padding: "0 2px 4px" }}>
            Drag onto the timeline or stage, or click + / − to add or remove.
          </div>
          {filtered.map((fx) => {
            const count = activeCounts[fx.id] || 0;
            return (
              <div
                key={fx.id}
                className={`fx-card ${count > 0 ? "fx-card-active" : ""}`}
                draggable
                onDragStart={(ev) => {
                  (window as unknown as { __reelforgeDragFx?: string }).__reelforgeDragFx = fx.id;
                  ev.dataTransfer.setData("application/x-fx-id", fx.id);
                  ev.dataTransfer.setData("text/plain", fx.id);
                  ev.dataTransfer.effectAllowed = "copy";
                }}
                onDragEnd={() => {
                  (window as unknown as { __reelforgeDragFx?: string }).__reelforgeDragFx = undefined;
                }}
              >
                <div style={{ display: "flex", gap: 9, alignItems: "stretch" }}>
                  <img
                    className="fx-thumb"
                    draggable={false}
                    src={`/api/catalog/thumbs/${fx.id}.png`}
                    alt={`${fx.name} visual preview`}
                    loading="lazy"
                  />
                  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
                    <div className="fx-card-top">
                      <div className="fx-title" style={{ minWidth: 0 }}>
                        <span className="fx-dot" style={{ background: fx.accent }} aria-hidden="true" />
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{fx.name}</span>
                        {count > 0 && (
                          <span className="pill pill-accent" style={{ padding: "0 5px", fontSize: 10 }}>
                            {count}×
                          </span>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 4, alignItems: "center", flexShrink: 0 }}>
                        {count > 0 && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger-soft"
                            onClick={() => onRemoveEffectByFx(fx.id)}
                            aria-label={`Remove ${fx.name} from timeline`}
                            title="Remove latest instance from timeline"
                            style={{ minHeight: 22, padding: "1px 6px" }}
                          >
                            <Trash2 size={11} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onAddEffectAtPlayhead(fx.id)}
                          disabled={!hasVideo}
                          aria-label={`Add ${fx.name} at playhead`}
                          title="Add at playhead"
                          style={{ minHeight: 22, padding: "1px 6px" }}
                        >
                          <Plus size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="fx-desc">{fx.summary}</div>

                    <div className="fx-meta-row" style={{ marginTop: "auto" }}>
                      <span className="tag-chip">{fx.layer}</span>
                      <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                        {fx.supportsImages && (
                          <span className="tag-chip" title="Supports custom reel covers / B-roll media pack">
                            <Image size={10} style={{ verticalAlign: "middle", marginRight: 2 }} aria-hidden="true" />
                            Media
                          </span>
                        )}
                        <span style={{ fontSize: 10.5, color: "var(--text-muted)" }}>{fx.defaultDuration}s</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="library-list scroller">
          <div style={{ fontSize: 11, color: "var(--text-muted)", padding: "0 2px 4px" }}>
            One-click multi-effect sequences built for Instagram Reels &amp; YouTube Shorts.
          </div>
          {templates.map((tpl) => (
            <div key={tpl.id} className="card-box">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <strong style={{ fontSize: 13 }}>{tpl.name}</strong>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={!hasVideo}
                  onClick={() => onApplyTemplate(tpl)}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  Apply
                </button>
              </div>
              <p style={{ margin: 0, fontSize: 11.5, color: "var(--text-secondary)" }}>{tpl.description}</p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {tpl.items.map((it, idx) => (
                  <span key={idx} className="tag-chip">
                    {it.fx} ({it.start}–{it.end}s)
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}
