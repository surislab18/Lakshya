import type { Activity } from "../shared/types";
import { cn } from "@/lib/utils";

/** Status colours, one place: gold moving, red waiting on a person, grey otherwise. */
export function statusTone(activity: Activity | "none") {
  if (activity === "working") return { text: "text-gold", bg: "bg-gold" };
  if (activity === "attention") return { text: "text-destructive", bg: "bg-destructive" };
  return { text: "text-idle", bg: "bg-idle" };
}

/**
 * Status dot: gold and beating while working, red when a person is needed, grey otherwise.
 * `ring` adds a ring that leaves a red dot; `still` drops the beat where many dots sit side by side.
 */
export function Mark({ activity, className, ring = false, still = false }: { activity: Activity | "none"; className?: string; ring?: boolean; still?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-block size-2 shrink-0 rounded-full",
        statusTone(activity).bg,
        activity === "working" && !still && "animate-beat",
        (activity === "starting" || activity === "exited" || activity === "none") && "opacity-50",
        className,
      )}
    >
      {ring && activity === "attention" && <span className="absolute inset-0 animate-pulse-ring rounded-full border border-destructive" style={{ opacity: 0 }} />}
    </span>
  );
}
