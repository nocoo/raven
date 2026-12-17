"use client";

import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  LayerCard,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@nocoo/basalt";
import { CodeBlock } from "@nocoo/basalt/components/code";
import { SectionRule } from "@nocoo/basalt/components/section-rule";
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
  AlertTriangle,
  Ban,
  BookOpen,
  ChevronRight,
  Code2,
  Cpu,
  ExternalLink,
  Key,
  Plug,
  Plus,
  Terminal,
  Trash2,
} from "@nocoo/basalt/icons";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { IPPolicyDialog } from "@/components/analytics/panels/ip-management";
import { CopyButton } from "@/components/copy-button";
import { LocalTime } from "@/components/local-time";
import { SectionIcon } from "@/components/section-icon";
import type { ApiKeyCreated, ApiKeyPublic, ConnectionInfo, ModelInfo } from "@/lib/types";

export function claudeCodeEnvConfig(baseUrl: string, model = "claude-sonnet-4"): string {
  return `{
  "ANTHROPIC_AUTH_TOKEN": "rk-...",
  "ANTHROPIC_BASE_URL": "${baseUrl}",
  "ANTHROPIC_MODEL": "${model}"
}`;
}

export function ConnectContent({
  keys,
  connectionInfo,
}: {
  keys: ApiKeyPublic[];
  connectionInfo: ConnectionInfo;
}) {
  const models: ModelInfo[] =
    connectionInfo.model_list ?? connectionInfo.models.map((id) => ({ id, owned_by: "unknown" }));

  return (
    <Tabs defaultValue="keys" className="w-full">
      <TabsList className="mb-4">
        {[
          { value: "keys", label: "Keys", Icon: Key },
          { value: "code", label: "Code", Icon: Code2 },
          { value: "models", label: "Models", Icon: Cpu },
        ].map(({ value, label, Icon }) => (
          <TabsTrigger key={value} value={value} className="gap-1.5">
            <Icon className="h-4 w-4" strokeWidth={1.5} />
            <span className="inline">{label}</span>
          </TabsTrigger>
        ))}
      </TabsList>

      <TabsContent value="keys">
        <ApiKeysSection keys={keys} />
      </TabsContent>

      <TabsContent value="code">
        <div className="space-y-4">
          <div className="settings-grid">
            <EndpointsSection info={connectionInfo} />
            <CodeExamplesSection info={connectionInfo} />
          </div>
          <SetupGuidesSection baseUrl={connectionInfo.base_url} />
        </div>
      </TabsContent>

      <TabsContent value="models">
        <p className="mb-3 text-sm text-basalt-muted-foreground">
          Cached GitHub Copilot model catalog exposed through Raven&apos;s OpenAI, Anthropic, and
          Gemini endpoints.
        </p>
        <ModelsSection models={models} />
      </TabsContent>
    </Tabs>
  );
}

function EndpointsSection({ info }: { info: ConnectionInfo }) {
  const endpoints = [
    ["Base URL", info.base_url],
    ["Chat Completions", `${info.base_url}${info.endpoints.chat_completions}`],
    ["OpenAI Responses", `${info.base_url}${info.endpoints.responses}`],
    ["Anthropic Messages", `${info.base_url}${info.endpoints.messages}`],
    ["Models", `${info.base_url}${info.endpoints.models}`],
    ["Embeddings", `${info.base_url}${info.endpoints.embeddings}`],
  ] as const;

  return (
    <LayerCard className="min-w-0">
      <LayerCard.Header>
        <h2 className="flex items-center gap-2.5 text-sm font-semibold text-basalt-foreground">
          <SectionIcon icon={Plug} tone="blue" /> Endpoints
        </h2>
      </LayerCard.Header>
      <LayerCard.Body className="divide-y divide-basalt-border/50">
        {endpoints.map(([label, value]) => (
          <div
            key={label}
            className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
          >
            <div className="min-w-0 space-y-1">
              <span className="block text-xs text-basalt-muted-foreground">{label}</span>
              <code
                className="block truncate font-mono text-xs text-basalt-foreground"
                title={value}
              >
                {value}
              </code>
            </div>
            <CopyButton value={value} />
          </div>
        ))}
      </LayerCard.Body>
    </LayerCard>
  );
}

