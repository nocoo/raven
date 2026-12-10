"use client";

import { Badge, Button, ConfirmDialog, Field, Input, LayerCard, useConfirm } from "@nocoo/basalt";
import { Banner } from "@nocoo/basalt/components/banner";
import { PageHeader } from "@nocoo/basalt/components/page-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nocoo/basalt/components/select";
import { AlertCircle, Check, FilePlus2, PencilLine, Plus, Save, Undo2 } from "@nocoo/basalt/icons";
import { type ReactNode, useEffect, useId, useState } from "react";

export interface EditorClock {
  offset: number;
  zone: string;
  now: number;
}
export function useEditorClock(): EditorClock | null {
  const [clock, setClock] = useState<EditorClock | null>(null);
  useEffect(() => {
    setClock({
      offset: new Date().getTimezoneOffset(),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      now: Date.now(),
    });
  }, []);
  return clock;
}

export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);
}

export function TimezoneNote({ clock }: { clock: EditorClock }) {
  return <p className="text-xs text-basalt-muted-foreground">Local time · {clock.zone}</p>;
}

export function RoutingSelect({
  label,
  value,
  options,
  onChange,
  disabled = false,
  className = "",
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} className={className}>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} size="sm" className="w-full">
          <SelectValue placeholder="Choose…" />
        </SelectTrigger>
        <SelectContent
          position="popper"
          style={{ maxHeight: "min(20rem, var(--radix-select-content-available-height))" }}
        >
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

export function Feedback({ error, message }: { error?: string | null; message?: string | null }) {
  if (error)
    return (
      <Banner role="alert" tone="danger" size="sm" icon={<AlertCircle />} description={error} />
    );
  if (message)
    return (
      <Banner
        role="status"
        tone="neutral"
        size="sm"
        icon={<Check className="text-basalt-success" />}
        description={message}
      />
    );
  return null;
}

export function ConfigurationHeader({
  name,
  label,
  placeholder,
  onNameChange,
  isNew,
  dirty,
  busy,
  saving,
  onSave,
  onDiscard,
  children,
}: {
  name: string;
  label: string;
  placeholder: string;
  onNameChange: ((value: string) => void) | undefined;
  isNew: boolean;
  dirty: boolean;
  busy: boolean;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
  children?: React.ReactNode;
}) {
  return (
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-3 pb-3">
      <div className="min-w-0 flex-1 basis-52">
        {onNameChange ? (
          <div className="group relative">
            <Input
              aria-label={label}
              value={name}
              onChange={(event) => onNameChange(event.target.value)}
              placeholder={placeholder}
              maxLength={100}
              size="sm"
              className="routing-config-name pr-8 font-semibold"
            />
            <PencilLine
              className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-basalt-muted-foreground"
              aria-hidden="true"
            />
          </div>
        ) : (
          <h2 className="flex min-h-basalt-control-sm items-center text-basalt-sm font-semibold text-basalt-foreground">
            {name}
          </h2>
        )}
        {(dirty || isNew) && (
          <p
            className="mt-1 flex items-center gap-1.5 text-xs text-basalt-muted-foreground"
            role="status"
          >
            <span className="size-1.5 rounded-full bg-basalt-warning" aria-hidden="true" />
            {isNew ? "New draft · not saved" : "Unsaved changes"}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 max-sm:w-full max-sm:justify-end">
        {children}
        <Button size="sm" variant="ghost" onClick={onDiscard} disabled={(!dirty && !isNew) || busy}>
          <Undo2 className="size-3.5" />
          Discard
        </Button>
        <Button size="sm" onClick={onSave} disabled={(!dirty && !isNew) || busy} loading={saving}>
          <Save className="size-3.5" />
          Save changes
        </Button>
      </div>
    </header>
  );
}

export function RoutingWorkbenchShell<Item extends { id: string; name: string }>({
  title,
  description,
  newLabel,
  directoryHeading,
  navLabel,
  untitledLabel,
  legend,
  sectionLabel,
  discardEntity,
  items,
  active,
  draftName,
  dirty,
  busy,
  onSelect,
  renderItem,
  directoryFooter,
  children,
}: {
  title: string;
  description: string;
  newLabel: string;
  directoryHeading: string;
  navLabel: string;
  untitledLabel: string;
  legend: string;
  sectionLabel: string;
  discardEntity: string;
  items: Item[];
  active: Item | null;
  draftName: string;
  dirty: boolean;
  busy: boolean;
  onSelect: (item: Item | null) => void;
  renderItem: (item: Item, isActive: boolean) => ReactNode;
  directoryFooter?: ReactNode;
  children: (confirm: ReturnType<typeof useConfirm>["confirm"]) => ReactNode;
}) {
  const { confirm, dialogProps } = useConfirm();
  useUnsavedChanges(dirty);

  const choose = async (item: Item | null) => {
    if (active?.id === item?.id) return;
    if (
      dirty &&
      !(await confirm({
        title: "Discard unsaved changes?",
        description: `The current ${discardEntity} has changes that have not been saved.`,
        confirmLabel: "Discard changes",
        variant: "destructive",
      }))
    )
      return;
    onSelect(item);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={title}
        description={description}
        actions={
          <Button size="sm" onClick={() => void choose(null)} disabled={busy || !active}>
            <Plus className="size-4" />
            {newLabel}
          </Button>
        }
      />
      <div className="routing-workbench">
        <LayerCard padding="sm" className="routing-directory space-y-1">
          <div className="flex items-center justify-between px-2 pb-2 text-xs text-basalt-muted-foreground">
            <span>{directoryHeading}</span>
            <span className="tabular-nums">{items.length + (active ? 0 : 1)}</span>
          </div>
          <nav aria-label={navLabel} className="routing-directory-list">
            {!active && (
              <Button
                variant="secondary"
                className="routing-directory-item"
                aria-current="true"
                disabled={busy}
              >
                <FilePlus2 className="size-4 shrink-0 text-basalt-primary" />
                <span className="min-w-0 flex-1 truncate">{draftName.trim() || untitledLabel}</span>
                <Badge tone="warning" className="text-xs">
                  Draft
                </Badge>
              </Button>
            )}
            {items.map((item) => {
              const isActive = active?.id === item.id;
              return (
                <Button
                  key={item.id}
                  variant={isActive ? "secondary" : "ghost"}
                  className="routing-directory-item"
                  aria-current={isActive ? "true" : undefined}
                  onClick={() => void choose(item)}
                  disabled={busy}
                >
                  {renderItem(item, isActive)}
                </Button>
              );
            })}
          </nav>
          {directoryFooter}
        </LayerCard>
        <fieldset
          className="@container/editor min-w-0 routing-enter"
          key={active?.id ?? "new"}
          disabled={busy}
        >
          <legend className="sr-only">{legend}</legend>
          <section aria-label={sectionLabel} className="min-w-0">
            {children(confirm)}
          </section>
        </fieldset>
      </div>
      <ConfirmDialog {...dialogProps} />
    </div>
  );
}
