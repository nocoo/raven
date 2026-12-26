import type { LucideIcon } from "@nocoo/basalt/icons";

const tones = {
  blue: "bg-basalt-info-tint text-basalt-info",
  purple: "bg-basalt-tag-violet text-basalt-tag-violet-foreground",
  teal: "bg-basalt-tag-teal text-basalt-tag-teal-foreground",
  orange: "bg-basalt-warning-tint text-basalt-warning",
};

export type SectionIconTone = keyof typeof tones;

export function SectionIcon({ icon: Icon, tone }: { icon: LucideIcon; tone: SectionIconTone }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex size-7 shrink-0 items-center justify-center rounded-basalt-md ${tones[tone]}`}
    >
      <Icon className="size-4" />
    </span>
  );
}
