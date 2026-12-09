"use client";

import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Label,
  Switch,
} from "@nocoo/basalt";
import { PageHeader } from "@nocoo/basalt/components/page-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nocoo/basalt/components/select";
import { CheckCircle, Loader2, Network, Route, XCircle } from "@nocoo/basalt/icons";
import { useState } from "react";
import { SettingNote, SettingsCard, useSettingAction } from "./settings-ui";

interface ProviderPolicy {
  id: string;
  name: string;
  use_socks5: number | null;
}

export interface Socks5Data {
  enabled: boolean;
  host: string | null;
  port: number | null;
  username: string | null;
  hasPassword: boolean;
  copilotPolicy: "default" | "on" | "off";
  bridgeStatus: "running" | "stopped";
  bridgePort: number | null;
  providerPolicies: ProviderPolicy[];
}

function PolicySelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<[string, string]>;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="min-w-0 break-words text-sm">{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={`${label} proxy policy`} className="w-[160px] h-8 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([v, text]) => (
            <SelectItem key={v} value={v}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function Socks5Content({ data }: { data: Socks5Data }) {
  const [form, setForm] = useState({
    enabled: data.enabled,
    host: data.host ?? "",
    port: data.port?.toString() ?? "",
    username: data.username ?? "",
    password: "",
    passwordState: "pristine" as "pristine" | "edited" | "cleared",
    copilotPolicy: data.copilotPolicy,
    providerPolicies: data.providerPolicies,
  });
  const [testing, setTesting] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [testResult, setTestResult] = useState<{
    success: boolean;
    ip?: string;
    error?: string;
    latencyMs?: number;
  } | null>(null);
  const { saving, error, setError, run } = useSettingAction();

  const patch = (next: Partial<typeof form>) => setForm((prev) => ({ ...prev, ...next }));

  const onTest = async () => {
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const res = await fetch("/api/settings/socks5/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          host: form.host.trim(),
          port: Number(form.port),
          ...(form.username.trim() ? { username: form.username.trim() } : {}),
          ...(form.passwordState === "edited" && form.password ? { password: form.password } : {}),
          ...(form.passwordState === "pristine" && data.hasPassword
            ? { useStoredCredentials: true }
            : {}),
        }),
      });
      setTestResult(await res.json());
    } catch (err) {
      setTestResult({
        success: false,
        error: err instanceof Error ? err.message : "Network error",
      });
    } finally {
      setTesting(false);
    }
  };

  const onSave = async () => {
    setSaveSuccess(false);
    const changedPolicies = form.providerPolicies.filter((p) => {
      const orig = data.providerPolicies.find((op) => op.id === p.id);
      return orig && orig.use_socks5 !== p.use_socks5;
    });
    const payload: Record<string, unknown> = {
      enabled: form.enabled,
      host: form.host.trim() || undefined,
      port: form.port ? Number(form.port) : undefined,
      username: form.username.trim() || null,
      copilotPolicy: form.copilotPolicy,
      ...(form.passwordState === "edited" ? { password: form.password } : {}),
      ...(form.passwordState === "cleared" ? { password: null } : {}),
      ...(changedPolicies.length > 0
        ? { providerPolicies: changedPolicies.map(({ id, use_socks5 }) => ({ id, use_socks5 })) }
        : {}),
    };
    const ok = await run(() =>
      fetch("/api/settings/socks5", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );
    if (ok) {
      patch({ password: "", passwordState: "pristine" });
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3000);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Proxy"
        description="SOCKS5 outbound connections."
        actions={
          <Button size="sm" onClick={onSave} disabled={saving} className="h-8 text-xs">
            {saving ? <Loader2 className="mr-1.5 h-3 w-3 animate-spin" /> : null}
            Save
          </Button>
        }
      />
      {saveSuccess && (
        <span className="flex items-center gap-1 text-xs text-basalt-chart-5">
          <CheckCircle className="h-3 w-3" /> Settings saved
        </span>
      )}
      {error && (
        <span role="alert" className="flex items-center gap-1 text-xs text-basalt-destructive">
          <XCircle className="h-3 w-3" /> {error}
        </span>
      )}
      <div className="settings-grid">
        <SettingsCard
          title="SOCKS5 connection"
          icon={Network}
          tone="blue"
          action={
            <Switch
              id="socks5-enabled"
              aria-label="Use SOCKS5 proxy"
              checked={form.enabled}
              onCheckedChange={(enabled) => patch({ enabled })}
              disabled={saving}
            />
          }
        >
          {data.enabled && (
            <p
              className={`text-xs ${data.bridgeStatus === "running" ? "text-basalt-success" : "text-basalt-destructive"}`}
            >
              Bridge: {data.bridgeStatus}
            </p>
          )}
          <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
            <div>
              <Label htmlFor="socks5-host" className="text-xs">
                Host
              </Label>
              <Input
                id="socks5-host"
                value={form.host}
                onChange={(e) => patch({ host: e.target.value })}
                placeholder="proxy.example.com"
                className="h-8 text-xs font-mono"
                disabled={saving}
              />
            </div>
            <div>
              <Label htmlFor="socks5-port" className="text-xs">
                Port
              </Label>
              <Input
                id="socks5-port"
                value={form.port}
                onChange={(e) => patch({ port: e.target.value })}
                placeholder="1080"
                type="number"
                className="h-8 text-xs font-mono"
                disabled={saving}
              />
            </div>
          </div>

          <Collapsible defaultOpen={Boolean(data.username || data.hasPassword)}>
            <CollapsibleTrigger className="text-xs text-basalt-muted-foreground">
              Authentication (optional)
            </CollapsibleTrigger>
            <CollapsibleContent unstyled>
              <div className="grid gap-2 pt-3 @min-[26rem]/page:grid-cols-2">
                <div>
                  <Label htmlFor="socks5-username" className="text-xs">
                    Username <span className="text-basalt-muted-foreground">(optional)</span>
                  </Label>
                  <Input
                    id="socks5-username"
                    value={form.username}
                    onChange={(e) => patch({ username: e.target.value })}
                    placeholder="username"
                    className="h-8 text-xs font-mono"
                    disabled={saving}
                  />
                </div>
                <div>
                  <Label htmlFor="socks5-password" className="text-xs">
                    Password <span className="text-basalt-muted-foreground">(optional)</span>
                  </Label>
                  <div className="flex gap-1">
                    <Input
                      id="socks5-password"
                      type="password"
                      value={form.password}
                      onChange={(e) => patch({ password: e.target.value, passwordState: "edited" })}
                      placeholder={
                        form.passwordState === "cleared"
                          ? "Password cleared"
                          : data.hasPassword && form.passwordState === "pristine"
                            ? "••••••••"
                            : "password"
                      }
                      className="h-8 text-xs font-mono flex-1"
                      disabled={saving}
                    />
                    {(data.hasPassword || form.passwordState === "edited") &&
                      form.passwordState !== "cleared" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 px-2 text-xs text-basalt-muted-foreground hover:text-basalt-destructive"
                          onClick={() => patch({ password: "", passwordState: "cleared" })}
                          aria-label="Clear proxy password"
                          disabled={saving}
                        >
                          <XCircle className="h-3 w-3" />
                        </Button>
                      )}
                  </div>
                  {form.passwordState === "cleared" && (
                    <p className="text-xs text-basalt-warning mt-0.5">
                      Password will be cleared on save
                    </p>
                  )}
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={onTest}
              disabled={testing || !form.host.trim() || !form.port}
              className="h-8 text-xs"
            >
              {testing ? <Loader2 className="h-3 w-3 animate-spin mr-1.5" /> : null}
              Test Connection
            </Button>
            {testResult && (
              <span
                className={`text-xs flex items-center gap-1 ${testResult.success ? "text-basalt-chart-5" : "text-basalt-destructive"}`}
              >
                {testResult.success ? (
                  <>
                    <CheckCircle className="h-3 w-3" />
                    Connected{testResult.ip ? ` via ${testResult.ip}` : ""} ({testResult.latencyMs}
                    ms)
                  </>
                ) : (
                  <>
                    <XCircle className="h-3 w-3" />
                    {testResult.error ?? "Connection failed"}
                  </>
                )}
              </span>
            )}
          </div>
        </SettingsCard>

        <SettingsCard title="Upstream routing" icon={Route} tone="purple">
          <SettingNote>
            Copilot and GitHub use the proxy. Custom providers connect directly by default.
          </SettingNote>
          <Collapsible
            defaultOpen={
              data.enabled ||
              data.copilotPolicy !== "default" ||
              data.providerPolicies.some((p) => p.use_socks5 !== null)
            }
          >
            <CollapsibleTrigger className="w-full justify-between text-xs">
              Upstream policies
            </CollapsibleTrigger>
            <CollapsibleContent unstyled>
              <div className="space-y-3 pt-3">
                <PolicySelect
                  label="GitHub Copilot"
                  value={form.copilotPolicy}
                  onChange={(v) => patch({ copilotPolicy: v as "default" | "on" | "off" })}
                  options={[
                    ["default", "Default (On)"],
                    ["on", "Force On"],
                    ["off", "Force Off"],
                  ]}
                />
                {form.providerPolicies.length > 0 && (
                  <div className="border-t border-basalt-border/30 pt-2 space-y-2">
                    {form.providerPolicies.map((p) => (
                      <PolicySelect
                        key={p.id}
                        label={p.name}
                        value={String(p.use_socks5 ?? "null")}
                        onChange={(v) =>
                          patch({
                            providerPolicies: form.providerPolicies.map((item) =>
                              item.id === p.id
                                ? { ...item, use_socks5: v === "null" ? null : Number(v) }
                                : item,
                            ),
                          })
                        }
                        options={[
                          ["null", "Default (Off)"],
                          ["1", "Force On"],
                          ["0", "Force Off"],
                        ]}
                      />
                    ))}
                  </div>
                )}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </SettingsCard>
      </div>
    </div>
  );
}
