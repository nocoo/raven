"use client";

import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Switch,
} from "@nocoo/basalt";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nocoo/basalt/components/select";
import {
  Database,
  Globe,
  Loader2,
  RotateCcw,
  Save,
  ShieldCheck,
  Tags,
  Zap,
} from "@nocoo/basalt/icons";
import { useState } from "react";
import { IPPolicyDialog } from "@/components/analytics/panels/ip-management";
import { useHistoryRetention } from "@/hooks/use-history-retention";
import type { CorsInfo, SettingInfo, SettingsData } from "@/lib/types";
import { RETENTION_DAYS } from "../../../../proxy/src/core/history-retention";
import {
  SettingAddRow,
  SettingListItem,
  SettingNote,
  SettingsCard,
  ToggleSettingsCard,
  useSettingAction,
} from "./settings-ui";

const VERSION_FIELDS = [
  {
    key: "vscode_version" as const,
    label: "VS Code Version",
    description: "Used in editor-version header for Copilot API requests",
  },
  {
    key: "copilot_chat_version" as const,
    label: "Copilot Chat Version",
    description: "Used in editor-plugin-version and user-agent headers for Copilot API requests",
  },
];

const OPTIMIZATION_ITEMS = [
  {
    id: "sanitize_orphaned_tool_results",
    label: "Sanitize Orphaned Tool Results",
    description:
      "Drop tool_result blocks referencing non-existent tool_use IDs after client-side compaction.",
  },
  {
    id: "reorder_tool_results",
    label: "Reorder Tool Results",
    description:
      "Reorder parallel tool results to match the tool_calls array order expected by upstream.",
  },
];

const SOURCE_BADGES: Record<string, { label: string; className: string }> = {
  override: {
    label: "Override",
    className: "bg-basalt-info/15 text-basalt-info border-basalt-info/20",
  },
  local: {
    label: "Local",
    className: "bg-basalt-chart-5/15 text-basalt-chart-5 border-basalt-chart-5/20",
  },
  aur: {
    label: "AUR",
    className: "bg-basalt-chart-14/15 text-basalt-chart-14 border-basalt-chart-14/20",
  },
  fallback: {
    label: "Fallback",
    className: "bg-basalt-warning/15 text-basalt-warning border-basalt-warning/20",
  },
};

