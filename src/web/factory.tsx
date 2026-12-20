// The Factory view: a line of stations that work items move down, the gates where a person comes in,
// and meters for the factory's real KPI: how often it needs a person, and whether for the right reason.
import { Fragment, useEffect, useState } from "react";
import {
  DraftingCompass,
  FlaskConical,
  NotebookPen,
  Plus,
  Radar,
  RotateCcw,
  ScanSearch,
  Stamp,
  Telescope,
  TriangleAlert,
  Truck,
  type LucideIcon,
} from "lucide-react";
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
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { api, timeAgo, type LiveState } from "./live";
import { Mark } from "./mark";
import { shortId, type Names } from "./names";

// ---------- vocabulary ----------

/** The stations items sit at, in line order. Learn is a loop over corrections, shown as its own band. */
const LINE: Station[] = ["find", "triage", "spec", "build", "check", "ship", "watch"];
const MACHINE_ICON: Record<Station, LucideIcon> = {
  find: Radar,
  triage: ScanSearch,
  spec: DraftingCompass,
  build: Stamp,
  check: FlaskConical,
  ship: Truck,
  watch: Telescope,
  learn: NotebookPen,
};
const WORK_KINDS: WorkKind[] = ["feature", "bug", "chore", "follow-up"];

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

/** Re-render on an interval, so ages and stall checks stay current. */
function useTick(ms: number) {
  const [, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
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
        "inline-flex shrink-0 items-center gap-1.5 px-1.5 py-0.5 text-[11px] font-bold uppercase leading-none tracking-[0.14em]",
        open ? "bg-destructive text-destructive-foreground" : "text-muted-foreground shadow-[inset_0_0_0_1px_currentColor]",
        className,
      )}
    >
      <GateGlyph kind={gate.kind} className="size-3" />
      {GATE_TAG[gate.kind]}
    </span>
  );
}

const smallCaps = "text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground";

// ---------- gates ----------

function WorthAsk({ gate }: { gate: Gate }) {
  const [error, setError] = useState<string | null>(null);
  const rate = (worthIt: boolean) => api(`/api/gates/${gate.id}/worth`, "POST", { worthIt }).catch((e) => setError((e as Error).message));
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" role="group" aria-label={`Was "${gate.title}" worth your attention?`}>
      <span className="font-bold">Worth your attention?</span>
      <Button size="xs" variant="outline" className="font-bold" onClick={() => rate(true)}>
        Yes
      </Button>
      <Button size="xs" variant="outline" onClick={() => rate(false)}>
        No, the factory should settle this
      </Button>
      {error && <p className="basis-full text-xs text-destructive">{error}</p>}
    </div>
  );
}

/**
 * One gate: what's asked, the evidence, and only the verdicts this kind of gate takes. Used in the
 * Factory view's queue, the item drawer and the Tasks flyout.
 */
