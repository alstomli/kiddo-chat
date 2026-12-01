"use client";
import { AdvancedSettings } from "./advanced-settings";
import { MODEL } from "@/lib/models";
import { SETTINGS_MAX, fitSettings, type ChatSettings } from "@/lib/chat-settings";
import type { Connection } from "@/lib/model-status";

function statusLabel(connection: Connection) {
  if (connection.mode === "checking") return "Checking connection";
  if (connection.mode === "preview") return "Local preview";
  if (connection.mode === "unconfigured") return "Gateway connection not configured";
  return connection.ready ? "Ready" : "Unavailable or loading";
}

export function ModelSettingsPanel({ canUseAdvancedSettings, connection, preferences, busy, temperature, onTemperatureChange, diagnosticsEnabled, onDiagnosticsChange, onApply, onRefresh }: {
  canUseAdvancedSettings: boolean;
  connection: Connection; preferences: ChatSettings; busy: boolean;
  temperature: number; onTemperatureChange: (value: number) => void;
  diagnosticsEnabled: boolean; onDiagnosticsChange: (enabled: boolean) => void;
  onApply: (value: ChatSettings) => void; onRefresh: () => void;
}) {
  const currentLimits = connection.ready ? connection.limits : undefined;
  const verifiedLimits = currentLimits ?? connection.lastVerifiedLimits;
  const limits = verifiedLimits ?? SETTINGS_MAX;
  return <>
    <section className="model-connections" aria-labelledby="model-connections-heading">
      <div className="model-connections-heading"><h3 id="model-connections-heading">Model connection</h3><button type="button" onClick={onRefresh}>Refresh connection</button></div>
      <div className="model-status-grid">
        <article className="model-status-card" aria-label={`${MODEL.label} connection`}>
          <strong>{MODEL.label}</strong>
          <p role="status"><span className={`status-dot ${connection.ready ? "ready" : ""}`}/>{statusLabel(connection)}</p>
          {connection.ready && connection.limits && <small>{connection.mode === "preview" ? "Preview context" : "Verified context"}: {connection.limits.contextTokens.toLocaleString()} tokens</small>}
          {connection.error && <small>{connection.error}</small>}
          {connection.mode === "unconfigured" && <small>This model needs its server-side gateway configuration.</small>}
        </article>
      </div>
    </section>
    <label className="setting-label" htmlFor="temperature">Creativity <span>{temperature.toFixed(1)}</span><input id="temperature" type="range" min="0" max="1.5" step="0.1" value={temperature} onChange={event => onTemperatureChange(Number(event.target.value))}/></label>
    {canUseAdvancedSettings && <div className="model-settings-list"><details className="model-settings-section">
      <summary><strong>{MODEL.label}</strong><span>Advanced settings</span></summary>
      <AdvancedSettings key={JSON.stringify(limits)} idPrefix={MODEL.id}
        value={fitSettings(preferences, limits)} limits={limits}
        available={!!verifiedLimits} usingLastVerifiedLimits={!currentLimits && !!connection.lastVerifiedLimits}
        diagnosticsAvailable={connection.diagnosticsAvailable === true} diagnosticsEnabled={diagnosticsEnabled}
        onDiagnosticsChange={onDiagnosticsChange} preview={connection.mode === "preview"}
        busy={busy} onApply={onApply}/>
    </details></div>}
  </>;
}
