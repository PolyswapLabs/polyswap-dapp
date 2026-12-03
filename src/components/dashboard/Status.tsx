import { cva } from "class-variance-authority";
import { Icon } from "@/components/icons";
import { cn } from "@/utils/cn";
import type { SwapStatus } from "@/types/viewModels";

type StatusKind = SwapStatus | "draft" | "blocked";

const status = cva(
  "inline-flex min-h-6 shrink-0 items-center gap-1.5 border border-ink px-2.5 py-1 text-[11px] leading-none font-semibold tracking-[0.1em]",
  {
    variants: {
      kind: {
        draft: "bg-paper-3 text-ink-3",
        waiting: "bg-paper text-ink",
        ready: "bg-accent text-paper",
        blocked: "border-no bg-no/10 text-ink",
        done: "bg-yes text-paper",
        cancelled: "bg-paper-3 text-ink-3",
        expired: "bg-paper-3 text-ink-3",
      },
    },
    defaultVariants: { kind: "waiting" },
  }
);

const dotColor: Record<StatusKind, string | null> = {
  draft: null,
  waiting: "bg-warn",
  ready: "bg-paper",
  blocked: null,
  done: null,
  cancelled: null,
  expired: null,
};

const label: Record<StatusKind, string> = {
  draft: "DRAFT",
  waiting: "WAITING",
  ready: "READY",
  blocked: "BLOCKED",
  done: "FILLED",
  cancelled: "CANCELLED",
  expired: "EXPIRED",
};

interface Props {
  kind: Exclude<StatusKind, "blocked">;
  className?: string;
  fundingIssue?: string | null;
}

export function Status({ kind, className, fundingIssue }: Props) {
  const displayKind = kind === "ready" && fundingIssue ? "blocked" : kind;
  const dot = dotColor[displayKind];
  return (
    <span
      className={cn(status({ kind: displayKind }), className)}
      title={displayKind === "blocked" ? (fundingIssue ?? undefined) : undefined}
    >
      {dot && <span className={cn("pulse-dot inline-block h-1.5 w-1.5", dot)} aria-hidden />}
      {displayKind === "blocked" && <Icon.circleAlert size={13} className="text-no" aria-hidden />}
      {label[displayKind]}
    </span>
  );
}
