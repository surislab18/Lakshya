import type { Activity } from "../shared/types";
import { cn } from "@/lib/utils";

/** Status square: outline idle, filled working, red needs you. */
export function Mark({ activity, className }: { activity: Activity | "none"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2 shrink-0 shadow-[inset_0_0_0_1.5px_currentColor]",
        activity === "working" && "animate-beat bg-current",
        activity === "attention" && "bg-destructive text-destructive",
        (activity === "starting" || activity === "exited" || activity === "none") && "opacity-40",
        className,
      )}
    />
  );
}
