"use client";

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  LayerCard,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@nocoo/basalt";
import { Banner } from "@nocoo/basalt/components/banner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nocoo/basalt/components/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@nocoo/basalt/components/table";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Layers,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Trash2,
} from "@nocoo/basalt/icons";
import { useState } from "react";
import { StatCard } from "@/components/stats/stat-card";
import { useEdgeManagement } from "@/hooks/use-edge-management";
import type {
  EdgeCompressionMode,
  EdgeDashboardInitialData,
  EdgeGroup,
  EdgeOriginStatus,
  EdgeStrategy,
} from "@/lib/types";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function originBadgeTone(
  state: EdgeOriginStatus["state"],
): "success" | "danger" | "warning" | "neutral" {
  if (state === "ready") return "success";
  if (state === "error") return "danger";
  if (state === "cooling") return "warning";
  return "neutral";
}

export function EdgeContent({ initial }: { initial: EdgeDashboardInitialData }) {
  const vm = useEdgeManagement(initial);
  const { status, models, groups, sessions, busy, error, notice } = vm;

  // Global config form draft
  const [strategy, setStrategy] = useState<EdgeStrategy>(status.config.strategy);
  const [compression, setCompression] = useState<EdgeCompressionMode>(status.config.compression);
  const [sessionTtl, setSessionTtl] = useState(String(status.config.session_ttl_sec));
  const [connectTimeout, setConnectTimeout] = useState(String(status.config.connect_timeout_ms));
  const [requestDeadline, setRequestDeadline] = useState(String(status.config.request_deadline_ms));
  const [streamIdle, setStreamIdle] = useState(String(status.config.stream_idle_timeout_ms));
  const [cooldown, setCooldown] = useState(String(status.config.cooldown_sec));
  const [rateLimitCooldown, setRateLimitCooldown] = useState(
    String(status.config.rate_limit_cooldown_sec),
  );

  // Origin dialog state
  const [originDialog, setOriginDialog] = useState<{
    open: boolean;
    mode: "add" | "edit";
    id: string;
    name: string;
    url: string;
    apiKey: string;
  }>({ open: false, mode: "add", id: "", name: "", url: "https://", apiKey: "" });

  // Group dialog state
  const [groupDialog, setGroupDialog] = useState<{
    open: boolean;
    mode: "add" | "edit";
    id: string;
    name: string;
    modelsText: string;
  }>({ open: false, mode: "add", id: "", name: "", modelsText: "" });

  const openAddOrigin = () =>
    setOriginDialog({ open: true, mode: "add", id: "", name: "", url: "https://", apiKey: "" });

  const openEditOrigin = (origin: EdgeOriginStatus) =>
    setOriginDialog({
      open: true,
      mode: "edit",
      id: origin.id,
      name: origin.name,
      url: origin.url ?? "",
      apiKey: "",
    });

  const submitOrigin = async () => {
    const ok =
      originDialog.mode === "add"
        ? await vm.addOrigin({
            id: originDialog.id.trim(),
            name: originDialog.name.trim() || originDialog.id.trim(),
            url: originDialog.url.trim(),
            api_key: originDialog.apiKey.trim(),
          })
        : await vm.updateOrigin(originDialog.id, {
            name: originDialog.name.trim(),
            url: originDialog.url.trim(),
            ...(originDialog.apiKey.trim() ? { api_key: originDialog.apiKey.trim() } : {}),
          });
    if (ok) setOriginDialog((prev) => ({ ...prev, open: false, apiKey: "" }));
  };

  const openAddGroup = () =>
    setGroupDialog({ open: true, mode: "add", id: "", name: "", modelsText: "" });

  const openEditGroup = (group: EdgeGroup) =>
    setGroupDialog({
      open: true,
      mode: "edit",
      id: group.id,
      name: group.name,
      modelsText: group.models.join(", "),
    });

  const submitGroup = async () => {
    const parsedModels = groupDialog.modelsText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const ok =
      groupDialog.mode === "add"
        ? await vm.createGroup({
            id: groupDialog.id.trim(),
            name: groupDialog.name.trim() || groupDialog.id.trim(),
            models: parsedModels,
          })
        : await vm.updateGroup(groupDialog.id, {
            name: groupDialog.name.trim(),
            models: parsedModels,
          });
    if (ok) setGroupDialog((prev) => ({ ...prev, open: false }));
  };

  const saveGlobalConfig = async () => {
    await vm.updateConfig({
      strategy,
      compression,
      session_ttl_sec: Number.parseInt(sessionTtl, 10),
      connect_timeout_ms: Number.parseInt(connectTimeout, 10),
      request_deadline_ms: Number.parseInt(requestDeadline, 10),
      stream_idle_timeout_ms: Number.parseInt(streamIdle, 10),
      cooldown_sec: Number.parseInt(cooldown, 10),
      rate_limit_cooldown_sec: Number.parseInt(rateLimitCooldown, 10),
    });
  };

  if (!status.enabled) {
    return (
      <Banner
        tone="warning"
        title="Raven Edge is disabled in proxy mode"
        description={
          <>
            Current runtime mode is <code>{status.runtime_mode}</code>. Restart Raven with{" "}
            <code>--mode hybrid</code> or <code>--mode edge</code> to enable multi-origin
            scheduling, model groups, and compressed remote transport.
          </>
        }
      />
    );
  }

  const cs = status.compression_stats;

  return (
    <div className="space-y-6">
      {error ? (
        <Banner role="alert" tone="danger" title="Operation failed" description={error} />
      ) : null}
      {notice ? <Banner tone="success" title="Updated" description={notice} /> : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Runtime Mode"
          value={status.runtime_mode.toUpperCase()}
          detail={status.ready ? "Ready to schedule" : "Waiting for catalog"}
          icon={Network}
        />
        <StatCard
          label="Upload Savings"
          value={`${cs.saved_pct.toFixed(1)}%`}
          detail={`${formatBytes(cs.wire_bytes)} / ${formatBytes(cs.plain_bytes)}`}
          icon={Activity}
        />
        <StatCard
          label="CAS Hit Rate"
          value={`${cs.cas_hit_rate.toFixed(1)}%`}
          detail={`${cs.cas_reused_refs} / ${cs.cas_total_refs} refs reused`}
          icon={Layers}
        />
        <StatCard
          label="Sticky Sessions"
          value={String(status.active_sessions)}
          detail={`${status.origins.length} origin(s) · ${models.length} model(s)`}
          icon={Server}
        />
      </div>

      <Tabs defaultValue="origins" className="min-w-0 space-y-4">
        <div className="overflow-x-auto pb-1">
          <TabsList className="w-max min-w-full flex-nowrap">
            <TabsTrigger value="origins">Origins ({status.origins.length})</TabsTrigger>
            <TabsTrigger value="config">Global Config</TabsTrigger>
            <TabsTrigger value="groups">Groups ({groups.length})</TabsTrigger>
            <TabsTrigger value="models">Models ({models.length})</TabsTrigger>
            <TabsTrigger value="sessions">Sessions ({sessions.length})</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="origins">
          <LayerCard>
            <LayerCard.Header>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">Origins &amp; Priority Order</h2>
                <p className="text-xs text-basalt-muted-foreground">
                  In auto mode, ready local always beats remotes. Remote API keys are stored only in
                  0600 edge_secrets.json.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {status.runtime_mode === "hybrid" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void vm.reconnectLocal()}
                  >
                    <RotateCcw className="size-basalt-icon" />
                    Reconnect Local
                  </Button>
                ) : null}
                <Button size="sm" disabled={busy} onClick={openAddOrigin}>
                  <Plus className="size-basalt-icon" />
                  Add Origin
                </Button>
              </div>
            </LayerCard.Header>
            <LayerCard.Body>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Origin</TableHead>
                      <TableHead>State</TableHead>
                      <TableHead>Version / Codec</TableHead>
                      <TableHead>Models</TableHead>
                      <TableHead>Inflight / TTFT</TableHead>
                      <TableHead>Enabled</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {status.origins.map((origin, idx) => (
                      <TableRow key={origin.id}>
                        <TableCell>
                          <div className="font-medium">{origin.name}</div>
                          <div className="text-xs text-basalt-muted-foreground">
                            <code>{origin.id}</code> · {origin.url ?? "in-process"}
                            {origin.key_prefix ? ` · ${origin.key_prefix}` : ""}
                          </div>
                          {origin.last_error ? (
                            <div className="text-xs text-basalt-danger">{origin.last_error}</div>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Badge tone={originBadgeTone(origin.state)}>{origin.state}</Badge>
                        </TableCell>
                        <TableCell>
                          <div className="text-xs">
                            v{origin.server_version ?? "legacy"} ·{" "}
                            <code>{origin.negotiated_codec}</code>
                          </div>
                          {origin.legacy_no_compression ? (
                            <Badge variant="outline" className="mt-1">
                              legacy (no compression)
                            </Badge>
                          ) : null}
                        </TableCell>
                        <TableCell>{origin.model_count}</TableCell>
                        <TableCell className="text-xs">
                          {origin.inflight} /{" "}
                          {origin.ewma_ttft_ms !== null ? `${origin.ewma_ttft_ms}ms` : "—"}
                        </TableCell>
                        <TableCell>
                          <Switch
                            checked={origin.enabled}
                            disabled={busy}
                            aria-label={`Toggle origin ${origin.id}`}
                            onCheckedChange={(checked) =>
                              void vm.updateOrigin(origin.id, { enabled: checked })
                            }
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy || idx === 0}
                              aria-label={`Move ${origin.id} up`}
                              onClick={() => void vm.moveOrigin(origin.id, -1)}
                            >
                              <ArrowUp className="size-basalt-icon" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy || idx === status.origins.length - 1}
                              aria-label={`Move ${origin.id} down`}
                              onClick={() => void vm.moveOrigin(origin.id, 1)}
                            >
                              <ArrowDown className="size-basalt-icon" />
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void vm.probeOrigin(origin.id)}
                            >
                              Probe
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void vm.resetOrigin(origin.id)}
                            >
                              Reset
                            </Button>
                            {origin.id !== "local" ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => openEditOrigin(origin)}
                                >
                                  Edit
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  aria-label={`Delete ${origin.id}`}
                                  onClick={() => void vm.deleteOrigin(origin.id)}
                                >
                                  <Trash2 className="size-basalt-icon text-basalt-danger" />
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                    {status.origins.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={7} className="text-center text-basalt-muted-foreground">
                          No origins configured yet. Click &ldquo;Add Origin&rdquo; to register a
                          remote Raven server.
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </div>
            </LayerCard.Body>
          </LayerCard>
        </TabsContent>

        <TabsContent value="config">
          <LayerCard>
            <LayerCard.Header>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">Unified Global Edge Configuration</h2>
                <p className="text-xs text-basalt-muted-foreground">
                  Applies across all models and Edge groups.
                </p>
              </div>
              <Button size="sm" disabled={busy} onClick={() => void saveGlobalConfig()}>
                Save Config
              </Button>
            </LayerCard.Header>
            <LayerCard.Body>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="edge-strategy">Strategy</Label>
                  <Select value={strategy} onValueChange={(v) => setStrategy(v as EdgeStrategy)}>
                    <SelectTrigger id="edge-strategy" aria-label="Strategy">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">auto (local first, balanced remotes)</SelectItem>
                      <SelectItem value="order">order (strict origin_order)</SelectItem>
                      <SelectItem value="balanced">balanced (inflight + EWMA TTFT)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="edge-compression">Compression</Label>
                  <Select
                    value={compression}
                    onValueChange={(v) => setCompression(v as EdgeCompressionMode)}
                  >
                    <SelectTrigger id="edge-compression" aria-label="Compression">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">auto (adaptive cas-v1 + zstd/gzip)</SelectItem>
                      <SelectItem value="cas-zstd">cas-zstd</SelectItem>
                      <SelectItem value="zstd">zstd</SelectItem>
                      <SelectItem value="off">off (plaintext)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="edge-session-ttl">Session TTL (sec)</Label>
                  <Input
                    id="edge-session-ttl"
                    value={sessionTtl}
                    onChange={(e) => setSessionTtl(e.target.value)}
                  />
                </div>
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="edge-cooldown">Base Cooldown (sec)</Label>
                  <Input
                    id="edge-cooldown"
                    value={cooldown}
                    onChange={(e) => setCooldown(e.target.value)}
                  />
                </div>
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="edge-rl-cooldown">429 Cooldown (sec)</Label>
                  <Input
                    id="edge-rl-cooldown"
                    value={rateLimitCooldown}
                    onChange={(e) => setRateLimitCooldown(e.target.value)}
                  />
                </div>
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="edge-connect-timeout">Connect Timeout (ms)</Label>
                  <Input
                    id="edge-connect-timeout"
                    value={connectTimeout}
                    onChange={(e) => setConnectTimeout(e.target.value)}
                  />
                </div>
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="edge-deadline">Request Deadline (ms)</Label>
                  <Input
                    id="edge-deadline"
                    value={requestDeadline}
                    onChange={(e) => setRequestDeadline(e.target.value)}
                  />
                </div>
                <div className="min-w-0 space-y-2">
                  <Label htmlFor="edge-idle">Stream Idle Timeout (ms)</Label>
                  <Input
                    id="edge-idle"
                    value={streamIdle}
                    onChange={(e) => setStreamIdle(e.target.value)}
                  />
                </div>
              </div>
            </LayerCard.Body>
          </LayerCard>
        </TabsContent>

        <TabsContent value="groups">
          <LayerCard>
            <LayerCard.Header>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">Edge Model Groups</h2>
                <p className="text-xs text-basalt-muted-foreground">
                  Exposed as <code>group/&lt;id&gt;</code> for Magpie and direct clients.
                </p>
              </div>
              <Button size="sm" disabled={busy} onClick={openAddGroup}>
                <Plus className="size-basalt-icon" />
                Add Group
              </Button>
            </LayerCard.Header>
            <LayerCard.Body>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Group</TableHead>
                      <TableHead>Models</TableHead>
                      <TableHead>Enabled</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {groups.map((group) => (
                      <TableRow key={group.id}>
                        <TableCell>
                          <div className="font-medium">{group.name}</div>
                          <code className="text-xs text-basalt-muted-foreground">
                            group/{group.id}
                          </code>
                        </TableCell>
                        <TableCell className="text-xs">{group.models.join(", ")}</TableCell>
                        <TableCell>
                          <Switch
                            checked={group.enabled}
                            disabled={busy}
                            aria-label={`Toggle group ${group.id}`}
                            onCheckedChange={(checked) =>
                              void vm.updateGroup(group.id, { enabled: checked })
                            }
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => openEditGroup(group)}
                            >
                              Edit
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              aria-label={`Delete group ${group.id}`}
                              onClick={() => void vm.deleteGroup(group.id)}
                            >
                              <Trash2 className="size-basalt-icon text-basalt-danger" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                    {groups.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={4} className="text-center text-basalt-muted-foreground">
                          No Edge model groups defined.
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </div>
            </LayerCard.Body>
          </LayerCard>
        </TabsContent>

        <TabsContent value="models">
          <LayerCard>
            <LayerCard.Header>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">Aggregated Model Catalog</h2>
                <p className="text-xs text-basalt-muted-foreground">
                  Deduplicated union across enabled origins plus non-shadowed Edge groups.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void vm.refreshModels()}
              >
                <RefreshCw className="size-basalt-icon" />
                Refresh
              </Button>
            </LayerCard.Header>
            <LayerCard.Body>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Model ID</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Origins</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {models.map((m) => (
                      <TableRow key={m.id}>
                        <TableCell>
                          <code>{m.id}</code>
                        </TableCell>
                        <TableCell>
                          <Badge tone={m.is_group ? "info" : "neutral"}>
                            {m.is_group ? "group" : "raw"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs">{m.origins.join(", ") || "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </LayerCard.Body>
          </LayerCard>
        </TabsContent>

        <TabsContent value="sessions">
          <LayerCard>
            <LayerCard.Header>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">Active Sticky Sessions</h2>
                <p className="text-xs text-basalt-muted-foreground">
                  Scoped per client API key, protocol, and target model/group.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || sessions.length === 0}
                onClick={() => void vm.clearSessions()}
              >
                Clear All
              </Button>
            </LayerCard.Header>
            <LayerCard.Body>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Key Hash</TableHead>
                      <TableHead>Origin</TableHead>
                      <TableHead>Protocol</TableHead>
                      <TableHead>Model</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sessions.map((s) => (
                      <TableRow key={s.key_hash}>
                        <TableCell>
                          <code>{s.key_hash}</code>
                        </TableCell>
                        <TableCell>{s.origin_id}</TableCell>
                        <TableCell>{s.protocol}</TableCell>
                        <TableCell>
                          <code>{s.model}</code>
                        </TableCell>
                      </TableRow>
                    ))}
                    {sessions.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={4} className="text-center text-basalt-muted-foreground">
                          No active sticky sessions.
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </div>
            </LayerCard.Body>
          </LayerCard>
        </TabsContent>
      </Tabs>

      <Dialog
        open={originDialog.open}
        onOpenChange={(open) => setOriginDialog((prev) => ({ ...prev, open }))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {originDialog.mode === "add"
                ? "Add Remote Origin"
                : `Edit Origin: ${originDialog.id}`}
            </DialogTitle>
            <DialogDescription>
              Remote API keys are persisted only in 0600 edge_secrets.json. Changing a URL requires
              a replacement API key.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {originDialog.mode === "add" ? (
              <div className="space-y-1">
                <Label htmlFor="origin-id">Origin ID</Label>
                <Input
                  id="origin-id"
                  placeholder="jp4"
                  value={originDialog.id}
                  onChange={(e) => setOriginDialog((p) => ({ ...p, id: e.target.value }))}
                />
              </div>
            ) : null}
            <div className="space-y-1">
              <Label htmlFor="origin-name">Name</Label>
              <Input
                id="origin-name"
                placeholder="Tokyo JP4"
                value={originDialog.name}
                onChange={(e) => setOriginDialog((p) => ({ ...p, name: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="origin-url">URL</Label>
              <Input
                id="origin-url"
                placeholder="https://jp4.via.mt"
                value={originDialog.url}
                onChange={(e) => setOriginDialog((p) => ({ ...p, url: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="origin-key">
                {originDialog.mode === "add" ? "API Key" : "Replacement API Key (optional)"}
              </Label>
              <Input
                id="origin-key"
                type="password"
                placeholder="rk-..."
                value={originDialog.apiKey}
                onChange={(e) => setOriginDialog((p) => ({ ...p, apiKey: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setOriginDialog((prev) => ({ ...prev, open: false }))}
            >
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void submitOrigin()}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={groupDialog.open}
        onOpenChange={(open) => setGroupDialog((prev) => ({ ...prev, open }))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {groupDialog.mode === "add"
                ? "Add Edge Model Group"
                : `Edit Group: group/${groupDialog.id}`}
            </DialogTitle>
            <DialogDescription>
              Provide one or more ordered raw model IDs separated by commas.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {groupDialog.mode === "add" ? (
              <div className="space-y-1">
                <Label htmlFor="group-id">Group ID</Label>
                <Input
                  id="group-id"
                  placeholder="coding"
                  value={groupDialog.id}
                  onChange={(e) => setGroupDialog((p) => ({ ...p, id: e.target.value }))}
                />
              </div>
            ) : null}
            <div className="space-y-1">
              <Label htmlFor="group-name">Name</Label>
              <Input
                id="group-name"
                placeholder="Coding Models"
                value={groupDialog.name}
                onChange={(e) => setGroupDialog((p) => ({ ...p, name: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-models">Models (comma-separated)</Label>
              <Input
                id="group-models"
                placeholder="gpt-5.6-sol, claude-sonnet-4"
                value={groupDialog.modelsText}
                onChange={(e) => setGroupDialog((p) => ({ ...p, modelsText: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setGroupDialog((prev) => ({ ...prev, open: false }))}
            >
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void submitGroup()}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
