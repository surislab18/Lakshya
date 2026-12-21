// The Factory view, after the archer's target: what waits on a person sits at the centre, what moves
// without one circles it, and the line of stations below is where the items actually are. The meters
// track the factory's real KPI: how often it needs a person, and whether for the right reason.
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { NotebookPen, Plus, RotateCcw, TriangleAlert } from "lucide-react";
import type {
  Activity,
  CorrectionKind,
  Decision,
  FactoryConfig,
  Gate,
  GateKind,
  GateStatus,
  GateVerdict,
  ItemPlace,
  Persona,
  Station,
  Team,
  WorkItem,
  WorkKind,
} from "../shared/types";
import { AUTONOMY_LEVELS, ITEM_PLACES, STATIONS } from "../shared/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { api, timeAgo, type LiveState } from "./live";
import { Mark } from "./mark";
import { shortId, type Names } from "./names";

// ---------- vocabulary ----------

/** The stations items sit at, in line order. Learn is a loop over corrections, shown as its own band. */
const LINE: Station[] = ["find", "triage", "spec", "build", "check", "ship", "watch"];
/** Machine names short enough to sit on the target's ring. */
const MACHINE_SHORT: Record<Station, string> = {
  find: "Radar",
  triage: "Magnifier",
  spec: "Table",
  build: "Press",
  check: "Test rig",
  ship: "Dock",
  watch: "Periscope",
  learn: "Notebook",
};
const WORK_KINDS: WorkKind[] = ["feature", "bug", "chore", "follow-up"];
/** Station task states that mean an agent has the item in hand. */
const AT_WORK: string[] = ["submitted", "working", "input-required"];
const WORDS = ["Nothing", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];

const stationOf = (p: ItemPlace | Station) => STATIONS.find((s) => s.id === p);
/** "4 Press · Build", as the server names places. */
export function placeName(p: ItemPlace) {
  const s = stationOf(p);
  return s ? `${s.n} ${s.machine} · ${s.label}` : p === "done" ? "Done" : "Dropped";
}
/** "4 Build": for timelines, where the machine name is noise. */
const placeShort = (p: ItemPlace) => {
  const s = stationOf(p);
  return s ? `${s.n} ${s.label}` : p === "done" ? "Done" : "Dropped";
};

export const GATE_TAG: Record<GateKind, string> = {
  undo: "STOP · hard to undo",
  go: "GO",
  ship: "SHIP",
  churn: "CHURN",
  blocked: "BLOCKED",
  learn: "LEARN",
};
/** Queue order: what can't be undone first, then what's stuck, then sign-offs, then the rest. */
const PRIORITY: Record<GateKind, number> = { undo: 0, churn: 1, ship: 2, go: 3, blocked: 4, learn: 5 };
/** The verdicts each kind of gate takes (mirrors the server), first one is the main action. */
const VERDICTS: Record<GateKind, GateVerdict[]> = {
  go: ["approve", "send-back", "drop"],
  ship: ["approve", "send-back", "drop"],
  churn: ["approve", "send-back", "drop"],
  undo: ["approve", "send-back", "answer"],
  blocked: ["answer", "approve", "send-back"],
  learn: ["approve", "send-back"],
};
const VERDICT_LABEL: Record<GateKind, Partial<Record<GateVerdict, string>>> = {
  go: { approve: "Build it", "send-back": "Send back", drop: "Drop" },
  ship: { approve: "Ship it", "send-back": "Back to Build", drop: "Drop" },
  churn: { approve: "One more round", "send-back": "Back to Spec", drop: "Drop" },
  undo: { approve: "Go ahead", "send-back": "Send back", answer: "Answer" },
  blocked: { answer: "Answer", approve: "Approve", "send-back": "Send back" },
  learn: { approve: "Add the rule", "send-back": "Send back" },
};
export const GATE_STATUS: Record<GateStatus, string> = {
  open: "Waiting on you",
  approved: "Approved",
  "sent-back": "Sent back",
  answered: "Answered",
  dropped: "Dropped",
  auto: "Settled by the factory",
};
const CORRECTION_LABEL: Record<CorrectionKind, string> = {
  "sent-back": "Sent back",
  overruled: "Overruled",
  "not-worth-asking": "Not worth asking",
  "should-have-asked": "Should have asked",
  "moved-back": "Moved back",
};

const isOpenItem = (i: WorkItem) => i.place !== "done" && i.place !== "dropped";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
/** A duration as a big number and its unit, for the readings: ["9", "min"]. */
function durParts(ms: number): [string, string] {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return [String(s), "sec"];
  const m = Math.round(s / 60);
  if (m < 60) return [String(m), "min"];
  const h = m / 60;
  if (h < 24) return [String(h < 10 ? Math.round(h * 10) / 10 : Math.round(h)), "hr"];
  const d = h / 24;
  return [String(d < 10 ? Math.round(d * 10) / 10 : Math.round(d)), d < 1.05 ? "day" : "days"];
}

/** Re-render on an interval, so ages and stall checks stay current. */
function useTick(ms: number) {
  const [, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

const smooth = (): ScrollBehavior => (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
/** Bring the gates queue into view and put focus on its heading. */
function scrollToQueue() {
  const el = document.getElementById("needs-you-title");
  if (!el) return;
  el.scrollIntoView({ behavior: smooth(), block: "start" });
  el.focus({ preventScroll: true });
}

export function sortGates(gates: Gate[]) {
  return gates.slice().sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || a.createdAt - b.createdAt);
}

/** Why an item has stopped moving with nobody deciding anything, or null if it hasn't. */
export function stalledReason(item: WorkItem, s: LiveState, names: Names, cfg?: FactoryConfig): string | null {
  if (item.waiting || !isOpenItem(item)) return null;
  const task = item.dispatchTask ? s.tasks.find((t) => t.id === item.dispatchTask) : undefined;
  if (task) {
    const st = task.status.state;
    if (st === "failed" || st === "canceled" || st === "rejected") return `Its station task was ${st === "failed" ? "marked failed" : st}.`;
    // A task the station completed without moving the item on. The grace period skips the moment
    // between the station's move closing its task and the item's own update arriving.
    if (st === "completed" && Date.now() - task.metadata.updatedAt > 5000) return "Its station closed the task without moving it on.";
  }
  const owner = item.owner ? names.session.get(item.owner) : undefined;
  if (owner?.activity === "exited") return `${shortId(owner.id)}, the agent working it, has stopped.`;
  if (!item.dispatchTask && cfg?.stations[item.place as Station] && Date.now() - item.updatedAt > 20_000) return "Its station never picked it up.";
  return null;
}

/**
 * The two gates across the line, GO before Build and STOP before Ship, and whether each needs a
 * person at this autonomy level. `waiting` counts items stopped at it now.
 */
function gateRule(kind: "go" | "ship", level: number, waiting: number) {
  const auto = kind === "go" ? level >= 5 : level >= 4;
  const name = kind === "go" ? "GO" : "STOP";
  const caption = kind === "go" ? (auto ? "the factory decides" : "you decide what's built") : level >= 4 ? "stops if hard to undo" : "every change";
  const lit = waiting > 0;
  const status = lit ? `${plural(waiting, "item")} waiting on you` : auto ? "settled by the factory" : "stops for you";
  const sign = kind === "go" ? (auto ? "GO · auto" : "GO · you") : auto ? "STOP · hard to undo" : "STOP · all";
  return { auto, name, caption, lit, status, sign };
}

// ---------- shared styles ----------

/** Small mono label inside running text: kinds, states, machine names. */
const MONO = "font-mono text-[11px] uppercase tracking-[0.14em]";
const FIELD_LABEL = "eyebrow text-muted-foreground";
const PRIMARY = "h-11 px-5 text-[15px] font-semibold has-[>svg]:px-5";
const BTN_LINE =
  "inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-[2px] border border-foreground/70 px-5 text-[15px] text-foreground transition-colors hover:border-foreground hover:bg-accent disabled:pointer-events-none disabled:opacity-50";
const BTN_QUIET =
  "inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-gold-dim px-3 py-1 text-left text-sm text-foreground transition-colors hover:border-gold hover:text-gold disabled:pointer-events-none disabled:opacity-50";
const BTN_TEXT =
  "inline-flex min-h-11 shrink-0 items-center px-1 text-[15px] underline decoration-1 underline-offset-4 transition-colors hover:text-gold disabled:pointer-events-none disabled:opacity-50";
const LINK = "text-gold underline decoration-1 underline-offset-4 transition-colors hover:text-foreground";

// ---------- signs ----------

/** Road-sign shapes: an octagon stops, a plate says GO, a diamond warns, a page proposes a rule. */
function GateGlyph({ kind, className }: { kind: GateKind; className?: string }) {
  const line = { fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinejoin: "miter" } as const;
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5 shrink-0", className)}>
      {kind === "ship" || kind === "undo" ? (
        <polygon points="5,1 11,1 15,5 15,11 11,15 5,15 1,11 1,5" {...line} />
      ) : kind === "go" ? (
        <>
          <rect x="1" y="3" width="14" height="10" {...line} />
          <path d="M6.5 5.5 L9.5 8 L6.5 10.5" {...line} />
        </>
      ) : kind === "learn" ? (
        <>
          <rect x="3" y="1" width="10" height="14" {...line} />
          <path d="M6 5.5 H10 M6 8.5 H10" {...line} />
        </>
      ) : (
        <polygon points="8,1 15,8 8,15 1,8" {...line} />
      )}
    </svg>
  );
}

/** The gate's sign. Red only while it waits on a person. */
export function GateSign({ gate, className }: { gate: Pick<Gate, "kind" | "status">; className?: string }) {
  const open = gate.status === "open";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 px-1.5 py-1 font-mono text-[11px] font-bold uppercase leading-none tracking-[0.12em]",
        open ? "bg-destructive text-destructive-foreground" : "text-muted-foreground shadow-[inset_0_0_0_1px_currentColor]",
        className,
      )}
    >
      <GateGlyph kind={gate.kind} className="size-3" />
      {GATE_TAG[gate.kind]}
    </span>
  );
}