function VersionRow({
  settingKey,
  label,
  description,
  info,
}: {
  settingKey: string;
  label: string;
  description: string;
  info: SettingInfo;
}) {
  const [value, setValue] = useState(info.override ?? info.effective);
  const { saving, error, setError, run, putSetting } = useSettingAction();
  const badge = SOURCE_BADGES[info.source] ?? SOURCE_BADGES.fallback;
  const isDirty = value !== (info.override ?? info.effective);

  const onSave = () => {
    if (value.trim()) void putSetting(settingKey, value.trim());
  };

  const onReset = () =>
    void run<Record<string, SettingInfo>>(
      () => fetch(`/api/settings/${settingKey}`, { method: "DELETE" }),
      (updated) => {
        if (updated[settingKey]) setValue(updated[settingKey].effective);
      },
    );

  return (
    <div className="space-y-3 not-first:border-t not-first:border-basalt-border/50 not-first:pt-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{label}</span>
            <Badge
              variant="outline"
              className={`px-1.5 py-0 text-xs font-normal ${badge?.className ?? ""}`}
            >
              {badge?.label}
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-basalt-muted-foreground">{description}</p>
        </div>
        <code className="shrink-0 rounded bg-basalt-muted px-2 py-1 font-mono text-xs text-basalt-muted-foreground">
          {info.effective}
        </code>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label={label}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          placeholder={info.effective}
          className="h-8 max-w-60 font-mono text-xs"
        />
        <Button
          size="sm"
          variant="outline"
          onClick={onSave}
          disabled={saving || !isDirty || !value.trim()}
          className="h-8 px-3 text-xs"
        >
          {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
          <span className="ml-1.5">Save</span>
        </Button>
        {info.override !== null && (
          <Button
            size="sm"
            variant="ghost"
            onClick={onReset}
            disabled={saving}
            className="h-8 px-3 text-xs text-basalt-muted-foreground"
          >
            <RotateCcw className="h-3 w-3" />
            <span className="ml-1.5">Reset</span>
          </Button>
        )}
      </div>
      {error ? <p className="text-xs text-basalt-destructive">{error}</p> : null}
    </div>
  );
}

function CorsCard({ data }: { data: CorsInfo }) {
  const [enabled, setEnabled] = useState(data.enabled);
  const [expanded, setExpanded] = useState(data.enabled || data.allowed_origins.length > 0);
  const [origins, setOrigins] = useState(data.allowed_origins);
  const [newOrigin, setNewOrigin] = useState("");
  const { saving, error, setError, putSetting } = useSettingAction();

  const onToggle = async (checked: boolean) => {
    if (await putSetting("cors_enabled", String(checked))) {
      setEnabled(checked);
      if (checked) setExpanded(true);
    }
  };

  const saveOrigins = async (next: string[]) => {
    if (await putSetting("cors_allowed_origins", JSON.stringify(next))) setOrigins(next);
  };

  const onAdd = () => {
    const trimmed = newOrigin.trim();
    if (!trimmed) return;
    try {
      const url = new URL(trimmed);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
      if (origins.includes(url.origin)) return setError("This origin already exists");
      setNewOrigin("");
      void saveOrigins([...origins, url.origin]);
    } catch {
      setError("Invalid URL — must be http:// or https://");
    }
  };

  return (
    <SettingsCard
      title="CORS"
      icon={Globe}
      tone="blue"
      action={
        <Switch
          aria-label="Restrict browser origins"
          checked={enabled}
          onCheckedChange={onToggle}
          disabled={saving}
        />
      }
    >
      <Collapsible open={expanded} onOpenChange={setExpanded}>
        <CollapsibleTrigger className="w-full justify-between text-xs">
          Allowed origins · {origins.length}
        </CollapsibleTrigger>
        <CollapsibleContent unstyled>
          <div className="space-y-2 pt-3">
            <SettingNote>Add an http:// or https:// origin.</SettingNote>
            {origins.map((origin, i) => (
              <SettingListItem
                key={origin}
                value={origin}
                onRemove={() => void saveOrigins(origins.filter((_, idx) => idx !== i))}
                disabled={saving}
              />
            ))}
            <SettingAddRow
              value={newOrigin}
              onChange={setNewOrigin}
              onAdd={onAdd}
              placeholder="e.g., http://localhost:3000"
              disabled={saving}
              saving={saving}
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
      {enabled && origins.length === 0 && <SettingNote>Empty list allows all origins.</SettingNote>}
      {error ? (
        <p role="alert" className="text-xs text-basalt-destructive">
          {error}
        </p>
      ) : null}
    </SettingsCard>
  );
}

export function GeneralSettingsContent({ data }: { data: SettingsData }) {
  const retention = useHistoryRetention(data.history_retention_days);
  return (
    <div className="settings-grid">
      <SettingsCard
        title="Request history"
        icon={Database}
        tone="teal"
        action={
          <Select
            value={String(retention.days)}
            onValueChange={retention.save}
            disabled={retention.saving}
          >
            <SelectTrigger
              aria-label="History retention"
              size="sm"
              loading={retention.saving}
              className="w-28"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RETENTION_DAYS.map((v) => (
                <SelectItem key={v} value={String(v)}>
                  {v} days
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      >
        <p className="text-xs text-basalt-muted-foreground">
          Older requests are permanently deleted every hour. Keys, routing and quota accounting are
          kept.
        </p>
        {retention.error && (
          <p role="alert" className="text-xs text-basalt-destructive">
            {retention.error}
          </p>
        )}
      </SettingsCard>

      <SettingsCard title="Version overrides" icon={Tags} tone="purple">
        {VERSION_FIELDS.map((f) =>
          data[f.key] ? (
            <VersionRow
              key={f.key}
              settingKey={f.key}
              label={f.label}
              description={f.description}
              info={data[f.key]}
            />
          ) : null,
        )}
      </SettingsCard>

      <ToggleSettingsCard
        title="Request optimizations"
        icon={Zap}
        tone="orange"
        prefix="opt"
        items={OPTIMIZATION_ITEMS}
        data={data.optimizations}
      />

      <SettingsCard title="IP access" icon={ShieldCheck} tone="teal" action={<IPPolicyDialog />}>
        <SettingNote>
          {data.ip_whitelist.enabled
            ? `Whitelist · ${data.ip_whitelist.ranges.length} rules`
            : "Unrestricted"}{" "}
          · {data.ip_whitelist.trusted_proxies.length} trusted proxy rules
        </SettingNote>
      </SettingsCard>

      <CorsCard data={data.cors} />
    </div>
  );
}
