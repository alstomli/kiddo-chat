"use client";
import { ChevronDown } from "lucide-react";
import { MODELS, isModelId, type ModelId } from "@/lib/models";
import type { ModelConnections } from "@/lib/model-status";

export function ModelPicker({ connections, value, disabled, onChange }: {
  connections: ModelConnections; value: ModelId; disabled: boolean; onChange: (model: ModelId) => void;
}) {
  return <label className="model-picker"><span className="sr-only">Model</span>
    <select aria-label="Model" value={value} disabled={disabled} onChange={event => { if (isModelId(event.target.value)) onChange(event.target.value); }}>
      {MODELS.map(model => {
        const available = connections[model.id].ready;
        return <option key={model.id} value={model.id} disabled={!available}>{model.label}{available ? "" : " (unavailable)"}</option>;
      })}
    </select>
    <ChevronDown size={14} aria-hidden="true"/>
  </label>;
}
