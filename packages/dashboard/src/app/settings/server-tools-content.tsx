"use client";

import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Switch,
} from "@nocoo/basalt";
import { Bug, Loader2, Search } from "@nocoo/basalt/icons";
import { useState } from "react";
import type { OptimizationInfo, ServerToolInfo } from "@/lib/types";
import { SettingNote, SettingsCard, ToggleSettingsCard, useSettingAction } from "./settings-ui";

const DEBUG_ITEMS = [
  {
    id: "tool_call_debug",
    label: "Tool Call Debug",
    description: "Include tool-call details in live logs.",
  },
];

export function ServerToolsContent({
  data,
  debug,
}: {
  data: Record<string, ServerToolInfo>;
  debug: Record<string, OptimizationInfo>;
}) {
  const webSearch = data.web_search;
  const hasKey = webSearch?.has_api_key ?? false;
  const [enabled, setEnabled] = useState(webSearch?.enabled ?? false);
  const [expanded, setExpanded] = useState(Boolean(webSearch?.enabled || hasKey));
  const [apiKey, setApiKey] = useState("");
  const toggleAction = useSettingAction();
  const keyAction = useSettingAction();

  const onToggle = async (checked: boolean) => {
    setEnabled(checked);
    if (await toggleAction.putSetting("st_web_search_enabled", checked ? "true" : "false")) {
      if (checked) setExpanded(true);
    } else {
      setEnabled(!checked);
    }
  };

  const onSaveKey = async () => {
    if (!apiKey.trim()) return keyAction.setError("API key is required");
    if (await keyAction.putSetting("st_web_search_api_key", apiKey.trim())) setApiKey("");
  };

  return (
    <div className="settings-grid">
      <SettingsCard
        title="Web Search"
        icon={Search}
        tone="blue"
        action={
          <div className="flex items-center gap-2">
            {toggleAction.saving ? (
              <Loader2 className="h-3 w-3 animate-spin text-basalt-muted-foreground" />
            ) : null}
            <Switch
              id="st-web_search"
              aria-label="Web Search"
              checked={enabled}
              onCheckedChange={onToggle}
              disabled={toggleAction.saving}
            />
          </div>
        }
      >
        <SettingNote>Run web search through Tavily for Copilot requests.</SettingNote>
        {toggleAction.error ? (
          <p role="alert" className="text-xs text-basalt-destructive">
            {toggleAction.error}
          </p>
        ) : null}
        {!hasKey && enabled ? (
          <p className="text-xs text-basalt-warning">API key required for search functionality</p>
        ) : null}
        <Collapsible open={expanded} onOpenChange={setExpanded}>
          <CollapsibleTrigger className="w-full justify-between text-xs">
            API key · {hasKey ? "Configured" : "Not configured"}
          </CollapsibleTrigger>
          <CollapsibleContent unstyled>
            <div className="space-y-3 pt-3">
              <div className="flex gap-2">
                <Input
                  type="password"
                  aria-label="Tavily API key"
                  placeholder={hasKey ? "Update API key..." : "Enter Tavily API key..."}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  disabled={keyAction.saving}
                  className="h-8 flex-1 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={onSaveKey}
                  disabled={keyAction.saving || !apiKey.trim()}
                  className="h-8 shrink-0 px-3 text-xs"
                >
                  {keyAction.saving ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
                </Button>
              </div>
              <SettingNote>
                Get your API key at{" "}
                <a
                  href="https://tavily.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline hover:text-basalt-foreground"
                >
                  tavily.com
                </a>
              </SettingNote>
            </div>
          </CollapsibleContent>
        </Collapsible>
        {keyAction.error ? (
          <p role="alert" className="text-xs text-basalt-destructive">
            {keyAction.error}
          </p>
        ) : null}
      </SettingsCard>

      <ToggleSettingsCard
        title="Debugging"
        icon={Bug}
        tone="purple"
        prefix="debug"
        items={DEBUG_ITEMS}
        data={debug}
        emptyText="Debug settings not available"
      />
    </div>
  );
}