function CodeExamplesSection({ info }: { info: ConnectionInfo }) {
  const [explicitModel, setExplicitModel] = useState(info.models[0] ?? "claude-sonnet-4");
  const model = JSON.stringify(explicitModel.trim() || "claude-sonnet-4");
  const examples = [
    {
      id: "curl",
      label: "curl",
      Icon: Terminal,
      code: `curl ${info.base_url}${info.endpoints.chat_completions} \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer rk-..." \\\n  -d '{"model": ${model.replace(/'/g, "'\\''")}, "stream": true, "messages": [{"role": "user", "content": "Hello!"}]}'`,
    },
    {
      id: "python",
      label: "Python",
      Icon: Code2,
      code: `from openai import OpenAI\n\nclient = OpenAI(base_url="${info.base_url}/v1", api_key="rk-...")\nresponse = client.chat.completions.create(model=${model}, messages=[{"role": "user", "content": "Hello!"}])\nprint(response.choices[0].message.content)`,
    },
    {
      id: "typescript",
      label: "TypeScript",
      Icon: Code2,
      code: `import Anthropic from "@anthropic-ai/sdk";\n\nconst client = new Anthropic({ baseURL: "${info.base_url}", apiKey: "rk-..." });\nconst message = await client.messages.create({ model: ${model}, max_tokens: 1024, messages: [{ role: "user", content: "Hello!" }] });\nconsole.log(message.content);`,
    },
  ];

  return (
    <LayerCard className="min-w-0 overflow-hidden">
      <LayerCard.Header>
        <h2 className="flex items-center gap-2.5 text-sm font-semibold text-basalt-foreground">
          <SectionIcon icon={Code2} tone="purple" /> Code examples
        </h2>
      </LayerCard.Header>
      <LayerCard.Body>
        <div className="max-w-xs space-y-1.5">
          <Label htmlFor="example-model">Model ID</Label>
          <Input
            id="example-model"
            size="sm"
            value={explicitModel}
            onChange={(e) => setExplicitModel(e.target.value)}
          />
        </div>
      </LayerCard.Body>
      <Tabs defaultValue="curl">
        <TabsList className="mx-4">
          {examples.map(({ id, label, Icon }) => (
            <TabsTrigger key={id} value={id} className="gap-1.5">
              <Icon className="h-3.5 w-3.5" strokeWidth={1.5} /> {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {examples.map(({ id, code }) => (
          <TabsContent key={id} value={id}>
            <CodeBlock attached>{code}</CodeBlock>
          </TabsContent>
        ))}
      </Tabs>
    </LayerCard>
  );
}

function SetupGuidesSection({ baseUrl }: { baseUrl: string }) {
  return (
    <Collapsible asChild>
      <LayerCard padding="none">
        <h2>
          <LayerCard.Header asChild>
            <CollapsibleTrigger className="border-solid text-sm font-semibold data-[state=open]:rounded-b-none">
              <span className="flex items-center gap-2.5">
                <SectionIcon icon={BookOpen} tone="orange" /> Client setup guides
              </span>
            </CollapsibleTrigger>
          </LayerCard.Header>
        </h2>
        <CollapsibleContent unstyled>
          <LayerCard.Body>
            <Tabs defaultValue="claude-code">
              <TabsList>
                <TabsTrigger value="claude-code">Claude Code</TabsTrigger>
                <TabsTrigger value="codex">Codex</TabsTrigger>
                <TabsTrigger value="cc-switch">CC Switch</TabsTrigger>
              </TabsList>
              <TabsContent value="claude-code" className="space-y-4 p-4">
                <p className="text-sm text-basalt-muted-foreground">
                  Add the following to your Claude Code{" "}
                  <code className="text-xs bg-basalt-secondary/70 px-1 py-0.5 rounded">
                    settings.json
                  </code>{" "}
                  env block:
                </p>
                <CodeBlock className="text-xs">{claudeCodeEnvConfig(baseUrl)}</CodeBlock>
                <LayerCard.Well className="flex items-start gap-2 text-xs text-basalt-muted-foreground">
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
                  <span>
                    Replace <code className="bg-basalt-secondary/70 px-1 rounded">rk-...</code> with
                    your API key from the Keys tab. Adjust model names as needed.
                  </span>
                </LayerCard.Well>
              </TabsContent>
              <TabsContent value="codex" className="space-y-4 p-4">
                <p className="text-sm text-basalt-muted-foreground">
                  Set these environment variables in your shell profile (<code>~/.bashrc</code>,{" "}
                  <code>~/.zshrc</code>):
                </p>
                <CodeBlock className="text-xs">{`export OPENAI_BASE_URL="${baseUrl}/v1"\nexport OPENAI_API_KEY="rk-..."`}</CodeBlock>
                <CodeBlock className="text-xs">{'codex "Explain this codebase"'}</CodeBlock>
              </TabsContent>
              <TabsContent value="cc-switch" className="space-y-4 p-4">
                <p className="text-sm text-basalt-muted-foreground">
                  <a
                    href="https://github.com/farion1231/cc-switch"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-basalt-primary hover:underline"
                  >
                    CC Switch <ExternalLink className="h-3 w-3" strokeWidth={1.5} />
                  </a>{" "}
                  toggles quickly between Raven and direct Anthropic API.
                </p>
                <CodeBlock title="Installation" className="text-xs">
                  brew install farion1231/tap/cc-switch
                </CodeBlock>
                <CodeBlock title="Usage" className="text-xs">
                  {"cc-switch raven\ncc-switch anthropic\ncc-switch status"}
                </CodeBlock>
                <div className="flex items-start gap-2 text-xs text-basalt-warning">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
                  <span>
                    Use the hyphenated ID (e.g. <code>claude-opus-4-8</code>) rather than the dotted
                    form so the status line resolves the full marketing name.
                  </span>
                </div>
              </TabsContent>
            </Tabs>
          </LayerCard.Body>
        </CollapsibleContent>
      </LayerCard>
    </Collapsible>
  );
}

function ModelsSection({ models }: { models: ModelInfo[] }) {
  if (models.length === 0) {
    return (
      <LayerCard padding="none">
        <LayerCard.Empty
          icon={<Cpu className="h-8 w-8" strokeWidth={1.5} />}
          title="No models available"
          description="Authenticate with GitHub Copilot and refresh the model catalog"
        />
      </LayerCard>
    );
  }
  const grouped = new Map<string, ModelInfo[]>();
  for (const m of models) {
    const key = m.owned_by || "unknown";
    const list = grouped.get(key) ?? [];
    list.push(m);
    grouped.set(key, list);
  }
  const sorted = [...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4 text-sm text-basalt-muted-foreground">
        <span>{models.length} models available</span>
      </div>
      <SectionRule title="Copilot Models">
        <div className="space-y-4">
          {sorted.map(([vendor, list]) => (
            <LayerCard key={vendor} padding="none" className="overflow-hidden">
              <LayerCard.Header className="items-center">
                <h3 className="flex items-center gap-2.5 text-sm font-semibold text-basalt-foreground">
                  <SectionIcon icon={Cpu} tone="purple" />
                  {vendor.charAt(0).toUpperCase() + vendor.slice(1)}
                </h3>
                <Badge tone="neutral" className="text-xs">
                  {list.length}
                </Badge>
              </LayerCard.Header>
              <div className="overflow-x-auto">
                <Table>
                  <TableBody>
                    {list.map((m) => (
                      <TableRow
                        key={m.id}
                        className="group cursor-pointer"
                        onClick={() => void navigator.clipboard.writeText(m.id)}
                        title="Click to copy"
                      >
                        <TableCell className="py-2">
                          <code className="font-mono text-xs">{m.id}</code>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </LayerCard>
          ))}
        </div>
      </SectionRule>
    </div>
  );
}

function ApiKeysSection({ keys: initialKeys }: { keys: ApiKeyPublic[] }) {
  const router = useRouter();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogInstance, setDialogInstance] = useState(0);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleOpenChange = useCallback((open: boolean) => {
    setDialogOpen(open);
    if (open) setDialogInstance((n) => n + 1);
  }, []);

  const handleAction = useCallback(
    async (id: string, action: "revoke" | "delete") => {
      setActionError(null);
      setActionLoading(id);
      try {
        const res = await fetch(
          action === "revoke" ? `/api/keys/${id}/revoke` : `/api/keys/${id}`,
          {
            method: action === "revoke" ? "POST" : "DELETE",
          },
        );
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          setActionError(data?.error?.message ?? `Request failed (${res.status})`);
          return;
        }
        router.refresh();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Action failed");
      } finally {
        setActionLoading(null);
      }
    },
    [router],
  );

  return (
    <LayerCard padding="none" className="overflow-hidden">
      <LayerCard.Header className="items-center gap-3">
        <h2 className="flex items-center gap-2.5 text-sm font-semibold text-basalt-foreground">
          <SectionIcon icon={Key} tone="teal" /> API keys
        </h2>
        <Dialog open={dialogOpen} onOpenChange={handleOpenChange}>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline" className="gap-1.5">
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} /> Create Key
            </Button>
          </DialogTrigger>
          <CreateKeyDialog
            key={dialogInstance}
            onCreated={() => {
              setDialogOpen(false);
              router.refresh();
            }}
          />
        </Dialog>
      </LayerCard.Header>

      {actionError && (
        <div
          role="alert"
          className="m-4 flex items-center gap-2 rounded-widget border border-basalt-destructive/40 bg-basalt-destructive/10 px-3 py-2"
        >
          <AlertTriangle
            className="h-3.5 w-3.5 text-basalt-destructive shrink-0"
            strokeWidth={1.5}
          />
          <p className="text-xs text-basalt-destructive">{actionError}</p>
        </div>
      )}

      {initialKeys.length === 0 ? (
        <LayerCard.Empty
          icon={<Key className="h-8 w-8" strokeWidth={1.5} />}
          title="No API keys yet"
          description="Create a key to authenticate client requests"
        />
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Key</TableHead>
                <TableHead className="hidden sm:table-cell">Created</TableHead>
                <TableHead className="hidden md:table-cell">Last Used</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-px">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {initialKeys.map((key) => (
                <TableRow key={key.id}>
                  <TableCell className="font-medium">
                    <Link
                      href={`/keys?key_id=${encodeURIComponent(key.id)}`}
                      className="text-basalt-primary hover:underline focus-visible:underline"
                    >
                      {key.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <code className="text-xs text-basalt-muted-foreground">
                      {key.key_prefix}...
                    </code>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell text-xs text-basalt-muted-foreground">
                    <LocalTime timestamp={key.created_at} precision="day" />
                  </TableCell>
                  <TableCell className="hidden md:table-cell text-xs text-basalt-muted-foreground">
                    {key.last_used_at !== null ? (
                      <LocalTime timestamp={key.last_used_at} precision="day" />
                    ) : (
                      "Never"
                    )}
                  </TableCell>
                  <TableCell>
                    {key.revoked_at ? (
                      <Badge tone="danger" variant="solid" className="text-[10px]">
                        Revoked
                      </Badge>
                    ) : (
                      <Badge tone="success" className="text-[10px]">
                        Active
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="pr-3">
                    <div className="flex items-center gap-1">
                      <IPPolicyDialog keyId={key.id} name={key.name} iconOnly />
                      <Tooltip disableHoverableContent>
                        <TooltipTrigger asChild>
                          <Button size="icon" variant="ghost" className="size-8" asChild>
                            <Link
                              href={`/keys?key_id=${encodeURIComponent(key.id)}`}
                              aria-label="IP activity"
                            >
                              <Activity className="size-3.5" strokeWidth={1.5} />
                              <span className="sr-only">IP activity</span>
                            </Link>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>IP activity</TooltipContent>
                      </Tooltip>
                      <Tooltip disableHoverableContent>
                        <TooltipTrigger asChild>
                          <Button
                            size="icon"
                            variant="ghost"
                            className={`size-8 ${key.revoked_at ? "text-basalt-destructive" : ""}`}
                            aria-label={key.revoked_at ? "Delete" : "Revoke"}
                            onClick={() =>
                              handleAction(key.id, key.revoked_at ? "delete" : "revoke")
                            }
                            disabled={actionLoading !== null}
                            loading={actionLoading === key.id}
                            icon={
                              key.revoked_at ? (
                                <Trash2 className="size-3.5" strokeWidth={1.5} />
                              ) : (
                                <Ban className="size-3.5" strokeWidth={1.5} />
                              )
                            }
                          />
                        </TooltipTrigger>
                        <TooltipContent>{key.revoked_at ? "Delete" : "Revoke"}</TooltipContent>
                      </Tooltip>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </LayerCard>
  );
}

function CreateKeyDialog({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    if (!name.trim() || loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(
          typeof data?.error === "string"
            ? data.error
            : (data?.error?.message ?? "Failed to create key"),
        );
        return;
      }
      setCreatedKey(((await res.json()) as ApiKeyCreated).key);
    } catch {
      setError("Failed to create key");
    } finally {
      setLoading(false);
    }
  };

  if (createdKey) {
    return (
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Key Created</DialogTitle>
          <DialogDescription>Copy this key now. It will not be shown again.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <LayerCard.Well className="flex items-center gap-2">
            <code className="text-xs font-mono flex-1 break-all select-all">{createdKey}</code>
            <CopyButton value={createdKey} />
          </LayerCard.Well>
          <div className="flex items-start gap-2 text-xs text-basalt-warning">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
            <span>This key will not be shown again. Store it securely.</span>
          </div>
        </div>
        <DialogFooter>
          <Button onClick={onCreated}>Done</Button>
        </DialogFooter>
      </DialogContent>
    );
  }

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Create API Key</DialogTitle>
        <DialogDescription>Give your key a descriptive name.</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="key-name">Name</Label>
        <Input
          id="key-name"
          placeholder="e.g. cursor-mbp, claude-code"
          value={name}
          disabled={loading}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleCreate()}
          maxLength={64}
        />
        {error && (
          <p role="alert" className="text-xs text-basalt-destructive">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <Button onClick={handleCreate} disabled={loading || !name.trim()}>
          {loading ? "Creating..." : "Create"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
