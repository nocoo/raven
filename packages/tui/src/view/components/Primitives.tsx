/** @jsxImportSource @opentui/react */
import type React from "react";
import type { BrailleRow } from "../../viewmodel/braille.ts";
import { computeSegmentedBar, renderBigNumber } from "../../viewmodel/format.ts";
import { THEME } from "../../viewmodel/theme.ts";

export function SolidPill({
  label,
  bg = THEME.pillBg,
  fg = THEME.pillFg,
  onClick,
}: {
  label: string;
  bg?: string;
  fg?: string;
  onClick?: () => void;
}) {
  return (
    <box
      flexShrink={0}
      backgroundColor={bg}
      paddingX={1}
      {...(onClick ? { onMouseDown: onClick } : {})}
    >
      <text fg={fg} bg={bg} wrapMode="none">
        <strong>{label}</strong>
      </text>
    </box>
  );
}

export function SectionHeader({
  index,
  title,
  right,
}: {
  index: string;
  title: string;
  right?: React.ReactNode;
}) {
  return (
    <box
      flexShrink={0}
      flexDirection="row"
      justifyContent="space-between"
      alignItems="center"
      border={["bottom"]}
      borderStyle="single"
      borderColor={THEME.hairline}
      paddingBottom={0}
    >
      <text flexShrink={0} wrapMode="none">
        <span fg={THEME.accent}>
          <strong>{index}</strong>
        </span>
        <span fg={THEME.fgMuted}> / </span>
        <span fg={THEME.fg}>
          <strong>{title}</strong>
        </span>
      </text>
      {typeof right === "string" ? (
        <text fg={THEME.fgDim} wrapMode="none">
          {right}
        </text>
      ) : (
        right
      )}
    </box>
  );
}

export function SegmentedBar({
  ratio,
  slots,
  warnBelow = -1,
}: {
  ratio: number;
  slots: number;
  warnBelow?: number;
}) {
  const { filled, empty, fg } = computeSegmentedBar(ratio, slots, warnBelow);
  return (
    <text flexShrink={0} wrapMode="none">
      <span fg={fg}>{filled}</span>
      <span fg={THEME.track}>{empty}</span>
    </text>
  );
}

export function BrailleCanvas({ rows }: { rows: readonly BrailleRow[] }) {
  return (
    <box flexDirection="column">
      {rows.map((runs, idx) => (
        <text key={idx} wrapMode="none">
          {runs.map((run, rIdx) => (
            <span key={rIdx} fg={run.fg}>
              {run.text}
            </span>
          ))}
        </text>
      ))}
    </box>
  );
}

export interface KpiItem {
  label: string;
  value: string;
  fg?: string;
}

export function BigKpiStrip({ items }: { items: readonly [KpiItem, KpiItem, KpiItem, KpiItem] }) {
  return (
    <box flexShrink={0} flexDirection="row" width="100%" marginY={0}>
      {items.map((item, idx) => {
        const [topLine, midLine, botLine] = renderBigNumber(item.value);
        const color = item.fg ?? THEME.pillBg;
        return (
          <box
            key={item.label}
            flexGrow={1}
            flexShrink={1}
            flexBasis={0}
            minWidth={0}
            overflow="hidden"
            flexDirection="column"
            alignItems="center"
            {...(idx < items.length - 1
              ? {
                  border: ["right" as const],
                  borderStyle: "single" as const,
                  borderColor: THEME.hairline,
                }
              : {})}
            paddingX={1}
          >
            <text fg={THEME.fgDim} wrapMode="none">
              {item.label}
            </text>
            <text fg={color} wrapMode="none">
              {topLine}
            </text>
            <text fg={color} wrapMode="none">
              {midLine}
            </text>
            <text fg={color} wrapMode="none">
              {botLine}
            </text>
          </box>
        );
      })}
    </box>
  );
}

export function ChipButton({
  label,
  active = false,
  tone = "default",
  onClick,
}: {
  label: string;
  active?: boolean;
  tone?: "default" | "primary" | "warn" | "err" | "ok";
  onClick?: () => void;
}) {
  const bg =
    tone === "primary"
      ? THEME.pillBg
      : tone === "err"
        ? "#2c1520"
        : tone === "warn"
          ? "#2a2315"
          : tone === "ok"
            ? "#13261d"
            : THEME.surfaceSel;
  const fg =
    tone === "primary"
      ? THEME.pillFg
      : tone === "err"
        ? THEME.err
        : tone === "warn"
          ? THEME.warn
          : tone === "ok"
            ? THEME.ok
            : active
              ? THEME.accent
              : THEME.fgDim;

  return (
    <box
      flexShrink={0}
      backgroundColor={bg}
      paddingX={1}
      {...(onClick ? { onMouseDown: onClick } : {})}
    >
      <text fg={fg} bg={bg} wrapMode="none">
        {tone === "primary" || active ? <strong>{label}</strong> : label}
      </text>
    </box>
  );
}

export function ModalShell({
  title,
  width = 78,
  height,
  footer,
  onClose,
  children,
}: {
  title: string;
  width?: number;
  height?: number;
  footer?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <box
      position="absolute"
      top={0}
      left={0}
      width="100%"
      height="100%"
      zIndex={50}
      alignItems="center"
      justifyContent="center"
    >
      <box
        width={width}
        {...(height !== undefined ? { height } : {})}
        maxHeight="88%"
        backgroundColor={THEME.surfaceModal}
        border
        borderStyle="single"
        borderColor={THEME.accentMid}
        flexDirection="column"
      >
        <box
          flexDirection="row"
          justifyContent="space-between"
          backgroundColor={THEME.surfaceSel}
          paddingX={1}
          border={["bottom"]}
          borderStyle="single"
          borderColor={THEME.hairline}
        >
          <text fg={THEME.fg}>
            <strong>{title}</strong>
          </text>
          <box onMouseDown={onClose}>
            <text fg={THEME.fgDim}>[Esc] ✕</text>
          </box>
        </box>
        <box flexDirection="column" padding={1} gap={1} flexGrow={1}>
          {children}
        </box>
        {footer && (
          <box
            flexDirection="row"
            justifyContent="flex-end"
            gap={1}
            paddingX={1}
            border={["top"]}
            borderStyle="single"
            borderColor={THEME.hairline}
          >
            {footer}
          </box>
        )}
      </box>
    </box>
  );
}
