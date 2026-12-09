"use client";

import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  LayerCard,
} from "@nocoo/basalt";
import { CodeBlock } from "@nocoo/basalt/components/code";
import {
  Cable,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Key,
  Monitor,
  Rocket,
  Shield,
  Terminal,
  X,
} from "@nocoo/basalt/icons";
import { useEffect, useState } from "react";
import { claudeCodeEnvConfig } from "@/app/connect/connect-content";
import { Github } from "@/components/icons/github";
import { useAuthConfig } from "@/hooks/use-auth-config";

const STORAGE_KEY = "raven-setup-dismissed";
const TOTAL_STEPS = 3;
let closedThisSession = false;

function StepDashboard() {
  const { authEnabled, isLoading, hasError } = useAuthConfig();
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Monitor className="h-5 w-5 text-basalt-primary" strokeWidth={1.5} />
        <h3 className="text-base font-semibold">Dashboard Access</h3>
      </div>
      <p className="text-sm text-basalt-muted-foreground">
        Raven runs locally on your machine. By default, the dashboard is open to anyone who can
        reach{" "}
        <code className="text-xs bg-basalt-secondary/70 px-1 py-0.5 rounded">localhost:7023</code> —
        no login required.
      </p>
      <LayerCard className="space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">Current mode</span>
          {isLoading || hasError ? (
            <Badge tone="neutral">
              {hasError ? (
                <>
                  <Monitor className="h-3 w-3" /> Unable to detect
                </>
              ) : (
                <>
                  <div className="h-3 w-3 animate-spin rounded-full border border-basalt-muted-foreground border-t-transparent" />{" "}
                  Loading…
                </>
              )}
            </Badge>
          ) : authEnabled ? (
            <Badge tone="success">
              <Shield className="h-3 w-3" /> Google OAuth
            </Badge>
          ) : (
            <Badge tone="neutral">
              <Monitor className="h-3 w-3" /> Local (no auth)
            </Badge>
          )}
        </div>
        {hasError && (
          <p className="text-xs text-basalt-muted-foreground">
            Could not fetch auth configuration. Refresh the page to retry.
          </p>
        )}
        {!isLoading && !hasError && !authEnabled && (
          <div className="space-y-2">
            <p className="text-xs text-basalt-muted-foreground">
              To enable Google OAuth login, set these environment variables before starting:
            </p>
            <CodeBlock>
              {
                "GOOGLE_CLIENT_ID=your-client-id\nGOOGLE_CLIENT_SECRET=your-client-secret\nNEXTAUTH_SECRET=your-random-secret"
              }
            </CodeBlock>
          </div>
        )}
        {!isLoading && !hasError && authEnabled && (
          <p className="text-xs text-basalt-muted-foreground">
            Google OAuth is configured. Only authenticated users can access the dashboard.
          </p>
        )}
      </LayerCard>
    </div>
  );
}

function StepCopilot() {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Github className="h-5 w-5 text-basalt-primary" strokeWidth={1.5} />
        <h3 className="text-base font-semibold">GitHub Copilot</h3>
      </div>
      <p className="text-sm text-basalt-muted-foreground">
        Authenticate via GitHub&apos;s Device Flow in your terminal when starting the proxy.
      </p>
      <LayerCard className="space-y-2">
        <p className="text-sm font-medium">Steps</p>
        <ol className="space-y-1.5 text-sm text-basalt-muted-foreground list-decimal list-inside">
          <li>Start the proxy server</li>
          <li>Open the printed GitHub Device Flow URL and enter the device code</li>
          <li>Authorize GitHub Copilot — the token is stored locally</li>
        </ol>
      </LayerCard>
      <CodeBlock>
        {
          "$ bun run dev\n\n[proxy] GitHub Device Flow — authorize at:\n[proxy]   https://github.com/login/device\n[proxy]   Code: ABCD-1234\n[proxy] ✓ Authenticated as @your-github-username"
        }
      </CodeBlock>
    </div>
  );
}

