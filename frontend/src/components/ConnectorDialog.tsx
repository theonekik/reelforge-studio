import { useEffect, useRef, useState } from "react";
import { Check, Copy, Cpu, Plug, Plus, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { ConnectorsState } from "../types";

interface ConnectorDialogProps {
  open: boolean;
  connectors: ConnectorsState | null;
  onClose: () => void;
  onSaved: (next: ConnectorsState) => void;
}

const PRESET_THIRD_PARTY = [
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4" },
  { label: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com/v1", model: "meta/llama-3.3-70b-instruct" },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { label: "Together AI", baseUrl: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo" },
  { label: "LM Studio (Local)", baseUrl: "http://localhost:1234/v1", model: "local-model" },
];

export function ConnectorDialog({ open, connectors, onClose, onSaved }: ConnectorDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [selectedTab, setSelectedTab] = useState("anthropic");
  const [draftLabel, setDraftLabel] = useState("");
  const [draftKey, setDraftKey] = useState("");
  const [draftUrl, setDraftUrl] = useState("");
  const [draftModel, setDraftModel] = useState("");
  const [customModel, setCustomModel] = useState("");
  const [addingCustom, setAddingCustom] = useState(false);
  const [newProvName, setNewProvName] = useState("");
  const [newProvUrl, setNewProvUrl] = useState("https://openrouter.ai/api/v1");
  const [newProvKey, setNewProvKey] = useState("");
  const [newProvModel, setNewProvModel] = useState("");
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mcpInfo, setMcpInfo] = useState<{ claudeDesktopConfigPath: string; snippet: Record<string, unknown> } | null>(null);
  const [copiedMcp, setCopiedMcp] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
      api.getMcpConfig().then(setMcpInfo).catch(() => {});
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
    if (!connectors || selectedTab === "mcp" || addingCustom) return;
    const p = connectors.providers[selectedTab];
    if (p) {
      setDraftLabel(p.label || selectedTab);
      setDraftKey(p.apiKey || "");
      setDraftUrl(p.baseUrl || "");
      setDraftModel(p.model || p.models?.[0] || "");
      setCustomModel("");
      setTestResult(null);
    }
  }, [selectedTab, connectors, addingCustom]);

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testConnector({
        provider: selectedTab,
        apiKey: draftKey,
        baseUrl: draftUrl,
        model: customModel.trim() || draftModel,
      });
      setTestResult(res);
      if (res.ok && res.models?.length && connectors) {
        const updated = await api.saveConnectors({
          providers: {
            [selectedTab]: {
              ...connectors.providers[selectedTab],
              models: Array.from(new Set([...res.models, ...(connectors.providers[selectedTab]?.models || [])])),
            },
          },
        });
        onSaved(updated);
      }
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAndActivate = async () => {
    if (!connectors || selectedTab === "mcp") return;
    setSaving(true);
    try {
      const chosenModel = customModel.trim() || draftModel;
      const existingModels = connectors.providers[selectedTab]?.models || [];
      const nextModels = chosenModel && !existingModels.includes(chosenModel) ? [chosenModel, ...existingModels] : existingModels;
      const saved = await api.saveConnectors({
        activeProvider: selectedTab,
        activeModel: chosenModel,
        providers: {
          [selectedTab]: {
            label: draftLabel.trim() || connectors.providers[selectedTab]?.label || selectedTab,
            apiType: connectors.providers[selectedTab]?.apiType || "openai",
            apiKey: draftKey,
            hasKey: Boolean(draftKey),
            baseUrl: draftUrl,
            model: chosenModel,
            models: nextModels,
          },
        },
      });
      onSaved(saved);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleCreateCustomProvider = async () => {
    const cleanName = newProvName.trim();
    if (!cleanName || !newProvUrl.trim()) return;
    const pid = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `custom-${Date.now()}`;
    const mdl = newProvModel.trim() || "default";
    setSaving(true);
    try {
      const saved = await api.saveConnectors({
        activeProvider: pid,
        activeModel: mdl,
        providers: {
          [pid]: {
            label: cleanName,
            apiType: "openai",
            apiKey: newProvKey.trim(),
            hasKey: Boolean(newProvKey.trim()),
            baseUrl: newProvUrl.trim(),
            model: mdl,
            models: [mdl],
            custom: true,
          },
        },
      });
      onSaved(saved);
      setAddingCustom(false);
      setSelectedTab(pid);
      setNewProvName("");
      setNewProvKey("");
      setNewProvModel("");
    } finally {
      setSaving(false);
    }
  };

  const provEntries = Object.entries(connectors?.providers || {});
  const prov = connectors?.providers?.[selectedTab];

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="connector-dialog-title"
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      <div className="dialog-header">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Cpu size={18} aria-hidden="true" />
          <h1 id="connector-dialog-title">Model Connector &amp; 3rd-Party AI Providers</h1>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose} aria-label="Close dialog" autoFocus>
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body scroller">
        <div className="cat-pills" role="tablist" aria-label="Model providers">
          {provEntries.map(([pid, p]) => (
            <button
              key={pid}
              type="button"
              role="tab"
              className="cat-pill"
              aria-selected={!addingCustom && selectedTab === pid}
              aria-pressed={!addingCustom && selectedTab === pid}
              onClick={() => {
                setAddingCustom(false);
                setSelectedTab(pid);
              }}
            >
              {p.label} {p.hasKey ? "✓" : ""}
            </button>
          ))}
          <button
            type="button"
            role="tab"
            className="cat-pill"
            aria-selected={!addingCustom && selectedTab === "mcp"}
            aria-pressed={!addingCustom && selectedTab === "mcp"}
            onClick={() => {
              setAddingCustom(false);
              setSelectedTab("mcp");
            }}
          >
            Claude Desktop / Antigravity MCP
          </button>
          <button
            type="button"
            className="cat-pill"
            aria-pressed={addingCustom}
            style={{ borderStyle: "dashed", color: "var(--accent-hover)" }}
            onClick={() => setAddingCustom(true)}
          >
            <Plus size={11} style={{ verticalAlign: "-1px", marginRight: 2 }} aria-hidden="true" />
            Add 3rd-Party AI
          </button>
        </div>

        {addingCustom ? (
          <div className="card-box">
            <strong style={{ fontSize: 13 }}>Add Custom OpenAI-Compatible Provider</strong>
            <p style={{ margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>
              Quick-fill or connect any OpenAI-compatible endpoint (OpenRouter, NVIDIA NIM, DeepSeek, Together, Fireworks, LM Studio, vLLM).
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {PRESET_THIRD_PARTY.map((pr) => (
                <button
                  key={pr.label}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setNewProvName(pr.label);
                    setNewProvUrl(pr.baseUrl);
                    setNewProvModel(pr.model);
                  }}
                >
                  {pr.label}
                </button>
              ))}
            </div>
            <div className="row-2">
              <div className="field-group">
                <label htmlFor="new-prov-name" className="field-label">Provider Name</label>
                <input
                  id="new-prov-name"
                  type="text"
                  placeholder="e.g. DeepSeek, Fireworks, vLLM"
                  value={newProvName}
                  onChange={(e) => setNewProvName(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label htmlFor="new-prov-model" className="field-label">Default Model ID</label>
                <input
                  id="new-prov-model"
                  type="text"
                  placeholder="e.g. deepseek-chat"
                  value={newProvModel}
                  onChange={(e) => setNewProvModel(e.target.value)}
                />
              </div>
            </div>
            <div className="field-group">
              <label htmlFor="new-prov-url" className="field-label">OpenAI-Compatible Base URL</label>
              <input
                id="new-prov-url"
                type="url"
                value={newProvUrl}
                onChange={(e) => setNewProvUrl(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label htmlFor="new-prov-key" className="field-label">API Key (leave blank for local servers)</label>
              <input
                id="new-prov-key"
                type="password"
                placeholder="Paste API key..."
                value={newProvKey}
                onChange={(e) => setNewProvKey(e.target.value)}
              />
            </div>
          </div>
        ) : selectedTab === "mcp" ? (
          <div className="card-box">
            <strong style={{ fontSize: 13 }}>Direct Claude Desktop &amp; Antigravity MCP Integration</strong>
            <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: 12 }}>
              Connect this Studio directly as an MCP server in <strong>Claude Desktop</strong> or <strong>Antigravity</strong> so you can edit your timeline, add effects on spoken words, and export 1080p/4K videos directly from chat. Changes sync automatically to this UI!
            </p>
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
              Config file: <code>{mcpInfo?.claudeDesktopConfigPath || "~/Library/Application Support/Claude/claude_desktop_config.json"}</code>
            </div>
            <pre className="mono-box">{JSON.stringify(mcpInfo?.snippet || {}, null, 2)}</pre>
            <div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  navigator.clipboard.writeText(JSON.stringify(mcpInfo?.snippet || {}, null, 2));
                  setCopiedMcp(true);
                  setTimeout(() => setCopiedMcp(false), 2000);
                }}
              >
                {copiedMcp ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                {copiedMcp ? "Copied MCP Config" : "Copy MCP JSON Snippet"}
              </button>
            </div>
          </div>
        ) : (
          <div className="card-box">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <strong style={{ fontSize: 13 }}>{prov?.label}</strong>
              {prov?.custom && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger-soft"
                  onClick={async () => {
                    const updated = await api.deleteConnector(selectedTab);
                    onSaved(updated);
                    setSelectedTab("anthropic");
                  }}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  Delete Provider
                </button>
              )}
            </div>

            {selectedTab !== "local" && selectedTab !== "ollama" && (
              <div className="field-group">
                <label htmlFor="conn-apikey" className="field-label">API Key (stored locally in workspace_data/connectors.json)</label>
                <input
                  id="conn-apikey"
                  type="password"
                  placeholder="Paste API key..."
                  value={draftKey}
                  onChange={(e) => setDraftKey(e.target.value)}
                />
              </div>
            )}

            {selectedTab !== "local" && (
              <div className="field-group">
                <label htmlFor="conn-baseurl" className="field-label">Endpoint Base URL</label>
                <input
                  id="conn-baseurl"
                  type="url"
                  value={draftUrl}
                  onChange={(e) => setDraftUrl(e.target.value)}
                />
              </div>
            )}

            <div className="row-2">
              <div className="field-group">
                <label htmlFor="conn-model" className="field-label">Select Model</label>
                <select
                  id="conn-model"
                  value={draftModel}
                  onChange={(e) => setDraftModel(e.target.value)}
                >
                  {(prov?.models || []).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field-group">
                <label htmlFor="conn-custom-model" className="field-label">Or Custom Model ID</label>
                <input
                  id="conn-custom-model"
                  type="text"
                  placeholder="e.g. nvidia/nemotron..."
                  value={customModel}
                  onChange={(e) => setCustomModel(e.target.value)}
                />
              </div>
            </div>

            {testResult && (
              <div
                role="status"
                aria-live="polite"
                style={{
                  fontSize: 12,
                  padding: "7px 9px",
                  borderRadius: 7,
                  background: "var(--bg-app)",
                  border: `1px solid ${testResult.ok ? "var(--success)" : "var(--danger)"}`,
                  color: testResult.ok ? "var(--success)" : "var(--danger)",
                }}
              >
                {testResult.message}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="dialog-footer">
        {addingCustom ? (
          <>
            <button type="button" className="btn" onClick={() => setAddingCustom(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving || !newProvName.trim() || !newProvUrl.trim()}
              onClick={handleCreateCustomProvider}
            >
              <Plus size={14} aria-hidden="true" />
              {saving ? "Adding..." : "Add & Activate Provider"}
            </button>
          </>
        ) : (
          selectedTab !== "mcp" && (
            <>
              <button type="button" className="btn" onClick={handleTest} disabled={testing}>
                <Plug size={14} aria-hidden="true" />
                {testing ? "Testing & Fetching Models..." : "Test & Fetch Models"}
              </button>
              <button type="button" className="btn btn-primary" onClick={handleSaveAndActivate} disabled={saving}>
                {saving ? "Saving..." : "Save & Use Model"}
              </button>
            </>
          )
        )}
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