// ---------- gates ----------

function WorthAsk({ gate }: { gate: Gate }) {
  const [error, setError] = useState<string | null>(null);
  const rate = (worthIt: boolean) => api(`/api/gates/${gate.id}/worth`, "POST", { worthIt }).catch((e) => setError((e as Error).message));
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" role="group" aria-label={`Was "${gate.title}" worth your attention?`}>
      <span className={cn(MONO, "text-muted-foreground")}>Worth your attention?</span>
      <button type="button" className={BTN_QUIET} onClick={() => rate(true)}>
        Yes
      </button>
      <button type="button" className={BTN_QUIET} onClick={() => rate(false)}>
        No, the factory should settle this
      </button>
      {error && (
        <p role="alert" className="basis-full text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * How a gate is drawn. queue: a hairline-separated entry in the Needs-you list, the note tucked away
 * until it's wanted. drawer: the red block inside the item's own drawer, the ask as its headline.
 * flyout: a bordered block for the Tasks flyout.
 */
type GateLook = "queue" | "drawer" | "flyout";

function GateBlock({ gate, s, names, onOpenItem, className, look }: { gate: Gate; s: LiveState; names: Names; onOpenItem?: (id: string) => void; className?: string; look: GateLook }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noteShown, setNoteShown] = useState(look !== "queue");
  /** The verdict that was pressed without the note it needs. */
  const [needNote, setNeedNote] = useState<GateVerdict | null>(null);
  const [nudge, setNudge] = useState(0);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const uid = useId();
  useEffect(() => {
    if (nudge) noteRef.current?.focus();
  }, [nudge]);

  const item = gate.itemId ? s.items.find((i) => i.id === gate.itemId) : undefined;
  const open = gate.status === "open";
  const verdicts = VERDICTS[gate.kind];
  const needsNote = verdicts.some((v) => v === "send-back" || v === "answer");
  const titleId = `${uid}-title`;
  const noteId = `${uid}-note`;
  const hintId = `${uid}-hint`;
  // In the drawer the item is already the page: a short ask makes the better headline.
  const shortAsk = !!gate.question.trim() && gate.question.length <= 140 && !gate.question.includes("\n");
  const heading = look === "drawer" && open && shortAsk ? gate.question : gate.title;
  const body = open && heading !== gate.question ? gate.question : null;

  const decide = async (verdict: GateVerdict) => {
    if ((verdict === "send-back" || verdict === "answer") && !note.trim()) {
      setNoteShown(true);
      setNeedNote(verdict);
      setNudge((n) => n + 1);
      return;
    }
    setBusy(true);
    setError(null);
    setNeedNote(null);
    try {
      await api(`/api/gates/${gate.id}/decide`, "POST", { verdict, note });
      setNote("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openItem = item && onOpenItem && look !== "drawer" && (
    <button type="button" className={cn("min-h-11 text-[15px]", LINK)} onClick={() => onOpenItem(item.id)}>
      Open the item
    </button>
  );

  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        "grid gap-3",
        look !== "queue" && "border p-4 sm:p-5",
        look !== "queue" && (open ? "border-destructive" : "border-gold-dim"),
        look === "drawer" && "sm:p-6",
        className,
      )}
    >
      <p className="font-mono text-xs leading-relaxed tracking-[0.06em] text-muted-foreground">
        <span className={cn("font-bold uppercase tracking-[0.1em]", open ? "text-destructive" : "text-muted-foreground")}>
          <GateGlyph kind={gate.kind} className="mr-1.5 inline size-3 align-[-1px]" />
          {GATE_TAG[gate.kind]}
          {look === "drawer" ? " gate" : ""}
        </span>
        {open
          ? look === "drawer"
            ? ` · asked ${timeAgo(gate.createdAt)} by ${names.who(gate.requestedBy)}`
            : ` · ${names.who(gate.requestedBy)} · ${timeAgo(gate.createdAt)}`
          : ` · ${GATE_STATUS[gate.status]}${gate.decidedAt ? ` ${timeAgo(gate.decidedAt)}` : ""}`}
      </p>
      <h3
        id={titleId}
        className={cn(
          "display [overflow-wrap:anywhere]",
          look === "drawer" ? "text-[clamp(1.6rem,4vw,2.125rem)] leading-[1.05]!" : look === "flyout" ? "text-2xl leading-[1.1]!" : "text-[28px] leading-[1.05]!",
        )}
      >
        {heading}
      </h3>
      {item && look !== "drawer" && (
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {item.title === gate.title ? (
            `At ${placeShort(item.place)}`
          ) : (
            <>
              Holds <span className="text-foreground">{item.title}</span> at {placeShort(item.place)}
            </>
          )}
        </p>
      )}
      {body && (
        <p className={cn("whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]", look === "drawer" ? "text-base text-foreground/90" : "text-[15px] text-muted-foreground")}>{body}</p>
      )}
      {gate.recommendation && (
        <p className="text-[15px] leading-relaxed [overflow-wrap:anywhere]">
          <span className={cn(MONO, "mr-2 text-gold")}>Recommends</span>
          {gate.recommendation}
        </p>
      )}
      {open && !!gate.options?.length && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Options: fill the note with one">
          {gate.options.map((o) => (
            <button
              key={o}
              type="button"
              aria-pressed={note === o}
              onClick={() => {
                setNote(o);
                setNoteShown(true);
                setNeedNote(null);
              }}
              className={cn(BTN_QUIET, note === o && "border-gold bg-gold text-primary-foreground hover:text-primary-foreground")}
            >
              {o}
            </button>
          ))}
        </div>
      )}
      {gate.evidence && (
        <details className="group">
          <summary className={cn(MONO, "flex min-h-9 cursor-pointer list-none items-center gap-2 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden")}>
            <span aria-hidden className="transition-transform group-open:rotate-90">
              ›
            </span>
            Evidence
          </summary>
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words border bg-card p-3 font-mono text-xs leading-relaxed">{gate.evidence}</pre>
        </details>
      )}
      {open ? (
        <form className="grid gap-3" onSubmit={(e) => e.preventDefault()}>
          {noteShown && (
            <div className="grid gap-2">
              <label htmlFor={noteId} className={FIELD_LABEL}>
                Note
                {needsNote && <span className="ml-1.5 normal-case tracking-normal">(needed to {verdicts.includes("answer") ? "answer or send back" : "send back"})</span>}
              </label>
              <Textarea
                ref={noteRef}
                id={noteId}
                rows={2}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                  if (e.target.value.trim()) setNeedNote(null);
                }}
                aria-invalid={needNote ? true : undefined}
                aria-describedby={needNote ? hintId : undefined}
                className="min-h-14 bg-card text-[15px] md:text-[15px]"
              />
              {needNote && (
                <p id={hintId} role="alert" className="text-sm text-destructive">
                  {needNote === "answer" ? "Write your answer here, then press Answer." : `Say what to change here, then press ${VERDICT_LABEL[gate.kind][needNote]}.`}
                </p>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {verdicts.map((v, i) =>
              i === 0 ? (
                <Button key={v} type="button" className={PRIMARY} disabled={busy} onClick={() => decide(v)}>
                  {VERDICT_LABEL[gate.kind][v]}
                </Button>
              ) : v === "send-back" || v === "drop" ? (
                <button key={v} type="button" className={cn(BTN_TEXT, v === "drop" && "text-muted-foreground")} disabled={busy} onClick={() => decide(v)}>
                  {VERDICT_LABEL[gate.kind][v]}
                </button>
              ) : (
                <button key={v} type="button" className={BTN_LINE} disabled={busy} onClick={() => decide(v)}>
                  {VERDICT_LABEL[gate.kind][v]}
                </button>
              ),
            )}
            {!noteShown && (
              <button
                type="button"
                className={cn(BTN_TEXT, "text-muted-foreground")}
                onClick={() => {
                  setNoteShown(true);
                  setNudge((n) => n + 1);
                }}
              >
                Add a note
              </button>
            )}
            {openItem}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </form>
      ) : (
        <>
          {gate.note && <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{gate.note}</p>}
          {gate.status !== "auto" && gate.worthIt === undefined && <WorthAsk gate={gate} />}
          {gate.worthIt !== undefined && <p className="text-sm text-muted-foreground">{gate.worthIt ? "You said it was worth your attention." : "You said the factory should settle asks like this."}</p>}
          {openItem && <div>{openItem}</div>}
        </>
      )}
    </article>
  );
}

/**
 * One gate: what's asked, the evidence, and only the verdicts this kind of gate takes. The Factory
 * view's queue and the item drawer draw their own looks of it; this one is for the Tasks flyout.
 */
export function GateCard({ gate, s, names, onOpenItem, className }: { gate: Gate; s: LiveState; names: Names; onOpenItem?: (id: string) => void; className?: string }) {
  return <GateBlock gate={gate} s={s} names={names} onOpenItem={onOpenItem} className={className} look="flyout" />;
}

function GatesQueue({ s, names, level, onOpenItem }: { s: LiveState; names: Names; level: number; onOpenItem: (id: string) => void }) {
  const open = sortGates(s.gates.filter((g) => g.status === "open"));
  const toRate = s.gates
    .filter((g) => g.status !== "open" && g.status !== "auto" && g.worthIt === undefined)
    .sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0))
    .slice(0, 6);
  const settled = [
    ...s.gates.filter((g) => g.status === "auto").map((g) => ({ at: g.createdAt, key: g.id, gate: g, item: s.items.find((i) => i.id === g.itemId) })),
    ...s.items.flatMap((i) => i.decisions.map((d) => ({ at: d.at, key: d.id, decision: d, item: i }))),
  ].sort((a, b) => b.at - a.at);

  return (
    <div className="grid content-start gap-10">
      <section aria-labelledby="needs-you-title">
        <div className="flex items-baseline justify-between gap-3 pb-2">
          <h2 id="needs-you-title" tabIndex={-1} className="eyebrow scroll-mt-6 text-gold">
            Needs you
          </h2>
          <span className={cn("font-mono text-xs", open.length ? "font-bold text-destructive" : "text-muted-foreground")}>{open.length ? plural(open.length, "gate") : "Clear"}</span>
        </div>
        {open.length === 0 ? (
          <div className="grid gap-3 border-t py-6">
            <p className="display text-[30px] italic leading-[1.1]!">Nothing needs you. The arrow is in flight.</p>
            <p className="text-sm leading-relaxed text-muted-foreground">
              At level {level} the line stops here for {level === 3 ? "specs and every change" : level === 4 ? "specs and hard-to-undo changes" : "hard-to-undo changes"}, churn, blockers and new rules.
            </p>
          </div>
        ) : (
          <ol>
            {open.map((g) => (
              <li key={g.id} className="border-t py-5">
                <GateBlock gate={g} s={s} names={names} onOpenItem={onOpenItem} look="queue" />
              </li>
            ))}
          </ol>
        )}
      </section>

      {toRate.length > 0 && (
        <section aria-labelledby="decided-title">
          <h3 id="decided-title" className="eyebrow text-gold">
            Recently decided
          </h3>
          <p className="mt-2 text-sm text-muted-foreground">Rate each ask. A no teaches the factory to settle asks like it.</p>
          <ol className="mt-3">
            {toRate.map((g) => (
              <li key={g.id} className="grid gap-2 border-t py-4">
                <div className="flex items-start gap-2.5">
                  <GateSign gate={g} className="mt-0.5" />
                  <span className="display min-w-0 text-xl leading-[1.15]! [overflow-wrap:anywhere]">{g.title}</span>
                </div>
                <p className="font-mono text-xs text-muted-foreground">
                  {GATE_STATUS[g.status]}
                  {g.decidedAt ? ` ${timeAgo(g.decidedAt)}, after ${duration(g.decidedAt - g.createdAt)} waiting` : ""}
                </p>
                <WorthAsk gate={g} />
              </li>
            ))}
          </ol>
        </section>
      )}

      {settled.length > 0 && (
        <details className="group">
          <summary className={cn(MONO, "flex min-h-11 cursor-pointer list-none items-center gap-2 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden")}>
            <span aria-hidden className="transition-transform group-open:rotate-90">
              ›
            </span>
            Settled by the factory <span className="text-foreground">{settled.length}</span>
          </summary>
          <p className="mt-1 text-sm text-muted-foreground">Gates the level let the line pass, and choices stations made on their own. Open an item to overrule a choice.</p>
          <ol className="mt-3">
            {settled.slice(0, 30).map((x) => (
              <li key={x.key} className="border-t py-3 text-sm">
                {"gate" in x && x.gate ? (
                  <p className="flex items-start gap-2">
                    <GateSign gate={x.gate} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{x.gate.title}</span>
                  </p>
                ) : "decision" in x && x.decision ? (
                  <p className="[overflow-wrap:anywhere]">
                    <span className="font-semibold">{x.decision.choice}</span> <span className="text-muted-foreground">instead of</span> {x.decision.alternative}
                    {x.decision.overruled && <span className={cn(MONO, "ml-2")}>overruled</span>}
                  </p>
                ) : null}
                <p className="mt-1 text-xs text-muted-foreground">
                  {x.item ? (
                    <button type="button" className="underline-offset-2 hover:text-foreground hover:underline" onClick={() => onOpenItem(x.item!.id)}>
                      {x.item.title}
                    </button>
                  ) : (
                    "No item"
                  )}
                  , {timeAgo(x.at)}
                </p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}

// ---------- the draw of the bow: autonomy ----------

/** Autonomy as the draw of a bow: 3, 4 or 5. 0-2 are one person with one assistant, not a factory. */
function AutonomyControl({ team, cfg }: { team: Team; cfg: FactoryConfig }) {
  const [pending, setPending] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Hold the picked level until the team update arrives, so the buttons don't flick back.
  useEffect(() => {
    if (pending !== null && cfg.autonomy === pending) setPending(null);
  }, [cfg.autonomy, pending]);
  const level = pending ?? cfg.autonomy;
  const info = AUTONOMY_LEVELS.find((l) => l.level === level);

  const set = async (n: number) => {
    if (busy || n === level) return;
    if (n === 5 && !confirm("Level 5, dark factory: agents decide what to build and ship it. Only hard-to-undo changes stop for you. Go to level 5?")) return;
    setError(null);
    setBusy(true);
    setPending(n);
    try {
      // Same call as team settings; the rest of the factory config goes back unchanged.
      await api(`/api/teams/${team.id}`, "PUT", { factory: { ...cfg, autonomy: n } });
    } catch (e) {
      setPending(null);
      setError(`Couldn't change the level: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-3 border-t pt-5">
      <p id="autonomy-label" className="eyebrow text-muted-foreground">
        Draw of the bow · Autonomy
      </p>
      <div role="group" aria-labelledby="autonomy-label" aria-busy={busy || undefined} className="relative flex items-center gap-3">
        <span aria-hidden className="absolute inset-x-0 top-1/2 h-px bg-gold" />
        {AUTONOMY_LEVELS.filter((l) => l.level >= 3).map((l) => {
          const on = l.level === level;
          return (
            <button
              key={l.level}
              type="button"
              aria-pressed={on}
              aria-label={`Level ${l.level}: ${l.name}`}
              onClick={() => set(l.level)}
              className={cn(
                "display relative grid size-14 shrink-0 place-items-center rounded-full border border-gold text-[28px] transition-colors duration-300",
                on ? "bg-gold text-primary-foreground" : "bg-background text-foreground hover:bg-accent",
              )}
            >
              {l.level}
            </button>
          );
        })}
      </div>
      <p className="display text-[26px] italic leading-[1.1]!">{info?.name}</p>
      <p className="max-w-[36ch] text-[15px] leading-relaxed text-muted-foreground">{info?.you}</p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

// ---------- the target ----------

/** A point on a circle as left/top percentages of its square box: clockwise from the top. */
function ringPoint(i: number, n: number, r: number) {
  const a = (i / n) * 2 * Math.PI;
  return { left: `${50 + r * Math.sin(a)}%`, top: `${50 - r * Math.cos(a)}%` };
}
/** Most dots in orbit at once; past this the rings would be noise. */
const ORBIT_CAP = 12;

function Target({ s, names, cfg, onStation }: { s: LiveState; names: Names; cfg: FactoryConfig; onStation: (st: Station) => void }) {
  const level = cfg.autonomy;
  const dark = level === 5;
  const gates = s.gates.filter((g) => g.status === "open").length;
  const tasks = new Map(s.tasks.map((t) => [t.id, t]));
  const moving = s.items.filter((i) => isOpenItem(i) && !i.waiting);
  const shown = moving.slice(0, ORBIT_CAP);
  const rings = [shown.filter((_, k) => k % 2 === 0), shown.filter((_, k) => k % 2 === 1)];
  const tone = (i: WorkItem) =>
    i.dispatchTask && AT_WORK.includes(tasks.get(i.dispatchTask)?.status.state ?? "") ? "bg-gold" : stalledReason(i, s, names, cfg) ? "bg-idle" : "bg-foreground";
  const waitingAt = (kind: GateKind) => s.gates.filter((g) => g.status === "open" && g.kind === kind && g.itemId).length;
  const centre = (
    <>
      <span className={cn("display text-[clamp(2.5rem,14cqw,5rem)] leading-[0.9]!", gates ? "text-destructive" : "text-foreground")}>{gates}</span>
      <span className="font-mono text-[clamp(8px,2.2cqw,11px)] uppercase tracking-[0.14em]">{gates === 0 ? "All clear" : gates === 1 ? "Needs you" : "Need you"}</span>
    </>
  );

  return (
    <div>
      <div className="@container relative mx-auto aspect-square w-full max-w-[580px]">
        <div aria-hidden className="absolute inset-[4%] rounded-full border border-gold-dim" />
        {rings.map((dots, r) => (
          <div
            key={r}
            aria-hidden
            className={cn("absolute rounded-full border", r === 0 ? "inset-[17%] animate-orbit border-dashed border-gold-dim" : "inset-[28%] animate-orbit-reverse border-border")}
          >
            {dots.map((i, k) => (
              <span key={i.id} className={cn("absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full", tone(i))} style={ringPoint(k + r * 0.5, dots.length, 50)} />
            ))}
          </div>
        ))}
        {gates > 0 && <div aria-hidden className="absolute inset-[37%] animate-pulse-ring rounded-full border border-destructive" style={{ opacity: 0.25 }} />}
        {gates > 0 ? (
          <button
            type="button"
            onClick={scrollToQueue}
            aria-label={`${plural(gates, "gate")} waiting for you. Go to the queue.`}
            className="absolute inset-[37%] flex flex-col items-center justify-center gap-0.5 rounded-full border border-destructive bg-card transition-colors hover:bg-accent"
          >
            {centre}
          </button>
        ) : (
          <div className="absolute inset-[37%] flex flex-col items-center justify-center gap-0.5 rounded-full border border-gold-dim bg-card">{centre}</div>
        )}
        {LINE.map((id, k) => {
          const st = stationOf(id)!;
          const items = s.items.filter((i) => i.place === id);
          const waiting = items.filter((i) => i.waiting).length;
          const rule = id === "build" ? gateRule("go", level, waitingAt("go")) : id === "ship" ? gateRule("ship", level, waitingAt("ship")) : undefined;
          const dim = dark && !waiting && !rule?.lit;
          const label = `${st.n} ${st.machine}, ${st.label}: ${items.length ? plural(items.length, "item") : "no items"}${waiting ? `, ${waiting} waiting on you` : ""}${rule ? `. ${rule.name} gate ${rule.status}, ${rule.caption}` : ""}. Show its column.`;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onStation(id)}
              aria-label={label}
              className={cn(
                "absolute z-10 grid w-max max-w-[6.5rem] -translate-x-1/2 -translate-y-1/2 justify-items-center gap-0.5 border bg-background px-1.5 py-1 text-center transition-[opacity,background-color] duration-700 hover:bg-accent focus-visible:opacity-100 @md:max-w-[8.5rem] @md:px-2.5",
                waiting ? "border-destructive" : "border-transparent",
                dim && "opacity-45 hover:opacity-100",
              )}
              style={ringPoint(k, LINE.length, 46)}
            >
              <span className="whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.08em] text-gold @md:text-[11px]">
                {st.n} {MACHINE_SHORT[id]}
              </span>
              <span className="display text-lg @md:text-2xl">
                {st.label}
                {items.length > 0 && <span className="ml-1 align-top font-mono text-[10px] text-muted-foreground @md:text-[11px]">{items.length}</span>}
              </span>
              {rule && (
                <span className={cn("font-mono text-[10px] font-bold uppercase leading-tight @md:text-[11px]", rule.lit ? "text-destructive" : rule.auto ? "text-muted-foreground" : "text-foreground")}>{rule.sign}</span>
              )}
              {/* On a small target the red edge alone marks it; the words need the room. */}
              {waiting > 0 && <span className="hidden font-mono text-[11px] font-bold uppercase text-destructive @md:block">{waiting} waiting</span>}
            </button>
          );
        })}
      </div>
      <p className="mt-7 text-center font-mono text-xs text-muted-foreground">
        In orbit: moving without you. At the centre: waiting for you.
        {moving.length > ORBIT_CAP && ` Showing ${ORBIT_CAP} of ${moving.length} in orbit.`}
      </p>
      <p className="sr-only">
        {plural(moving.length, "item")} moving without you, {plural(gates, "gate")} waiting for you.
      </p>
    </div>
  );
}

// ---------- the readings ----------

function Reading({ value, unit, label, detail, alert, onClick }: { value: string; unit?: string; label: string; detail?: string; alert?: boolean; onClick?: () => void }) {
  const body = (
    <>
      <span className={cn("display text-[clamp(2.75rem,6vw,4rem)]", alert && "text-destructive")}>
        {value}
        {unit && <span className="text-[26px] text-muted-foreground"> {unit}</span>}
      </span>
      <span className="text-sm leading-snug text-muted-foreground">{label}</span>
      {detail && <span className="font-mono text-[11px] leading-snug text-muted-foreground">{detail}</span>}
    </>
  );
  const cls = "grid min-w-0 content-start gap-1.5 py-5 text-left";
  return onClick ? (
    <button type="button" className={cn(cls, "transition-colors hover:bg-accent/50")} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function Meters({ s }: { s: LiveState }) {
  const open = s.items.filter(isOpenItem);
  const moving = open.filter((i) => !i.waiting).length;
  const waiting = s.gates.filter((g) => g.status === "open");
  const oldest = waiting.reduce((m, g) => Math.min(m, g.createdAt), Infinity);
  const decided = s.gates
    .filter((g) => g.status !== "open" && g.status !== "auto" && g.decidedAt)
    .sort((a, b) => b.decidedAt! - a.decidedAt!)
    .slice(0, 20);
  const waits = decided.map((g) => g.decidedAt! - g.createdAt).sort((a, b) => a - b);
  const median = waits.length ? (waits.length % 2 ? waits[(waits.length - 1) / 2]! : (waits[waits.length / 2 - 1]! + waits[waits.length / 2]!) / 2) : undefined;
  const [medianValue, medianUnit] = median === undefined ? ["–", undefined] : durParts(median);
  const rated = s.gates.filter((g) => g.worthIt !== undefined);
  const worth = rated.filter((g) => g.worthIt).length;
  const auto = s.gates.filter((g) => g.status === "auto").length;
  const choices = s.items.reduce((n, i) => n + i.decisions.length, 0);

  return (
    <section aria-label="Where your attention goes" className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-x-6 border-t sm:gap-x-8">
      <Reading
        value={open.length ? String(moving) : "–"}
        unit={open.length ? `of ${open.length}` : undefined}
        label="moving without you"
        detail={open.length ? `${Math.round((moving / open.length) * 100)}% of open items` : "no open items"}
      />
      <Reading
        value={String(waiting.length)}
        label="waiting on you"
        detail={waiting.length ? `oldest asked ${timeAgo(oldest)}` : "nothing waiting"}
        alert={waiting.length > 0}
        onClick={waiting.length ? scrollToQueue : undefined}
      />
      <Reading value={medianValue} unit={medianUnit} label="median wait for an answer" detail={decided.length ? `last ${plural(decided.length, "decision")}` : "no decisions yet"} />
      <Reading
        value={rated.length ? String(worth) : "–"}
        unit={rated.length ? `of ${rated.length}` : undefined}
        label="asks were worth asking"
        detail={rated.length ? `${Math.round((worth / rated.length) * 100)}% worth your attention` : "rate decided gates"}
      />
      <Reading value={String(auto + choices)} label="settled by the factory" detail={`${plural(auto, "gate")}, ${plural(choices, "choice")}`} />
    </section>
  );
}

function LearnBand({ s, team, persona, onOpenSettings }: { s: LiveState; team: Team; persona?: Persona; onOpenSettings: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const fresh = s.corrections.filter((c) => !c.consumedAt);
  const rules = s.gates.filter((g) => g.kind === "learn" && g.status === "open").length;
  const run = async () => {
    setBusy(true);
    setNote(null);
    try {
      await api(`/api/teams/${team.id}/learn`, "POST");
      setNote({ ok: true, text: `Sent to ${persona?.name ?? "Learn"}` });
      setTimeout(() => setNote(null), 4000);
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="station-learn" className="grid gap-x-10 gap-y-4 border-t py-6 md:grid-cols-[minmax(13rem,auto)_minmax(0,1fr)_auto] md:items-start">
      <div className="grid content-start gap-2">
        <h2 id="station-learn" className="eyebrow text-gold">
          8 Notebook · Learn
        </h2>
        {persona ? (
          <p className="flex items-center gap-2 text-sm">
            <span className="size-2 shrink-0" style={{ background: persona.color }} aria-hidden />
            {persona.name}
          </p>
        ) : (
          <button type="button" onClick={onOpenSettings} className="flex items-start gap-1.5 text-left text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> Unmanned: map a persona in team settings
          </button>
        )}
      </div>
      <div className="min-w-0">
        <p className="text-[15px] leading-relaxed">
          <span className="display text-2xl">{fresh.length}</span> new {fresh.length === 1 ? "correction" : "corrections"} from your gates and overrules
          <span className="text-muted-foreground"> · </span>
          <span className={cn(rules > 0 && "text-destructive")}>
            {plural(rules, "proposed rule")}
            {rules > 0 && " waiting on you"}
          </span>
          {rules > 0 && (
            <>
              {" "}
              <button type="button" className={LINK} onClick={scrollToQueue}>
                Read {rules === 1 ? "the rule" : "the rules"}
              </button>
            </>
          )}
        </p>
        {s.corrections.length > 0 ? (
          <ul className="mt-3">
            {s.corrections.slice(0, 3).map((c) => (
              <li key={c.id} className={cn("flex min-w-0 items-baseline gap-3 border-t py-2 text-sm", c.consumedAt && "text-muted-foreground")}>
                <span className={cn(MONO, "shrink-0 text-muted-foreground")}>{CORRECTION_LABEL[c.kind]}</span>
                <span className="truncate" title={c.text}>
                  {c.text}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            When you send something back, overrule a choice or say an ask wasn't worth it, it lands here. Learn turns patterns into rules you approve.
          </p>
        )}
      </div>
      <div className="grid justify-items-start gap-1.5 md:justify-items-end">
        <button type="button" className={BTN_LINE} disabled={busy || fresh.length === 0} onClick={run}>
          <NotebookPen className="size-4" aria-hidden /> Run Learn
        </button>
        {fresh.length === 0 && !note && <p className="text-xs text-muted-foreground">No new corrections to learn from</p>}
        <p role="status" className={cn("text-sm", note?.ok === false ? "text-destructive" : "text-muted-foreground")}>
          {note?.text}
        </p>
      </div>
    </section>
  );
}

// ---------- the line ----------

function PassDots({ passes, max }: { passes: number; max: number }) {
  const n = Math.max(max, passes);
  const label = `${passes} of ${max} round trips through Check used`;
  return (
    <span className="flex gap-1" role="img" aria-label={label} title={label}>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className={cn("size-1.5 rounded-full border", i < passes ? "border-foreground bg-foreground" : "border-idle")} />
      ))}
    </span>
  );
}

function ItemCard({ item, s, names, cfg, onOpenItem }: { item: WorkItem; s: LiveState; names: Names; cfg: FactoryConfig; onOpenItem: (id: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  const owner = item.owner ? names.session.get(item.owner) : undefined;
  const gate = item.waiting ? s.gates.find((g) => g.id === item.waiting) : undefined;
  const stall = stalledReason(item, s, names, cfg);
  const handBack = () => api(`/api/items/${item.id}/redispatch`, "POST").catch((e) => setError((e as Error).message));

  return (
    <article
      className={cn(
        "group relative grid gap-2 border p-3 text-sm transition-colors animate-in fade-in slide-in-from-left-4 duration-500 hover:border-gold-dim motion-reduce:animate-none",
        item.waiting ? "border-l-2 border-l-destructive hover:border-l-destructive" : "dimmable",
        stall && "border-dashed border-idle",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={cn(MONO, "tracking-[0.12em] text-muted-foreground")}>{item.kind}</span>
        {cfg.maxPasses > 0 && <PassDots passes={item.passes} max={cfg.maxPasses} />}
      </div>
      <h4 className="display line-clamp-3 text-xl leading-[1.1]! [overflow-wrap:anywhere]">
        <button type="button" onClick={() => onOpenItem(item.id)} className="text-left decoration-1 underline-offset-4 after:absolute after:inset-0 after:content-[''] group-hover:underline">
          {item.title}
        </button>
      </h4>
      {owner && (
        <p className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          <Mark activity={owner.activity} />
          <span className="min-w-0 truncate">{shortId(owner.id)}</span>
        </p>
      )}
      {(item.hardToUndo || item.waiting) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {item.hardToUndo && (
            <span className={cn(MONO, "px-1 py-px text-[10px] tracking-[0.12em] shadow-[inset_0_0_0_1px_currentColor]")} title={`Hard to undo: ${item.hardToUndo}`}>
              Hard to undo
            </span>
          )}
          {item.waiting && (
            <span className="flex items-center gap-1 font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-destructive">
              <GateGlyph kind={gate?.kind ?? "blocked"} className="size-3" />
              Waiting on you
            </span>
          )}
        </div>
      )}
      {stall && (
        <div className="relative z-10 grid gap-1.5">
          <p className="text-xs leading-snug text-muted-foreground">
            <span className={cn(MONO, "mr-1.5 font-bold text-foreground")}>Stalled</span>
            {stall}
          </p>
          <button type="button" className={cn(BTN_QUIET, "justify-self-start")} onClick={handBack} aria-label={`Hand "${item.title}" back to its station`} title={stall}>
            Hand back
          </button>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
    </article>
  );
}

const HEADER = "min-h-[9.5rem] border-b px-3 pt-3 pb-3";

function StationColumn(p: {
  station: Station;
  items: WorkItem[];
  persona?: Persona;
  s: LiveState;
  names: Names;
  cfg: FactoryConfig;
  lit: boolean;
  empty?: ReactNode;
  onOpenItem: (id: string) => void;
  onOpenSettings: () => void;
}) {
  const st = stationOf(p.station)!;
  const owners = p.items.map((i) => (i.owner ? p.names.session.get(i.owner) : undefined)).filter((x) => !!x);
  const lamp: Activity | "none" = owners.some((x) => x.activity === "working") ? "working" : owners.some((x) => x.activity !== "exited") ? "idle" : "none";

  return (
    <section
      id={`line-${p.station}`}
      tabIndex={-1}
      aria-labelledby={`station-${p.station}`}
      data-lit={p.lit || undefined}
      className="flex min-w-0 flex-1 basis-0 scroll-mt-6 flex-col border-r transition-[background-color,box-shadow] duration-700 focus-visible:outline-offset-[-2px] data-[lit]:bg-accent/70 data-[lit]:shadow-[inset_0_2px_0_var(--gold)]"
    >
      <header className={cn(HEADER, "dimmable")} title={st.does}>
        <div className="flex items-center justify-between gap-2">
          <span className={cn(MONO, "whitespace-nowrap text-gold")} title={st.machine}>
            {st.n} {MACHINE_SHORT[p.station]}
          </span>
          <Mark activity={lamp} />
        </div>
        <h3 id={`station-${p.station}`} className="display mt-2 text-[28px]">
          {st.label}
          {p.items.length > 0 && <span className="ml-2 align-middle font-mono text-xs text-muted-foreground">{p.items.length}</span>}
        </h3>
        {p.persona ? (
          <p className="mt-2 flex min-w-0 items-center gap-1.5 text-xs">
            <span className="size-2 shrink-0" style={{ background: p.persona.color }} aria-hidden />
            <span className="min-w-0 truncate">{p.persona.name}</span>
          </p>
        ) : (
          <button
            type="button"
            onClick={p.onOpenSettings}
            className="mt-2 flex items-start gap-1 text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            <TriangleAlert className="mt-px size-3 shrink-0" aria-hidden />
            <span>Unmanned: map a persona in team settings</span>
          </button>
        )}
        {p.station === "check" && (
          <p className="mt-1.5 flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
            <RotateCcw className="size-3 shrink-0" aria-hidden /> Fail: back round to 4
          </p>
        )}
      </header>
      <ol className="flex flex-1 flex-col gap-2 p-2">
        {p.items.map((i) => (
          // Keyed by place too, so an item that moves arrives with the belt's slide.
          <li key={`${i.id}@${i.place}`}>
            <ItemCard item={i} s={p.s} names={p.names} cfg={p.cfg} onOpenItem={p.onOpenItem} />
          </li>
        ))}
        {p.items.length === 0 && p.empty}
      </ol>
    </section>
  );
}

/** A gate across the line: GO between Spec and Build, STOP between Check and Ship. */
function GateMarker({ kind, level, waiting }: { kind: "go" | "ship"; level: number; waiting: number }) {
  const { auto, name, caption, lit, status } = gateRule(kind, level, waiting);
  return (
    <div role="group" aria-label={`${name} gate: ${status}, ${caption}`} className="relative flex w-12 shrink-0 flex-col items-center pt-3" title={`${name} gate: ${caption}`}>
      <span aria-hidden className={cn("absolute inset-y-0 left-1/2 -translate-x-1/2 border-l border-dashed", lit ? "border-destructive" : "border-gold-dim")} />
      <svg viewBox="0 0 44 44" className={cn("relative size-11", lit && "animate-gate-glow")} aria-hidden>
        {kind === "ship" ? (
          <polygon
            points="13,1.5 31,1.5 42.5,13 42.5,31 31,42.5 13,42.5 1.5,31 1.5,13"
            strokeWidth="1.5"
            className={lit ? "fill-destructive stroke-destructive" : "fill-background stroke-foreground"}
          />
        ) : (
          <rect
            x="1.5"
            y="8"
            width="41"
            height="28"
            strokeWidth="1.5"
            strokeDasharray={auto && !lit ? "4 3" : undefined}
            className={lit ? "fill-destructive stroke-destructive" : auto ? "fill-background stroke-idle" : "fill-background stroke-foreground"}
          />
        )}
        <text
          x="22"
          y="22.5"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={kind === "ship" ? 10 : 13}
          fontWeight="700"
          letterSpacing="0.06em"
          className={cn("font-mono", lit ? "fill-destructive-foreground" : auto && kind === "go" ? "fill-muted-foreground" : "fill-foreground")}
        >
          {name}
        </text>
      </svg>
      {lit && <span className="relative mt-1.5 bg-destructive px-1.5 font-mono text-xs font-bold text-destructive-foreground">{waiting}</span>}
      {auto && !lit && <span className="relative mt-1.5 bg-background px-1 font-mono text-[10px] uppercase tracking-widest text-muted-foreground shadow-[inset_0_0_0_1px_currentColor]">auto</span>}
      <span className="relative mt-2 bg-background py-1.5 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground [writing-mode:vertical-rl]">{caption}</span>
    </div>
  );
}

function DoneColumn({ done, dropped, onOpenItem }: { done: WorkItem[]; dropped: WorkItem[]; onOpenItem: (id: string) => void }) {
  return (
    <section aria-labelledby="station-done" className="dimmable flex w-40 shrink-0 flex-col">
      <header className={HEADER}>
        <span className={cn(MONO, "text-muted-foreground")}>Off the line</span>
        <h3 id="station-done" className="display mt-2 text-[28px]">
          Done
          <span className="ml-2 align-middle font-mono text-xs text-muted-foreground">{done.length}</span>
        </h3>
        <p className="mt-2 text-xs text-muted-foreground">{dropped.length} dropped</p>
      </header>
      <ol className="grid grid-cols-1 gap-0.5 p-2">
        {done.slice(0, 6).map((i) => (
          <li key={i.id}>
            <button type="button" className="flex min-h-8 w-full items-baseline gap-1.5 py-1 text-left text-sm hover:underline" onClick={() => onOpenItem(i.id)} title={i.title}>
              <span aria-hidden className="text-muted-foreground">
                ✓
              </span>
              <span className="min-w-0 truncate">{i.title}</span>
            </button>
          </li>
        ))}
        {done.length > 6 && <li className="py-1 text-xs text-muted-foreground">and {done.length - 6} more</li>}
      </ol>
      {dropped.length > 0 && (
        <details className="px-2 pb-2">
          <summary className={cn(MONO, "min-h-8 cursor-pointer py-1 text-muted-foreground hover:text-foreground")}>Dropped</summary>
          <ol className="mt-1 grid grid-cols-1 gap-0.5">
            {dropped.slice(0, 12).map((i) => (
              <li key={i.id}>
                <button type="button" className="w-full truncate py-1 text-left text-sm text-muted-foreground line-through hover:text-foreground" onClick={() => onOpenItem(i.id)} title={i.title}>
                  {i.title}
                </button>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

// ---------- add work ----------

function AddWorkDialog({ team, open, onOpenChange }: { team: Team; open: boolean; onOpenChange: (v: boolean) => void }) {
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [kind, setKind] = useState<WorkKind>("feature");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setTitle("");
      setSummary("");
      setKind("feature");
      setError(null);
    }
  }, [open]);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/teams/${team.id}/items`, "POST", { title, summary, kind });
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl sm:p-8">
        <form
          className="grid gap-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) add();
          }}
        >
          <DialogHeader className="gap-3 text-left sm:text-left">
            <p className="eyebrow text-gold">1 Radar · Find</p>
            <DialogTitle className="display text-[40px] font-normal">Add work</DialogTitle>
            <DialogDescription className="text-[15px] leading-relaxed">It goes on the line at 1 Find. The Scout looks at it first, then it moves down the stations.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor="work-title" className={FIELD_LABEL}>
              Title
            </label>
            <Input id="work-title" autoFocus maxLength={160} placeholder="Password reset emails arrive late" value={title} onChange={(e) => setTitle(e.target.value)} className="h-11" />
          </div>
          <div className="grid gap-2">
            <label htmlFor="work-details" className={FIELD_LABEL}>
              Details
            </label>
            <Textarea id="work-details" rows={4} placeholder="What you see, what you expect, links, anything the line should know" value={summary} onChange={(e) => setSummary(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <label htmlFor="work-kind" className={FIELD_LABEL}>
              Kind
            </label>
            <Select value={kind} onValueChange={(v) => setKind(v as WorkKind)}>
              <SelectTrigger id="work-kind" className="w-48 capitalize data-[size=default]:h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WORK_KINDS.map((k) => (
                  <SelectItem key={k} value={k} className="capitalize">
                    {k}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="items-center gap-3 sm:gap-5">
            <button type="button" className={BTN_TEXT} onClick={() => onOpenChange(false)}>
              Cancel
            </button>
            <Button type="submit" disabled={busy || !title.trim()} className={PRIMARY}>
              Add to the line
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------- the view ----------

function Headline({ gates, moving, anyItems }: { gates: number; moving: number; anyItems: boolean }) {
  if (gates > 0)
    return (
      <>
        <span className="italic text-destructive">{WORDS[gates] ?? String(gates)}</span> {gates === 1 ? "thing needs you." : "things need you."}
      </>
    );
  return (
    <>
      <span className="italic">Nothing</span> needs you. {moving ? "The line is moving." : anyItems ? "The line is clear." : "Nothing is on the line yet."}
    </>
  );
}

/** The software factory floor for one team. `s` is already narrowed to the team. */
export function FactoryView({
  s,
  team,
  names,
  onOpenItem,
  onOpenSettings,
}: {
  s: LiveState;
  team: Team;
  names: Names;
  onOpenItem: (id: string) => void;
  onOpenSettings: () => void;
}) {
  useTick(15_000);
  const [adding, setAdding] = useState(false);
  /** The station picked on the target, lit in the line for a moment. */
  const [lit, setLit] = useState<Station | null>(null);
  useEffect(() => {
    if (!lit) return;
    const t = setTimeout(() => setLit(null), 1800);
    return () => clearTimeout(t);
  }, [lit]);
  const cfg = team.factory!;
  const level = cfg.autonomy;
  const personaAt = (st: Station) => {
    const id = cfg.stations[st];
    return id ? s.personas.find((p) => p.id === id) : undefined;
  };
  const arrived = (i: WorkItem) => i.events.at(-1)?.at ?? i.createdAt;
  const at = (st: Station) =>
    s.items.filter((i) => i.place === st).sort((a, b) => Number(!a.waiting) - Number(!b.waiting) || arrived(a) - arrived(b));
  const waitingAt = (kind: GateKind) => s.gates.filter((g) => g.status === "open" && g.kind === kind && g.itemId).length;
  const tasks = new Map(s.tasks.map((t) => [t.id, t]));
  const atWork = s.items.filter((i) => isOpenItem(i) && !i.waiting && i.dispatchTask && AT_WORK.includes(tasks.get(i.dispatchTask)?.status.state ?? "")).length;
  const empty = s.items.length === 0;
  const dark = level === 5;
  const gates = s.gates.filter((g) => g.status === "open").length;
  const moving = s.items.filter((i) => isOpenItem(i) && !i.waiting).length;

  const showStation = (st: Station) => {
    const el = document.getElementById(`line-${st}`);
    if (!el) return;
    el.scrollIntoView({ behavior: smooth(), block: "start", inline: "center" });
    el.focus({ preventScroll: true });
    setLit(st);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background">
      <div className="mx-auto grid w-full max-w-[100rem] gap-10 px-[clamp(16px,3vw,48px)] pt-6 pb-12">
        {/* The target: the situation and the bow on the left, the line as rings, what needs you on the right. */}
        <section aria-labelledby="factory-headline" className="flex flex-wrap items-start gap-x-6 gap-y-10">
          {/* The situation and the target centre on each other. Beside them the queue scrolls in its own box, so a long queue doesn't push the readings and the line off the screen. */}
          <div className="flex min-w-0 flex-[4_1_844px] flex-wrap items-center gap-x-6 gap-y-10">
            <div className="flex min-w-0 flex-[1_1_300px] animate-rise flex-col gap-5">
              <p className="eyebrow text-gold">The target</p>
              <h1 id="factory-headline" className="display text-balance text-[clamp(2.5rem,4.4vw,4rem)]">
                <Headline gates={gates} moving={moving} anyItems={!empty} />
              </h1>
              {cfg.goal ? (
                <p className="line-clamp-4 max-w-[40ch] text-[17px] leading-relaxed text-muted-foreground" title={cfg.goal}>
                  <span className={cn(MONO, "mr-2 text-gold")}>Goal</span>
                  {cfg.goal}
                </p>
              ) : (
                <p className="max-w-[34ch] text-[17px] leading-relaxed text-muted-foreground">You see only what needs you. Everything else keeps moving.</p>
              )}
              <AutonomyControl team={team} cfg={cfg} />
            </div>

            <div className="min-w-0 flex-[3_1_520px] overflow-hidden px-[clamp(34px,5vw,56px)] py-11">
              <Target s={s} names={names} cfg={cfg} onStation={showStation} />
            </div>
          </div>

          <aside
            aria-labelledby="needs-you-title"
            className="min-w-0 flex-[1_1_320px] self-start min-[1280px]:max-h-[max(34rem,calc(100dvh-13rem))] min-[1280px]:overflow-y-auto min-[1280px]:overscroll-contain min-[1280px]:pr-3 min-[1280px]:[scrollbar-width:thin]"
          >
            <GatesQueue s={s} names={names} level={level} onOpenItem={onOpenItem} />
          </aside>
        </section>

        <div>
          <Meters s={s} />
          <LearnBand s={s} team={team} persona={personaAt("learn")} onOpenSettings={onOpenSettings} />
        </div>

        <section aria-labelledby="line-title" className="grid gap-4">
          <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-t pt-6">
            <div className="grid gap-2">
              <h2 id="line-title" className="eyebrow text-gold">
                The line
              </h2>
              <p className="text-sm text-muted-foreground">
                {atWork ? `${plural(atWork, "item")} at work` : "Belt stopped: no station is working an item"}
                {dark && " · Lights down: dark factory"}
              </p>
            </div>
            <Button className={PRIMARY} onClick={() => setAdding(true)}>
              <Plus /> Add work
            </Button>
          </header>
          <div className="factory-floor overflow-x-auto border-y" data-dark={dark} role="region" aria-label="Stations, scrolls sideways" tabIndex={0}>
            <div className="flex min-w-[82rem] flex-col">
              <div className="flex">
                {LINE.map((st) => (
                  <Fragment key={st}>
                    {st === "build" && <GateMarker kind="go" level={level} waiting={waitingAt("go")} />}
                    {st === "ship" && <GateMarker kind="ship" level={level} waiting={waitingAt("ship")} />}
                    <StationColumn
                      station={st}
                      items={at(st)}
                      persona={personaAt(st)}
                      s={s}
                      names={names}
                      cfg={cfg}
                      lit={lit === st}
                      onOpenItem={onOpenItem}
                      onOpenSettings={onOpenSettings}
                      empty={
                        st === "find" && empty ? (
                          <li className="display border border-dashed p-3 text-lg italic leading-[1.2]! text-muted-foreground">
                            Nothing on the line yet. Add work, or type a request below: the Scout splits it into items here.
                          </li>
                        ) : undefined
                      }
                    />
                  </Fragment>
                ))}
                <DoneColumn done={s.items.filter((i) => i.place === "done")} dropped={s.items.filter((i) => i.place === "dropped")} onOpenItem={onOpenItem} />
              </div>
              <div aria-hidden className="dimmable factory-belt h-1.5 border-t" data-running={atWork > 0} />
            </div>
          </div>
        </section>
      </div>

      <AddWorkDialog team={team} open={adding} onOpenChange={setAdding} />
    </div>
  );
}

// ---------- the item drawer ----------

function DecisionRow({ item, d, names }: { item: WorkItem; d: Decision; names: Names }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [ask, setAsk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = `overrule-${d.id}`;
  const submit = async () => {
    setError(null);
    try {
      await api(`/api/items/${item.id}/decisions/${d.id}/overrule`, "POST", { note, shouldHaveAsked: ask });
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <li className="grid gap-3 border-t py-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="grid min-w-0 flex-[999_1_16rem] gap-1">
          <p className={cn("display text-2xl leading-[1.1]! [overflow-wrap:anywhere]", d.overruled && "text-muted-foreground line-through decoration-1")}>{d.choice}</p>
          <p className="text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            Instead of: {d.alternative} · {names.who(d.by)} at {placeShort(d.station)}, {timeAgo(d.at)}
          </p>
        </div>
        {!d.overruled && (
          <button type="button" className={BTN_LINE} aria-expanded={open} aria-controls={`${id}-form`} onClick={() => setOpen((v) => !v)}>
            Overrule
          </button>
        )}
      </div>
      {d.why && <p className="text-[15px] leading-relaxed [overflow-wrap:anywhere]">{d.why}</p>}
      {d.overruled && (
        <p className="text-[15px] leading-relaxed [overflow-wrap:anywhere]">
          <span className={cn(MONO, "mr-2")}>Overruled {timeAgo(d.overruled.at)}</span>
          {d.overruled.note}
        </p>
      )}
      {!d.overruled && open && (
        <form
          id={`${id}-form`}
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) submit();
          }}
        >
          <label htmlFor={id} className={FIELD_LABEL}>
            What it should be instead
          </label>
          <Textarea id={id} rows={2} autoFocus value={note} onChange={(e) => setNote(e.target.value)} className="bg-card text-[15px] md:text-[15px]" />
          <label className="flex min-h-9 items-center gap-2.5 text-sm">
            <Checkbox checked={ask} onCheckedChange={(v) => setAsk(v === true)} />
            It should have asked me first
          </label>
          <div className="flex flex-wrap items-center justify-end gap-x-5 gap-y-2">
            <button type="button" className={BTN_TEXT} onClick={() => setOpen(false)}>
              Cancel
            </button>
            <Button type="submit" className={PRIMARY} disabled={!note.trim()}>
              Overrule it
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </form>
      )}
    </li>
  );
}

function MoveItem({ item }: { item: WorkItem }) {
  const [to, setTo] = useState<ItemPlace | "">("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const move = async () => {
    if (!to) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/items/${item.id}/move`, "POST", { to, note });
      setTo("");
      setNote("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby={`move-${item.id}`} className="grid gap-3 border-t border-gold-dim pt-6">
      <h3 id={`move-${item.id}`} className="eyebrow text-gold">
        Move it yourself
      </h3>
      <p className="text-sm leading-relaxed text-muted-foreground">
        A person's override: it skips the line's rules{item.waiting ? " and decides the gate it's waiting at" : ""}. The station working it now stops, and the next one picks it up.
      </p>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          move();
        }}
      >
        <div className="grid gap-2">
          <label htmlFor={`move-to-${item.id}`} className={FIELD_LABEL}>
            Move to
          </label>
          <div className="flex flex-wrap gap-3">
            <Select value={to} onValueChange={(v) => setTo(v as ItemPlace)}>
              <SelectTrigger id={`move-to-${item.id}`} className="w-64 max-w-full data-[size=default]:h-11">
                <SelectValue placeholder="Pick a place" />
              </SelectTrigger>
              <SelectContent>
                {ITEM_PLACES.filter((p) => p !== item.place).map((p) => (
                  <SelectItem key={p} value={p}>
                    {placeName(p)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <button type="submit" className={BTN_LINE} disabled={!to || busy}>
              Move
            </button>
          </div>
        </div>
        <div className="grid gap-2">
          <label htmlFor={`move-note-${item.id}`} className={FIELD_LABEL}>
            Note for the station <span className="normal-case tracking-normal">(optional)</span>
          </label>
          <Input id={`move-note-${item.id}`} value={note} onChange={(e) => setNote(e.target.value)} className="h-11" />
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

/** Seven dots along a hairline: stations passed in gold, the current one red while it waits on you, the rest grey. */
function PathDots({ item }: { item: WorkItem }) {
  const here = LINE.indexOf(item.place as Station);
  // How far down the line it got: all of it when done, the station it left from when dropped.
  const reached =
    item.place === "done"
      ? LINE.length - 1
      : item.place === "dropped"
        ? LINE.indexOf((item.events.findLast((e) => e.to === "dropped")?.from ?? "find") as Station)
        : here;
  const hot = !!item.waiting && here >= 0;
  return (
    <div className="grid gap-3">
      <ol aria-label="Its path down the line" className="grid grid-cols-7 border-t border-gold-dim">
        {LINE.map((id, i) => {
          const st = stationOf(id)!;
          const now = i === here;
          const passed = i <= reached;
          return (
            <li key={id} aria-current={now ? "step" : undefined} className="-mt-[6px] flex min-w-0 flex-col gap-2">
              <span className="relative size-[11px]">
                <span className={cn("absolute inset-0 rounded-full border", now && hot ? "border-destructive bg-destructive" : passed ? "border-gold bg-gold" : "border-idle bg-background")} />
                {now && hot && <span aria-hidden className="absolute inset-0 animate-pulse-ring rounded-full border border-destructive" style={{ opacity: 0 }} />}
                {now && !hot && <span aria-hidden className="absolute -inset-1 rounded-full border border-gold" />}
              </span>
              <span className={cn("font-mono text-[11px]", passed ? "text-foreground" : "text-idle")}>{st.n}</span>
              <span className={cn("display text-[clamp(0.9rem,2.4vw,1.25rem)] [overflow-wrap:anywhere]", now && hot ? "text-destructive" : passed ? "text-foreground" : "text-idle")}>{st.label}</span>
              <span className="sr-only">{now ? (hot ? "here, waiting on you" : "here") : passed ? "passed" : "not reached"}</span>
            </li>
          );
        })}
      </ol>
      {!isOpenItem(item) && <p className={cn(MONO, "text-muted-foreground")}>{item.place === "done" ? "Done · off the line" : "Dropped · off the line"}</p>}
    </div>
  );
}

function Fact({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <>
      <dt className="pt-0.5 font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0 [overflow-wrap:anywhere]", className)}>{children}</dd>
    </>
  );
}

function ItemDetail({ item, s, names, onOpenTask }: { item: WorkItem; s: LiveState; names: Names; onOpenTask: (id: string) => void }) {
  useTick(30_000);
  const [error, setError] = useState<string | null>(null);
  const cfg = s.teams.find((t) => t.id === item.teamId)?.factory;
  const owner = item.owner ? names.session.get(item.owner) : undefined;
  const gates = s.gates.filter((g) => g.itemId === item.id);
  const waitingGate = item.waiting ? gates.find((g) => g.id === item.waiting) : undefined;
  const stall = stalledReason(item, s, names, cfg);
  const st = stationOf(item.place);

  return (
    <>
      <SheetHeader className="gap-3 px-6 pt-8 pb-2">
        <p className="eyebrow text-muted-foreground">
          {item.kind}
          {item.hardToUndo && (
            <>
              {" · "}
              <span className="font-bold text-destructive">Hard to undo</span>
            </>
          )}
        </p>
        <SheetTitle className="display pr-8 text-[clamp(2rem,6vw,3rem)] font-normal [overflow-wrap:anywhere]">{item.title}</SheetTitle>
        <SheetDescription className="whitespace-pre-wrap text-base leading-relaxed [overflow-wrap:anywhere]">{item.summary || "No details."}</SheetDescription>
      </SheetHeader>
      <div className="grid gap-9 px-6 pt-4 pb-12">
        <PathDots item={item} />

        {(item.dispatchTask || stall || error) && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            {item.dispatchTask && (
              <button type="button" className={cn("min-h-11 text-[15px]", LINK)} onClick={() => onOpenTask(item.dispatchTask!)}>
                Open its station task
              </button>
            )}
            {stall && (
              <div className="flex basis-full flex-wrap items-center gap-x-4 gap-y-2 border border-dashed border-idle p-3">
                <p className="min-w-0 flex-[999_1_14rem] text-sm leading-relaxed text-muted-foreground">
                  <span className={cn(MONO, "mr-2 font-bold text-foreground")}>Stalled</span>
                  {stall}
                </p>
                <button type="button" className={BTN_LINE} onClick={() => api(`/api/items/${item.id}/redispatch`, "POST").catch((e) => setError((e as Error).message))}>
                  Hand back
                </button>
              </div>
            )}
            {error && (
              <p role="alert" className="basis-full text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        )}

        {waitingGate && <GateBlock gate={waitingGate} s={s} names={names} look="drawer" />}

        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-3 text-[15px] leading-snug">
          <Fact label="Place">
            {st ? `${st.n} ${st.machine} · ${st.label}` : placeName(item.place)}
            {st && <span className="mt-0.5 block text-sm text-muted-foreground">{st.does}</span>}
          </Fact>
          <Fact label="Kind" className="capitalize">
            {item.kind}
          </Fact>
          <Fact label="Round trips">
            {item.passes} of {cfg?.maxPasses ?? "?"} through Check
          </Fact>
          {item.hardToUndo && (
            <Fact label="Hard to undo" className="text-destructive">
              {item.hardToUndo}
            </Fact>
          )}
          <Fact label="Working it" className="flex items-center gap-2">
            {owner ? (
              <>
                <Mark activity={owner.activity} /> <span className="font-mono text-sm">{shortId(owner.id)}</span>
              </>
            ) : item.waiting ? (
              "Nobody. It waits on you."
            ) : isOpenItem(item) ? (
              "Nobody yet"
            ) : (
              "Off the line"
            )}
          </Fact>
          {item.waiting && (
            <Fact label="Waiting at" className="text-destructive">
              {waitingGate ? `${GATE_TAG[waitingGate.kind]} gate` : item.waiting}
            </Fact>
          )}
          <Fact label="Added">
            {names.who(item.createdBy)}, {timeAgo(item.createdAt)}
          </Fact>
          <Fact label="Item" className="break-all font-mono text-[13px]">
            {item.id}
          </Fact>
        </dl>

        <section aria-labelledby={`decisions-${item.id}`}>
          <h3 id={`decisions-${item.id}`} className="eyebrow mb-2 text-gold">
            Settled without you
          </h3>
          {item.decisions.length ? (
            <ol>
              {item.decisions.map((d) => (
                <DecisionRow key={d.id} item={item} d={d} names={names} />
              ))}
            </ol>
          ) : (
            <p className="border-t pt-3 text-sm leading-relaxed text-muted-foreground">
              None logged yet. Stations log reversible choices here, with the alternative and why, so you can overrule one.
            </p>
          )}
        </section>

        <section aria-labelledby={`review-${item.id}`}>
          <h3 id={`review-${item.id}`} className="eyebrow mb-2 text-gold">
            Review page · The bar
          </h3>
          {item.review ? (
            <pre className="whitespace-pre-wrap break-words border-t pt-3 font-mono text-xs leading-relaxed">{item.review}</pre>
          ) : (
            <p className="border-t pt-3 text-sm leading-relaxed text-muted-foreground">Check writes it before Ship: what changed and why, the choices, what each check found, what wasn't run.</p>
          )}
        </section>

        <section aria-labelledby={`timeline-${item.id}`}>
          <h3 id={`timeline-${item.id}`} className="eyebrow mb-2 text-gold">
            Flight path
          </h3>
          <ol>
            {item.events
              .map((e, i) => ({ e, i }))
              .reverse()
              .map(({ e, i }) => (
                <li key={i} className="grid gap-1 border-t py-3">
                  <p className="flex flex-wrap items-center gap-x-2 font-mono text-xs text-muted-foreground">
                    <span className="size-2 shrink-0" style={{ background: names.color(e.by) }} aria-hidden />
                    <span className="text-foreground">{e.from && e.from !== e.to ? `${placeShort(e.from)} → ${placeShort(e.to)}` : placeShort(e.to)}</span>· {names.who(e.by)} · {timeAgo(e.at)}
                  </p>
                  {e.note && <p className="whitespace-pre-wrap text-[15px] leading-relaxed [overflow-wrap:anywhere]">{e.note}</p>}
                </li>
              ))}
          </ol>
        </section>

        {gates.length > 0 && (
          <section aria-labelledby={`gates-${item.id}`}>
            <h3 id={`gates-${item.id}`} className="eyebrow mb-2 text-gold">
              Gates
            </h3>
            <ol>
              {gates.map((g) => (
                <li key={g.id} className="grid gap-1.5 border-t py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <GateSign gate={g} />
                    <span className={cn("font-mono text-xs", g.status === "open" ? "font-bold text-destructive" : "text-muted-foreground")}>
                      {GATE_STATUS[g.status]} {timeAgo(g.decidedAt ?? g.createdAt)}
                    </span>
                    {g.taskId && (
                      <button type="button" className={cn("ml-auto min-h-8 text-sm", LINK)} onClick={() => onOpenTask(g.taskId!)}>
                        Task
                      </button>
                    )}
                  </div>
                  <p className="text-[15px] [overflow-wrap:anywhere]">{g.title}</p>
                  {g.note && <p className="whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">{g.note}</p>}
                </li>
              ))}
            </ol>
          </section>
        )}

        <MoveItem item={item} />
      </div>
    </>
  );
}

/** A work item's whole record: where it's been, what was settled, the review page, its gates, and a manual move. */
export function ItemDrawer({ s, names, itemId, onClose, onOpenTask }: { s: LiveState; names: Names; itemId: string | null; onClose: () => void; onOpenTask: (id: string) => void }) {
  const item = itemId ? s.items.find((i) => i.id === itemId) : undefined;
  return (
    <Sheet open={!!item} onOpenChange={(v) => !v && onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-xl">{item && <ItemDetail key={item.id} item={item} s={s} names={names} onOpenTask={onOpenTask} />}</SheetContent>
    </Sheet>
  );
}
