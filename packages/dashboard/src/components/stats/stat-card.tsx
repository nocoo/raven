import { LayerCard } from "@nocoo/basalt";
import type { LucideIcon } from "@nocoo/basalt/icons";
import type { ComponentType } from "react";
import { cn } from "@/lib/utils";

const ACCENTS = {
  default: "text-basalt-foreground",
  danger: "text-basalt-danger",
  warning: "text-basalt-warning",
  success: "text-basalt-success",
} as const;

export function StatCard({
  icon: Icon,
  label,
  value,
  detail,
  variant = "default",
  accent = "default",
  className,
}: {
  icon: LucideIcon | ComponentType<{ className?: string }>;
  label: string;
  value: string;
  detail?: string;
  variant?: "default" | "compact";
  accent?: keyof typeof ACCENTS;
  className?: string;
}) {
  const compact = variant === "compact";
  return (
    <LayerCard
      padding={compact ? "sm" : "md"}
      className={cn("min-w-0", compact ? "flex items-center gap-3" : "", className ?? "")}
    >
      <div className={compact ? "contents" : "flex items-center gap-3"}>
        <div
          className={
            compact
              ? "flex size-8 shrink-0 items-center justify-center rounded-basalt-md bg-basalt-background"
              : "flex h-9 w-9 items-center justify-center rounded-basalt-widget bg-basalt-primary/10"
          }
        >
          <Icon
            className={
              compact
                ? "size-basalt-icon text-basalt-muted-foreground"
                : "h-4 w-4 text-basalt-primary"
            }
          />
        </div>
        <div className="min-w-0 flex-1">
          <p
            className={
              compact ? "truncate text-basalt-xs text-basalt-muted-foreground" : "text-card-label"
            }
          >
            {label}
          </p>
          <p
            className={cn(
              compact
                ? "text-base leading-tight font-semibold tabular-nums"
                : "text-xl font-semibold tracking-tight tabular-nums",
              ACCENTS[accent],
            )}
          >
            {value}
          </p>
          {detail && (
            <p
              className={
                compact ? "truncate text-basalt-xs text-basalt-muted-foreground" : "text-meta mt-1"
              }
            >
              {detail}
            </p>
          )}
        </div>
      </div>
    </LayerCard>
  );
}