function StepApiKey() {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Cable className="h-5 w-5 text-basalt-primary" strokeWidth={1.5} />
        <h3 className="text-base font-semibold">Connect Your Tools</h3>
      </div>
      <p className="text-sm text-basalt-muted-foreground">
        Create an API key on the{" "}
        <strong>
          <Key className="inline h-3.5 w-3.5" /> Connect
        </strong>{" "}
        page, then point your tools at Raven.
      </p>
      <LayerCard className="space-y-2">
        <div className="flex items-center gap-1.5">
          <Terminal className="h-3.5 w-3.5 text-basalt-muted-foreground" />
          <p className="text-sm font-medium">Claude Code config</p>
        </div>
        <CodeBlock>{claudeCodeEnvConfig("http://localhost:7024")}</CodeBlock>
      </LayerCard>
      <p className="text-xs text-basalt-muted-foreground">
        Use{" "}
        <a
          href="https://github.com/farion1231/cc-switch"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 font-medium text-basalt-primary hover:underline"
        >
          CC Switch <ExternalLink className="h-3 w-3" />
        </a>{" "}
        to switch between Raven and direct Anthropic API.
      </p>
    </div>
  );
}

export function SetupWizard() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [dismiss, setDismiss] = useState(false);

  useEffect(() => {
    if (closedThisSession) return;
    try {
      if (localStorage.getItem(STORAGE_KEY) !== "true") setOpen(true);
    } catch {
      setOpen(true);
    }
  }, []);

  function handleClose(nextOpen: boolean) {
    if (nextOpen) return;
    if (dismiss) {
      try {
        localStorage.setItem(STORAGE_KEY, "true");
      } catch {
        // best effort
      }
    }
    closedThisSession = true;
    setOpen(false);
    setStep(0);
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent size="xl">
        <DialogClose
          aria-label="Close"
          className="absolute top-4 right-4 inline-flex h-8 w-8 items-center justify-center rounded-lg text-basalt-muted-foreground hover:bg-basalt-accent hover:text-basalt-foreground"
        >
          <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
        </DialogClose>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-8">
            <Rocket className="h-5 w-5 text-basalt-primary" strokeWidth={1.5} /> Welcome to Raven
          </DialogTitle>
          <DialogDescription>Let&apos;s get you set up in a few quick steps.</DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-center py-2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center">
              <div
                className={`flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-semibold ${
                  i === step
                    ? "border-basalt-primary bg-basalt-primary text-basalt-primary-foreground"
                    : i < step
                      ? "border-basalt-primary bg-basalt-primary/10 text-basalt-primary"
                      : "border-basalt-muted-foreground/30 text-basalt-muted-foreground/50"
                }`}
              >
                {i + 1}
              </div>
              {i < TOTAL_STEPS - 1 && (
                <div
                  className={`mx-1 h-0.5 w-10 rounded-full ${i < step ? "bg-basalt-primary" : "bg-basalt-muted-foreground/20"}`}
                />
              )}
            </div>
          ))}
        </div>

        <div className="min-h-[260px]">
          {step === 0 && <StepDashboard />}
          {step === 1 && <StepCopilot />}
          {step === 2 && <StepApiKey />}
        </div>

        <DialogFooter className="flex-row items-center sm:justify-between">
          <label className="flex items-center gap-2 text-xs text-basalt-muted-foreground select-none cursor-pointer">
            <input
              type="checkbox"
              checked={dismiss}
              onChange={(e) => setDismiss(e.target.checked)}
              className="rounded"
            />
            Don&apos;t show again
          </label>
          <div className="flex items-center gap-2">
            {step > 0 && (
              <Button variant="outline" size="sm" onClick={() => setStep((s) => s - 1)}>
                <ChevronLeft className="h-4 w-4" /> Back
              </Button>
            )}
            {step < TOTAL_STEPS - 1 ? (
              <Button size="sm" onClick={() => setStep((s) => s + 1)}>
                Next <ChevronRight className="h-4 w-4" />
              </Button>
            ) : (
              <Button size="sm" onClick={() => handleClose(false)}>
                Get Started <Rocket className="h-4 w-4" />
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