export function GateCard({ gate, s, names, onOpenItem, className }: { gate: Gate; s: LiveState; names: Names; onOpenItem?: (id: string) => void; className?: string }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const item = gate.itemId ? s.items.find((i) => i.id === gate.itemId) : undefined;
  const open = gate.status === "open";
  const verdicts = VERDICTS[gate.kind];
  const needsNote = verdicts.some((v) => v === "send-back" || v === "answer");
  const noteId = `gate-note-${gate.id}`;

  const decide = async (verdict: GateVerdict) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/gates/${gate.id}/decide`, "POST", { verdict, note });
      setNote("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article aria-labelledby={`gate-title-${gate.id}`} className={cn("grid gap-2.5 border bg-card p-3", open && "border-l-4 border-l-destructive", className)}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <GateSign gate={gate} />
        <span className="text-xs text-muted-foreground">
          {open ? `Asked ${timeAgo(gate.createdAt)}` : `${GATE_STATUS[gate.status]}${gate.decidedAt ? ` ${timeAgo(gate.decidedAt)}` : ""}`}
        </span>
      </header>
      <div className="grid gap-0.5">
        <h3 id={`gate-title-${gate.id}`} className="font-bold leading-snug [overflow-wrap:anywhere]">
          {gate.title}
        </h3>
        <p className="text-xs text-muted-foreground">
          From {names.who(gate.requestedBy)}
          {item && (
            <>
              {", holds "}
              {onOpenItem ? (
                <button type="button" className="font-bold text-foreground underline-offset-2 hover:underline" onClick={() => onOpenItem(item.id)}>
                  {item.title}
                </button>
              ) : (
                <span className="font-bold text-foreground">{item.title}</span>
              )}
              {` at ${placeShort(item.place)}`}
            </>
          )}
        </p>
      </div>
      {open && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{gate.question}</p>}
      {gate.recommendation && (
        <p className="text-sm [overflow-wrap:anywhere]">
          <span className="font-bold">Recommends:</span> {gate.recommendation}
        </p>
      )}
      {open && !!gate.options?.length && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Options: fill the note with one">
          {gate.options.map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => setNote(o)}
              aria-pressed={note === o}
              className={cn("px-2 py-0.5 text-xs shadow-[inset_0_0_0_1px_var(--input)] hover:bg-accent", note === o && "bg-foreground text-background shadow-none hover:bg-foreground")}
            >
              {o}
            </button>
          ))}
        </div>
      )}
      {gate.evidence && (
        <details className="group text-sm">
          <summary className="cursor-pointer text-xs font-bold text-muted-foreground hover:text-foreground">Evidence</summary>
          <pre className="mt-1.5 max-h-80 overflow-auto whitespace-pre-wrap break-words bg-muted p-2.5 font-mono text-xs">{gate.evidence}</pre>
        </details>
      )}
      {open ? (
        <form className="grid gap-2" onSubmit={(e) => e.preventDefault()}>
          <Label htmlFor={noteId} className="text-xs font-bold">
            Note{needsNote && <span className="font-normal text-muted-foreground"> (needed to {verdicts.includes("answer") ? "answer or send back" : "send back"})</span>}
          </Label>
          <Textarea id={noteId} rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="min-h-14 text-sm" />
          <div className="flex flex-wrap gap-2">
            {verdicts.map((v, i) => (
              <Button
                key={v}
                type="button"
                size="sm"
                variant={i === 0 ? "default" : v === "drop" ? "ghost" : "outline"}
                className="font-bold"
                disabled={busy || ((v === "send-back" || v === "answer") && !note.trim())}
                onClick={() => decide(v)}
              >
                {VERDICT_LABEL[gate.kind][v]}
              </Button>
            ))}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </form>
      ) : (
        <>
          {gate.note && <p className="whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">{gate.note}</p>}
          {gate.status !== "auto" && gate.worthIt === undefined && <WorthAsk gate={gate} />}
          {gate.worthIt !== undefined && <p className="text-xs text-muted-foreground">{gate.worthIt ? "You said it was worth your attention." : "You said the factory should settle asks like this."}</p>}
        </>
      )}
    </article>
  );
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
    <div className="grid content-start gap-5 p-3 sm:p-4">
      <section aria-labelledby="needs-you-title" className="grid gap-3">
        <header className="flex items-baseline justify-between gap-2">
          <h2 id="needs-you-title" className="text-lg font-bold tracking-tight">
            Needs you
          </h2>
          <span className={cn("text-sm font-bold tabular-nums", open.length ? "text-destructive" : "text-muted-foreground")}>{open.length ? plural(open.length, "gate") : "Clear"}</span>
        </header>
        {open.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing is waiting on you. At level {level} the line stops here for {level === 3 ? "specs and every change" : level === 4 ? "specs and hard-to-undo changes" : "hard-to-undo changes"}, churn, blockers and new rules.
          </p>
        ) : (
          <ol className="grid gap-3">
            {open.map((g) => (
              <li key={g.id}>
                <GateCard gate={g} s={s} names={names} onOpenItem={onOpenItem} />
              </li>
            ))}
          </ol>
        )}
      </section>

      {toRate.length > 0 && (
        <section aria-labelledby="decided-title" className="grid gap-1">
          <h3 id="decided-title" className="text-sm font-bold">
            Recently decided
          </h3>
          <p className="text-xs text-muted-foreground">Rate each ask. A no teaches the factory to settle asks like it.</p>
          <ol className="mt-1">
            {toRate.map((g) => (
              <li key={g.id} className="grid gap-1.5 border-t py-2.5">
                <div className="flex items-start gap-2">
                  <GateSign gate={g} />
                  <span className="min-w-0 text-sm font-bold leading-snug [overflow-wrap:anywhere]">{g.title}</span>
                </div>
                <p className="text-xs text-muted-foreground">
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
          <summary className="cursor-pointer text-sm font-bold text-muted-foreground hover:text-foreground">
            Settled by the factory <span className="font-normal tabular-nums">{settled.length}</span>
          </summary>
          <p className="mt-1 text-xs text-muted-foreground">Gates the level let the line pass, and choices stations made on their own. Open an item to overrule a choice.</p>
          <ol className="mt-1">
            {settled.slice(0, 30).map((x) => (
              <li key={x.key} className="border-t py-2 text-sm">
                {"gate" in x && x.gate ? (
                  <p className="flex items-start gap-2">
                    <GateSign gate={x.gate} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{x.gate.title}</span>
                  </p>
                ) : "decision" in x && x.decision ? (
                  <p className="[overflow-wrap:anywhere]">
                    <span className="font-bold">{x.decision.choice}</span> <span className="text-muted-foreground">instead of</span> {x.decision.alternative}
                    {x.decision.overruled && <span className="ml-1 text-xs font-bold">(overruled)</span>}
                  </p>
                ) : null}
                <p className="mt-0.5 text-xs text-muted-foreground">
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

// ---------- the gauge and the meters ----------

const GW = 240;
const GH = 132;
const GCX = 120;
const GCY = 112;
const GR = 78;
/** A point on the dial for a level (0 left, 5 right, over the top). */
function dialPoint(level: number, r: number): [number, number] {
  const a = Math.PI - (level / 5) * Math.PI;
  return [GCX + r * Math.cos(a), GCY - r * Math.sin(a)];
}
function dialArc(from: number, to: number, r: number) {
  const [x1, y1] = dialPoint(from, r);
  const [x2, y2] = dialPoint(to, r);
  return `M ${x1} ${y1} A ${r} ${r} 0 0 1 ${x2} ${y2}`;
}

/** Autonomy as a pressure gauge. 0-2 are one person with one assistant; a factory runs at 3, 4 or 5. */
function AutonomyGauge({ team, level }: { team: Team; level: number }) {
  const [error, setError] = useState<string | null>(null);
  const set = async (n: number) => {
    if (n < 3 || n === level) return;
    if (n === 5 && !confirm("Level 5, dark factory: agents decide what to build and ship it. Only hard-to-undo changes stop for you. Go to level 5?")) return;
    setError(null);
    try {
      await api(`/api/teams/${team.id}`, "PUT", { factory: { autonomy: n } });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const ticks = Array.from({ length: 26 }, (_, i) => i / 5);

  return (
    <div className="grid justify-items-center">
      <div className="relative w-[200px]" style={{ aspectRatio: `${GW} / ${GH}` }} role="radiogroup" aria-label="Autonomy level">
        <svg viewBox={`0 0 ${GW} ${GH}`} className="absolute inset-0 size-full" aria-hidden>
          {/* 0-2: one person, one assistant. Drawn faint and dashed: not a factory. */}
          <path d={dialArc(0, 2.5, GR)} fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 4" className="text-muted-foreground/50" />
          <path d={dialArc(2.5, 5, GR)} fill="none" stroke="currentColor" strokeWidth="3" />
          {/* The last stretch, where the lights go down. */}
          <path d={dialArc(4.5, 5, GR - 4)} fill="none" stroke="currentColor" strokeWidth="5" className="text-foreground/35" />
          {ticks.map((t) => {
            const major = Number.isInteger(t);
            const [x1, y1] = dialPoint(t, GR - (major ? 11 : 5));
            const [x2, y2] = dialPoint(t, GR);
            return <line key={t} x1={x1} y1={y1} x2={x2} y2={y2} stroke="currentColor" strokeWidth={major ? 2 : 1} className={t < 2.5 ? "text-muted-foreground/40" : major ? "" : "text-muted-foreground"} />;
          })}
          <g className="gauge-needle" style={{ transform: `rotate(${level * 36}deg)`, transformOrigin: `${GCX}px ${GCY}px` }}>
            <path d={`M ${GCX} ${GCY - 3.5} L ${GCX - GR + 16} ${GCY} L ${GCX} ${GCY + 3.5} Z`} fill="currentColor" />
          </g>
          <circle cx={GCX} cy={GCY} r="7" className="fill-terminal" stroke="currentColor" strokeWidth="2" />
          <circle cx={GCX} cy={GCY} r="2" fill="currentColor" />
        </svg>
        {AUTONOMY_LEVELS.map((l) => {
          const [x, y] = dialPoint(l.level, GR + 17);
          const off = l.level < 3;
          const on = l.level === level;
          return (
            <Tooltip key={l.level}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-disabled={off || undefined}
                  aria-label={`Level ${l.level}, ${l.name}`}
                  onClick={() => !off && set(l.level)}
                  className={cn(
                    "absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center text-xs font-bold tabular-nums transition-colors",
                    off ? "cursor-not-allowed text-muted-foreground/40" : "hover:bg-accent",
                    on && "bg-foreground text-background hover:bg-foreground",
                  )}
                  style={{ left: `${(x / GW) * 100}%`, top: `${(y / GH) * 100}%` }}
                >
                  {l.level}
                </button>
              </TooltipTrigger>
              <TooltipContent>{off ? "One person, one assistant. A factory starts at 3." : `${l.name}. ${l.you}`}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <span className={cn(smallCaps, "-mt-0.5")}>Autonomy</span>
      {error && (
        <p role="alert" className="max-w-52 text-center text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function Segments({ fraction }: { fraction: number }) {
  const lit = Math.round(Math.min(1, Math.max(0, fraction)) * 10);
  return (
    <span className="flex gap-px" aria-hidden>
      {Array.from({ length: 10 }, (_, i) => (
        <span key={i} className={cn("h-1 flex-1", i < lit ? "bg-foreground" : "bg-foreground/15")} />
      ))}
    </span>
  );
}

function Meter({ label, value, sub, fraction, alert, onClick }: { label: string; value: string; sub: string; fraction?: number; alert?: boolean; onClick?: () => void }) {
  const body = (
    <>
      <span className="text-[10px] font-bold uppercase leading-tight tracking-[0.16em] text-muted-foreground">{label}</span>
      <span className={cn("text-2xl font-bold leading-none tracking-tight tabular-nums", alert && "text-destructive")}>{value}</span>
      {fraction !== undefined ? <Segments fraction={fraction} /> : <span className="h-1" aria-hidden />}
      <span className="text-xs text-muted-foreground">{sub}</span>
    </>
  );
  const cls = "grid min-w-0 content-start gap-1.5 bg-sidebar px-3 py-2.5 text-left";
  return onClick ? (
    <button type="button" className={cn(cls, "hover:bg-accent")} onClick={onClick}>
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
  const rated = s.gates.filter((g) => g.worthIt !== undefined);
  const worth = rated.filter((g) => g.worthIt).length;
  const auto = s.gates.filter((g) => g.status === "auto").length;
  const choices = s.items.reduce((n, i) => n + i.decisions.length, 0);
  const toQueue = () => {
    const el = document.getElementById("needs-you-title");
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="grid min-w-0 flex-1 basis-[34rem] grid-cols-2 gap-px self-stretch border bg-border md:grid-cols-5 [&>:last-child]:col-span-2 md:[&>:last-child]:col-span-1" aria-label="Where your attention goes">
      <Meter label="Moving without you" value={open.length ? `${Math.round((moving / open.length) * 100)}%` : "–"} sub={open.length ? `${moving} of ${plural(open.length, "open item")}` : "No open items"} fraction={open.length ? moving / open.length : 0} />
      <Meter
        label="Waiting on you"
        value={String(waiting.length)}
        sub={waiting.length ? `Oldest asked ${timeAgo(oldest)}` : "Nothing waiting"}
        alert={waiting.length > 0}
        onClick={waiting.length ? toQueue : undefined}
      />
      <Meter label="Median wait" value={median === undefined ? "–" : duration(median)} sub={decided.length ? `Last ${plural(decided.length, "decision")}` : "No decisions yet"} />
      <Meter label="Worth your attention" value={rated.length ? `${Math.round((worth / rated.length) * 100)}%` : "–"} sub={rated.length ? `${worth} of ${rated.length} rated` : "Rate decided gates"} fraction={rated.length ? worth / rated.length : 0} />
      <Meter label="Settled by the factory" value={String(auto + choices)} sub={`${plural(auto, "gate")}, ${plural(choices, "choice")}`} />
    </div>
  );
}

// ---------- the line ----------

function PassDots({ passes, max }: { passes: number; max: number }) {
  const n = Math.max(max, passes);
  const label = `${passes} of ${max} round trips through Check used`;
  return (
    <span className="flex gap-0.5" role="img" aria-label={label} title={label}>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className={cn("size-1.5 text-muted-foreground/70 shadow-[inset_0_0_0_1px_currentColor]", i < passes && "bg-current text-foreground")} />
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
        "group relative grid gap-1.5 border bg-card p-2.5 text-sm transition-colors animate-in fade-in slide-in-from-left-4 duration-500 hover:border-foreground/40 motion-reduce:animate-none",
        item.waiting ? "border-destructive shadow-[0_0_0_1px_var(--destructive)] hover:border-destructive" : "dimmable",
        stall && "border-dashed border-foreground/50",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">{item.kind}</span>
        {cfg.maxPasses > 0 && <PassDots passes={item.passes} max={cfg.maxPasses} />}
      </div>
      <h4 className="line-clamp-3 font-bold leading-snug [overflow-wrap:anywhere]">
        <button type="button" onClick={() => onOpenItem(item.id)} className="text-left after:absolute after:inset-0 after:content-[''] group-hover:underline">
          {item.title}
        </button>
      </h4>
      {owner && (
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Mark activity={owner.activity} className={cn(owner.activity !== "attention" && "text-foreground")} />
          <span className="min-w-0 truncate">{shortId(owner.id)}</span>
        </p>
      )}
      {(item.hardToUndo || item.waiting) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {item.hardToUndo && (
            <span className="px-1 text-[10px] font-bold uppercase tracking-[0.12em] shadow-[inset_0_0_0_1px_currentColor]" title={`Hard to undo: ${item.hardToUndo}`}>
              Hard to undo
            </span>
          )}
          {item.waiting && (
            <span className="flex items-center gap-1 text-xs font-bold text-destructive">
              <GateGlyph kind={gate?.kind ?? "blocked"} className="size-3" />
              Waiting on you
            </span>
          )}
        </div>
      )}
      {stall && (
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-1.5">
          <span className="text-[10px] font-bold uppercase tracking-[0.16em]" title={stall}>
            Stalled
          </span>
          <Button size="xs" variant="outline" className="font-bold" onClick={handBack} aria-label={`Hand "${item.title}" back to its station`} title={stall}>
            Hand back
          </Button>
          {error && <p className="basis-full text-xs text-destructive">{error}</p>}
        </div>
      )}
    </article>
  );
}

const HEADER = "min-h-[10rem] border-b px-3 pt-3 pb-2.5";

function StationColumn(p: {
  station: Station;
  items: WorkItem[];
  persona?: Persona;
  s: LiveState;
  names: Names;
  cfg: FactoryConfig;
  empty?: React.ReactNode;
  onOpenItem: (id: string) => void;
  onOpenSettings: () => void;
}) {
  const st = stationOf(p.station)!;
  const Icon = MACHINE_ICON[p.station];
  const owners = p.items.map((i) => (i.owner ? p.names.session.get(i.owner) : undefined)).filter((x) => !!x);
  const lamp: Activity | "none" = owners.some((x) => x.activity === "working") ? "working" : owners.some((x) => x.activity !== "exited") ? "idle" : "none";

  return (
    <section aria-labelledby={`station-${p.station}`} className="flex min-w-0 flex-1 basis-0 flex-col">
      <header className={cn(HEADER, "dimmable")} title={st.does}>
        <div className="flex items-start justify-between gap-2">
          <span className="text-4xl font-bold leading-none tracking-tighter tabular-nums">{st.n}</span>
          <span className="flex items-center gap-2 pt-1 text-muted-foreground">
            <Mark activity={lamp} className={cn(lamp === "working" && "text-foreground")} />
            <Icon className="size-4" aria-hidden />
          </span>
        </div>
        <p className={cn(smallCaps, "mt-2")}>{st.machine}</p>
        <h3 id={`station-${p.station}`} className="text-base font-bold leading-tight">
          {st.label} <span className="font-normal text-muted-foreground tabular-nums">{p.items.length || ""}</span>
        </h3>
        {p.persona ? (
          <p className="mt-1 flex min-w-0 items-center gap-1.5 text-xs">
            <span className="size-2 shrink-0" style={{ background: p.persona.color }} aria-hidden />
            <span className="min-w-0 truncate">{p.persona.name}</span>
          </p>
        ) : (
          <button type="button" onClick={p.onOpenSettings} className="mt-1 flex items-start gap-1 text-left text-xs font-bold text-muted-foreground hover:text-foreground">
            <TriangleAlert className="mt-px size-3 shrink-0" aria-hidden />
            <span>Unmanned: map a persona in team settings</span>
          </button>
        )}
        {p.station === "check" && (
          <p className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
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
  const auto = kind === "go" ? level >= 5 : level >= 4;
  const name = kind === "go" ? "GO" : "STOP";
  const caption = kind === "go" ? (auto ? "the factory decides" : "you decide what's built") : level >= 4 ? "stops if hard to undo" : "every change";
  const lit = waiting > 0;
  const status = lit ? `${plural(waiting, "item")} waiting on you` : auto ? "settled by the factory" : "stops for you";
  return (
    <div role="group" aria-label={`${name} gate: ${status}, ${caption}`} className="relative flex w-12 shrink-0 flex-col items-center pt-3" title={`${name} gate: ${caption}`}>
      <span aria-hidden className={cn("absolute inset-y-0 left-1/2 -translate-x-1/2 border-l-2 border-dashed", lit ? "border-destructive/70" : "border-foreground/20")} />
      <svg viewBox="0 0 44 44" className={cn("relative size-11", lit && "animate-gate-glow")} aria-hidden>
        {kind === "ship" ? (
          <polygon
            points="13,1.5 31,1.5 42.5,13 42.5,31 31,42.5 13,42.5 1.5,31 1.5,13"
            strokeWidth="2"
            className={lit ? "fill-destructive stroke-destructive" : "fill-terminal stroke-foreground"}
          />
        ) : (
          <rect
            x="1.5"
            y="8"
            width="41"
            height="28"
            strokeWidth="2"
            strokeDasharray={auto && !lit ? "4 3" : undefined}
            className={lit ? "fill-destructive stroke-destructive" : auto ? "fill-terminal stroke-muted-foreground" : "fill-terminal stroke-foreground"}
          />
        )}
        <text
          x="22"
          y="22.5"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={kind === "ship" ? 10.5 : 14}
          fontWeight="700"
          letterSpacing="0.06em"
          className={lit ? "fill-destructive-foreground" : auto && kind === "go" ? "fill-muted-foreground" : "fill-foreground"}
        >
          {name}
        </text>
      </svg>
      {lit && <span className="relative mt-1.5 bg-destructive px-1.5 text-xs font-bold text-destructive-foreground tabular-nums">{waiting}</span>}
      {auto && !lit && <span className="relative mt-1.5 bg-terminal px-1 text-[10px] font-bold uppercase tracking-widest text-muted-foreground shadow-[inset_0_0_0_1px_currentColor]">auto</span>}
      <span className="relative mt-2 bg-terminal py-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground [writing-mode:vertical-rl]">{caption}</span>
    </div>
  );
}

function DoneColumn({ done, dropped, onOpenItem }: { done: WorkItem[]; dropped: WorkItem[]; onOpenItem: (id: string) => void }) {
  return (
    <section aria-labelledby="station-done" className="dimmable flex w-32 shrink-0 flex-col border-l">
      <header className={HEADER}>
        <span className="text-4xl font-bold leading-none tracking-tighter tabular-nums">{done.length}</span>
        <p className={cn(smallCaps, "mt-2")}>Off the line</p>
        <h3 id="station-done" className="text-base font-bold leading-tight">
          Done
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">{dropped.length} dropped</p>
      </header>
      <ol className="grid grid-cols-1 gap-0.5 p-2">
        {done.slice(0, 6).map((i) => (
          <li key={i.id}>
            <button type="button" className="flex w-full items-baseline gap-1 text-left text-xs hover:underline" onClick={() => onOpenItem(i.id)} title={i.title}>
              <span aria-hidden>✓</span>
              <span className="min-w-0 truncate">{i.title}</span>
            </button>
          </li>
        ))}
        {done.length > 6 && <li className="text-xs text-muted-foreground">and {done.length - 6} more</li>}
      </ol>
      {dropped.length > 0 && (
        <details className="px-2 pb-2">
          <summary className="cursor-pointer text-xs font-bold text-muted-foreground hover:text-foreground">Dropped</summary>
          <ol className="mt-1 grid grid-cols-1 gap-0.5">
            {dropped.slice(0, 12).map((i) => (
              <li key={i.id}>
                <button type="button" className="w-full truncate text-left text-xs text-muted-foreground line-through hover:text-foreground" onClick={() => onOpenItem(i.id)} title={i.title}>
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
    <section aria-labelledby="station-learn" className="dimmable grid gap-x-6 gap-y-3 border-t px-3 py-3 md:grid-cols-[minmax(11rem,auto)_1fr_auto] md:items-start">
      <div className="flex items-start gap-3">
        <span className="text-4xl font-bold leading-none tracking-tighter tabular-nums">8</span>
        <div className="min-w-0">
          <p className={smallCaps}>Notebook</p>
          <h3 id="station-learn" className="flex items-center gap-1.5 text-base font-bold leading-tight">
            Learn <NotebookPen className="size-4 text-muted-foreground" aria-hidden />
          </h3>
          {persona ? (
            <p className="mt-1 flex items-center gap-1.5 text-xs">
              <span className="size-2 shrink-0" style={{ background: persona.color }} aria-hidden />
              {persona.name}
            </p>
          ) : (
            <button type="button" onClick={onOpenSettings} className="mt-1 flex items-start gap-1 text-left text-xs font-bold text-muted-foreground hover:text-foreground">
              <TriangleAlert className="mt-px size-3 shrink-0" aria-hidden /> Unmanned: map a persona in team settings
            </button>
          )}
        </div>
      </div>
      <div className="min-w-0">
        <p className="text-sm">
          <span className="font-bold tabular-nums">{fresh.length}</span> new {fresh.length === 1 ? "correction" : "corrections"} from your gates and overrules
          <span className="text-muted-foreground"> · </span>
          <span className={cn("tabular-nums", rules > 0 && "font-bold text-destructive")}>{plural(rules, "proposed rule")}</span>
          {rules > 0 && " waiting on you"}
        </p>
        {s.corrections.length > 0 ? (
          <ul className="mt-1.5 grid gap-1">
            {s.corrections.slice(0, 3).map((c) => (
              <li key={c.id} className={cn("flex min-w-0 items-baseline gap-2 text-xs", c.consumedAt && "text-muted-foreground")}>
                <span className="shrink-0 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">{CORRECTION_LABEL[c.kind]}</span>
                <span className="truncate" title={c.text}>
                  {c.text}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">When you send something back, overrule a choice or say an ask wasn't worth it, it lands here. Learn turns patterns into rules you approve.</p>
        )}
      </div>
      <div className="relative grid justify-items-start gap-1 md:justify-items-end">
        <Button size="sm" variant="outline" className="font-bold" disabled={busy || fresh.length === 0} onClick={run} title={fresh.length ? undefined : "No new corrections to learn from"}>
          <NotebookPen /> Run Learn
        </Button>
        {note && (
          <p role="status" className={cn("text-xs", note.ok ? "text-muted-foreground" : "text-destructive")}>
            {note.text}
          </p>
        )}
      </div>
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
      <DialogContent>
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) add();
          }}
        >
          <DialogHeader>
            <DialogTitle>Add work</DialogTitle>
            <DialogDescription>It goes on the line at 1 Find. The Scout looks at it first, then it moves down the stations.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="work-title" className="text-xs font-bold">
              Title
            </Label>
            <Input id="work-title" autoFocus maxLength={160} placeholder="Password reset emails arrive late" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="work-details" className="text-xs font-bold">
              Details
            </Label>
            <Textarea id="work-details" rows={4} placeholder="What you see, what you expect, links, anything the line should know" value={summary} onChange={(e) => setSummary(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="work-kind" className="text-xs font-bold">
              Kind
            </Label>
            <Select value={kind} onValueChange={(v) => setKind(v as WorkKind)}>
              <SelectTrigger id="work-kind" className="w-48 capitalize">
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
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !title.trim()} className="font-bold">
              Add to the line
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------- the view ----------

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
  const cfg = team.factory!;
  const level = cfg.autonomy;
  const info = AUTONOMY_LEVELS.find((l) => l.level === level);
  const personaAt = (st: Station) => {
    const id = cfg.stations[st];
    return id ? s.personas.find((p) => p.id === id) : undefined;
  };
  const arrived = (i: WorkItem) => i.events.at(-1)?.at ?? i.createdAt;
  const at = (st: Station) =>
    s.items.filter((i) => i.place === st).sort((a, b) => Number(!a.waiting) - Number(!b.waiting) || arrived(a) - arrived(b));
  const waitingAt = (kind: GateKind) => s.gates.filter((g) => g.status === "open" && g.kind === kind && g.itemId).length;
  const tasks = new Map(s.tasks.map((t) => [t.id, t]));
  const atWork = s.items.filter((i) => isOpenItem(i) && !i.waiting && i.dispatchTask && ["submitted", "working", "input-required"].includes(tasks.get(i.dispatchTask)?.status.state ?? "")).length;
  const empty = s.items.length === 0;
  const dark = level === 5;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-terminal xl:overflow-hidden">
      {/* Top strip: the dial that sets which gates need a person, and where attention goes. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-3 border-b bg-sidebar px-3 py-3 sm:px-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <AutonomyGauge team={team} level={level} />
          <div className="grid min-w-[13rem] max-w-64 flex-1 gap-1">
            <p className={smallCaps}>Level {level}</p>
            <p className="text-lg font-bold leading-tight tracking-tight">{info?.name}</p>
            <p className="text-sm text-muted-foreground">{info?.you}</p>
            {cfg.goal && (
              <p className="line-clamp-2 text-xs text-muted-foreground" title={cfg.goal}>
                <span className="font-bold text-foreground">Goal:</span> {cfg.goal}
              </p>
            )}
          </div>
        </div>
        <Meters s={s} />
        <Button className="shrink-0 font-bold" onClick={() => setAdding(true)}>
          <Plus /> Add work
        </Button>
      </div>

      <div className="flex flex-col xl:min-h-0 xl:flex-1 xl:flex-row">
        <aside aria-label="Gates" className="border-b xl:order-last xl:w-[22rem] xl:shrink-0 xl:overflow-y-auto xl:border-b-0 xl:border-l">
          <GatesQueue s={s} names={names} level={level} onOpenItem={onOpenItem} />
        </aside>

        <div className="factory-floor flex min-w-0 flex-1 flex-col xl:overflow-y-auto" data-dark={dark}>
          <div className="dimmable flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-3 py-1.5 text-xs text-muted-foreground">
            <h2 className={smallCaps}>The line</h2>
            <span>
              {atWork ? `${plural(atWork, "item")} at work` : "Belt stopped: no station is working an item"}
              {dark && " · Lights down: dark factory"}
            </span>
          </div>
          <div className="overflow-x-auto">
            <div className="flex min-w-[78rem] flex-col">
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
                      onOpenItem={onOpenItem}
                      onOpenSettings={onOpenSettings}
                      empty={
                        st === "find" && empty ? (
                          <li className="border border-dashed p-2.5 text-xs text-muted-foreground">
                            Nothing on the line yet. Add work, or type a request below: the Scout splits it into items here.
                          </li>
                        ) : undefined
                      }
                    />
                  </Fragment>
                ))}
                <DoneColumn done={s.items.filter((i) => i.place === "done")} dropped={s.items.filter((i) => i.place === "dropped")} onOpenItem={onOpenItem} />
              </div>
              <div aria-hidden className="dimmable factory-belt h-2.5 border-y border-foreground/15" data-running={atWork > 0} />
            </div>
          </div>
          <LearnBand s={s} team={team} persona={personaAt("learn")} onOpenSettings={onOpenSettings} />
        </div>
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
    <li className="grid gap-1 border-t py-2.5">
      <p className="text-sm [overflow-wrap:anywhere]">
        <span className={cn("font-bold", d.overruled && "line-through decoration-1")}>{d.choice}</span> <span className="text-muted-foreground">instead of</span> {d.alternative}
      </p>
      {d.why && <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{d.why}</p>}
      <p className="text-xs text-muted-foreground">
        {names.who(d.by)} at {placeShort(d.station)}, {timeAgo(d.at)}
      </p>
      {d.overruled ? (
        <p className="text-sm [overflow-wrap:anywhere]">
          <span className="font-bold">Overruled {timeAgo(d.overruled.at)}:</span> {d.overruled.note}
        </p>
      ) : open ? (
        <form
          className="mt-1 grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) submit();
          }}
        >
          <Label htmlFor={id} className="text-xs font-bold">
            What it should be instead
          </Label>
          <Textarea id={id} rows={2} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={ask} onCheckedChange={(v) => setAsk(v === true)} />
            It should have asked me first
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" className="font-bold" disabled={!note.trim()}>
              Overrule
            </Button>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
      ) : (
        <Button variant="link" size="xs" className="justify-self-start px-0 font-bold" onClick={() => setOpen(true)}>
          Overrule
        </Button>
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
    <section aria-labelledby={`move-${item.id}`} className="grid gap-2 border-t-2 border-foreground pt-2">
      <h4 id={`move-${item.id}`} className="text-sm font-bold">
        Move it yourself
      </h4>
      <p className="text-xs text-muted-foreground">
        A person's override: it skips the line's rules{item.waiting ? " and decides the gate it's waiting at" : ""}. The station working it now stops, and the next one picks it up.
      </p>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          move();
        }}
      >
        <div className="flex flex-wrap gap-2">
          <Select value={to} onValueChange={(v) => setTo(v as ItemPlace)}>
            <SelectTrigger className="w-56" aria-label="Move to">
              <SelectValue placeholder="Move to" />
            </SelectTrigger>
            <SelectContent>
              {ITEM_PLACES.filter((p) => p !== item.place).map((p) => (
                <SelectItem key={p} value={p}>
                  {placeName(p)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="submit" variant="outline" className="font-bold" disabled={!to || busy}>
            Move
          </Button>
        </div>
        <Input aria-label="Note for the station" placeholder="Note for the station (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        {error && <p className="text-sm text-destructive">{error}</p>}
      </form>
    </section>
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
      <SheetHeader className="px-6 pt-5">
        <p className={smallCaps}>
          {item.kind} · {placeName(item.place)}
        </p>
        <SheetTitle className="pr-6 text-xl font-bold leading-tight tracking-tight [overflow-wrap:anywhere]">{item.title}</SheetTitle>
        <SheetDescription className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.summary || "No details."}</SheetDescription>
      </SheetHeader>
      <div className="grid gap-5 px-6 pb-10">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs">
          <dt className="text-muted-foreground">Place</dt>
          <dd>{st ? `${st.n} ${st.machine} · ${st.label}, ${st.does.toLowerCase()}` : placeName(item.place)}</dd>
          <dt className="text-muted-foreground">Kind</dt>
          <dd className="capitalize">{item.kind}</dd>
          <dt className="text-muted-foreground">Round trips</dt>
          <dd>
            {item.passes} of {cfg?.maxPasses ?? "?"} through Check
          </dd>
          {item.hardToUndo && (
            <>
              <dt className="text-muted-foreground">Hard to undo</dt>
              <dd className="font-bold">{item.hardToUndo}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Working it</dt>
          <dd className="flex items-center gap-1.5">
            {owner ? (
              <>
                <Mark activity={owner.activity} /> {shortId(owner.id)}
              </>
            ) : item.waiting ? (
              "Nobody: it waits on you"
            ) : isOpenItem(item) ? (
              "Nobody yet"
            ) : (
              "Off the line"
            )}
          </dd>
          {item.waiting && (
            <>
              <dt className="text-muted-foreground">Waiting at</dt>
              <dd className="font-bold text-destructive">{waitingGate ? `${GATE_TAG[waitingGate.kind]} gate` : item.waiting}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Added</dt>
          <dd>
            {names.who(item.createdBy)}, {timeAgo(item.createdAt)}
          </dd>
          <dt className="text-muted-foreground">Item</dt>
          <dd className="break-all">{item.id}</dd>
        </dl>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {item.dispatchTask && (
            <Button variant="link" className="px-0 font-bold" onClick={() => onOpenTask(item.dispatchTask!)}>
              Open its station task
            </Button>
          )}
          {stall && (
            <span className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-bold">Stalled.</span> <span className="text-muted-foreground">{stall}</span>
              <Button size="sm" variant="outline" className="font-bold" onClick={() => api(`/api/items/${item.id}/redispatch`, "POST").catch((e) => setError((e as Error).message))}>
                Hand back
              </Button>
            </span>
          )}
          {error && <p className="basis-full text-sm text-destructive">{error}</p>}
        </div>

        {waitingGate && <GateCard gate={waitingGate} s={s} names={names} />}

        <section aria-labelledby={`timeline-${item.id}`}>
          <h4 id={`timeline-${item.id}`} className="mb-1 text-sm font-bold">
            Timeline
          </h4>
          <ol>
            {item.events.map((e, i) => (
              <li key={i} className="grid grid-cols-[auto_1fr] gap-x-3 border-t py-2">
                <span className="mt-1.5 size-2" style={{ background: names.color(e.by) }} aria-hidden />
                <div className="min-w-0">
                  <p className="text-sm font-bold">{e.from && e.from !== e.to ? `${placeShort(e.from)} → ${placeShort(e.to)}` : placeShort(e.to)}</p>
                  <p className="text-xs text-muted-foreground">
                    {names.who(e.by)}, {timeAgo(e.at)}
                  </p>
                  {e.note && <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{e.note}</p>}
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby={`decisions-${item.id}`}>
          <h4 id={`decisions-${item.id}`} className="text-sm font-bold">
            Choices the factory settled
          </h4>
          {item.decisions.length ? (
            <ol className="mt-1">
              {item.decisions.map((d) => (
                <DecisionRow key={d.id} item={item} d={d} names={names} />
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">None logged yet. Stations log reversible choices here, with the alternative and why, so you can overrule one.</p>
          )}
        </section>

        <section aria-labelledby={`review-${item.id}`}>
          <h4 id={`review-${item.id}`} className="mb-1 text-sm font-bold">
            Review page
          </h4>
          {item.review ? (
            <pre className="whitespace-pre-wrap break-words bg-muted p-3 font-mono text-xs">{item.review}</pre>
          ) : (
            <p className="text-sm text-muted-foreground">Check writes it before Ship: what changed and why, the choices, what each check found, what wasn't run.</p>
          )}
        </section>

        {gates.length > 0 && (
          <section aria-labelledby={`gates-${item.id}`}>
            <h4 id={`gates-${item.id}`} className="mb-1 text-sm font-bold">
              Gates
            </h4>
            <ol>
              {gates.map((g) => (
                <li key={g.id} className="grid gap-1 border-t py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <GateSign gate={g} />
                    <span className={cn("text-xs", g.status === "open" ? "font-bold text-destructive" : "text-muted-foreground")}>
                      {GATE_STATUS[g.status]} {timeAgo(g.decidedAt ?? g.createdAt)}
                    </span>
                    {g.taskId && (
                      <Button variant="link" size="xs" className="ml-auto px-0" onClick={() => onOpenTask(g.taskId!)}>
                        Task
                      </Button>
                    )}
                  </div>
                  <p className="text-sm [overflow-wrap:anywhere]">{g.title}</p>
                  {g.note && <p className="whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere]">{g.note}</p>}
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
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-lg">{item && <ItemDetail key={item.id} item={item} s={s} names={names} onOpenTask={onOpenTask} />}</SheetContent>
    </Sheet>
  );
}
