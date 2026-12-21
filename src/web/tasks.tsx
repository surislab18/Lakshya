import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { A2ATask } from "../shared/types";
import { textOf } from "../shared/types";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { api, timeAgo, type LiveState } from "./live";
import { isOpen, needsUser, STATE, type Names } from "./names";
import { GateCard } from "./factory";

/** Red: a person is needed. Gold: moving. Grey: closed. */
function stateTone(t: A2ATask) {
  return needsUser(t) ? "text-destructive" : isOpen(t) ? "text-gold" : "text-idle";
}

function StateWord({ task }: { task: A2ATask }) {
  const state = task.status.state;
  return (
    <span className={cn("font-bold uppercase", stateTone(task))}>
      {state === "completed" && "✓ "}
      {needsUser(task) ? "Needs you" : (STATE[state] ?? state)}
    </span>
  );
}

/** Matches the two-pane breakpoint. */
function useWide() {
  const query = "(min-width: 900px)";
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setWide(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}

const NUMBER_WORDS = ["none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

function TaskDetail({ id, s, names, onBack, onOpenItem }: { id: string; s: LiveState; names: Names; onBack: () => void; onOpenItem?: (id: string) => void }) {
  const [task, setTask] = useState<A2ATask | null>(null);
  const [reply, setReply] = useState("");
  const [error, setError] = useState<string | null>(null);
  const live = s.tasks.find((t) => t.id === id);
  const msgCount = s.messages.filter((m) => m.taskId === id).length;
  useEffect(() => {
    api<A2ATask>(`/api/tasks/${id}`).then(setTask, (e) => setError(e.message));
  }, [id, live?.metadata.updatedAt, msgCount]);
  if (!task) return <p className="p-6 text-muted-foreground">{error ?? "Loading task"}</p>;

  const t = { ...task, ...(live ?? {}), history: task.history };
  const toUser = t.metadata.to === "user";
  // A task carrying a factory gate is decided as the gate, so the item it holds moves on.
  const gate = t.metadata.gate ? s.gates.find((g) => g.id === t.metadata.gate) : undefined;
  const itemId = t.metadata.item && s.items.some((i) => i.id === t.metadata.item) ? t.metadata.item : undefined;
  const send = async () => {
    setError(null);
    try {
      await api(`/api/tasks/${id}/reply`, "POST", { text: reply, state: toUser ? "completed" : undefined });
      setReply("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const needs = needsUser(t);

  return (
    <article className="flex min-w-0 flex-col gap-6 pb-12 pl-[18px] pt-4 min-[900px]:pl-10 min-[900px]:pt-6">
      <Button variant="link" className="min-h-11 self-start px-0 text-foreground min-[900px]:hidden" onClick={onBack}>
        <ArrowLeft /> All tasks
      </Button>
      <div className="flex flex-col gap-2.5">
        <span className="font-mono text-xs tracking-widest text-muted-foreground">
          <StateWord task={t} /> · {names.who(t.metadata.from)} → {names.who(t.metadata.to)} · {timeAgo(t.metadata.updatedAt)}
        </span>
        <h2 className="display text-[clamp(30px,3.4vw,48px)] leading-[1.02] [overflow-wrap:anywhere]">{t.metadata.title}</h2>
        {itemId && onOpenItem && (
          <button
            type="button"
            className="min-h-11 self-start text-[15px] text-gold underline underline-offset-4 hover:text-foreground"
            onClick={() => onOpenItem(itemId)}
          >
            Open the work item
          </button>
        )}
      </div>

      <ol className="flex flex-col">
        {(t.history ?? []).map((m) => (
          <li key={m.messageId} className="grid gap-1.5 border-t border-border py-4 min-[600px]:grid-cols-[150px_minmax(0,1fr)] min-[600px]:gap-x-6">
            <p className="font-mono text-xs text-gold">
              {names.who(m.metadata?.from ?? "")}
              <span className="block text-muted-foreground">{timeAgo(m.metadata?.createdAt ?? 0)}</span>
            </p>
            <p className="min-w-0 whitespace-pre-wrap text-base leading-relaxed [overflow-wrap:anywhere]">{textOf(m.parts)}</p>
          </li>
        ))}
      </ol>

      {(t.artifacts ?? []).map((a) => (
        <section key={a.artifactId} className="border-t border-gold pt-3">
          <h3 className="eyebrow mb-2 text-gold">Result: {a.name}</h3>
          <pre className="whitespace-pre-wrap bg-card p-3 font-mono text-xs [overflow-wrap:anywhere]">{textOf(a.parts)}</pre>
        </section>
      ))}

      {gate ? (
        <GateCard gate={gate} s={s} names={names} onOpenItem={onOpenItem} className="border-destructive" />
      ) : (
        isOpen(t) && (
          <form
            className={cn("flex flex-col gap-3.5 border p-4 sm:p-5", needs ? "border-destructive" : "border-gold-dim")}
            onSubmit={(e) => {
              e.preventDefault();
              if (reply.trim()) send();
            }}
          >
            <Label htmlFor="reply" className="eyebrow block leading-relaxed text-foreground">
              {toUser ? `Your answer to ${names.who(t.metadata.from)}` : `Message ${names.who(t.metadata.to)} on this task`}
            </Label>
            <Textarea
              id="reply"
              rows={3}
              className="min-h-24 border-gold-dim bg-card text-base leading-normal"
              value={reply}
              onChange={(e) => setReply(e.target.value)}
            />
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <Button type="submit" className="min-h-11 px-6 font-semibold" disabled={!reply.trim()}>
                {toUser ? "Send answer" : "Send message"}
              </Button>
              {!toUser && (
                <button
                  type="button"
                  className="min-h-11 px-1 text-[15px] text-muted-foreground underline underline-offset-4 hover:text-foreground"
                  onClick={() => api(`/api/tasks/${id}/cancel`, "POST").catch((e) => setError(e.message))}
                >
                  Cancel task
                </button>
              )}
            </div>
            {error && <p className="text-sm text-destructive">{error}</p>}
          </form>
        )
      )}

      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 border-t border-border pt-4 font-mono text-xs">
        <dt className="text-muted-foreground">TASK</dt>
        <dd className="[overflow-wrap:anywhere]">{t.id}</dd>
        <dt className="text-muted-foreground">CONTEXT</dt>
        <dd className="[overflow-wrap:anywhere]">{t.contextId}</dd>
      </dl>
    </article>
  );
}

export function TasksPanel({
  s,
  names,
  openTask,
  setOpenTask,
  onOpenItem,
}: {
  s: LiveState;
  names: Names;
  openTask: string | null;
  setOpenTask: (id: string | null) => void;
  /** Opens a factory work item's drawer. */
  onOpenItem?: (id: string) => void;
}) {
  const mine = s.tasks.filter(needsUser);
  const open = s.tasks.filter(isOpen);
  const [filter, setFilter] = useState<"you" | "open" | "all">(mine.length ? "you" : open.length ? "open" : "all");
  const wide = useWide();

  const list = filter === "you" ? mine : filter === "open" ? open : s.tasks;
  const filters = [
    ["you", "Needs you", mine.length],
    ["open", "Open", open.length],
    ["all", "All", s.tasks.length],
  ] as const;

  // Wide: something is always selected: the first task that needs you, else the newest.
  const newest = s.tasks.reduce<A2ATask | undefined>((a, t) => (!a || t.metadata.updatedAt > a.metadata.updatedAt ? t : a), undefined);
  const selected = openTask ?? (wide ? (mine[0] ?? newest)?.id ?? null : null);

  const n = mine.length;
  const count = n <= 10 ? NUMBER_WORDS[n]! : String(n);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col pr-[clamp(16px,3vw,48px)] pl-[max(0px,calc(clamp(16px,3vw,48px)-18px))]">
      <header className={cn("shrink-0 pb-5 pl-[18px] pt-5", openTask ? "hidden min-[900px]:block" : "block")}>
        <p className="eyebrow mb-2.5 text-gold">The quiver</p>
        <h1 className="display text-[clamp(28px,3.2vw,44px)] leading-none">
          Every ask between agents, and {n === 1 ? "the " : n === 0 ? "" : "the "}
          <span className={cn("italic", n > 0 ? "text-destructive" : "text-idle")}>{count}</span> addressed to you.
        </h1>
      </header>

      <div className="flex min-h-0 flex-1">
        <section
          aria-label="Tasks"
          className={cn(
            "min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-0 pb-10 min-[900px]:max-w-[480px] min-[900px]:flex-none min-[900px]:basis-[clamp(340px,34vw,480px)] min-[900px]:border-r min-[900px]:border-border",
            openTask ? "hidden min-[900px]:flex" : "flex",
          )}
        >
          <div className="mb-2 flex flex-wrap gap-x-5 px-[18px]" role="tablist" aria-label="Filter tasks">
            {filters.map(([k, label, c]) => (
              <button
                key={k}
                role="tab"
                type="button"
                aria-selected={filter === k}
                onClick={() => setFilter(k)}
                className={cn(
                  "eyebrow min-h-11 text-muted-foreground hover:text-foreground",
                  filter === k && "text-foreground shadow-[inset_0_-1px_0_var(--gold)]",
                )}
              >
                {label} <span className={cn(k === "you" && c > 0 ? "text-destructive" : "text-muted-foreground")}>{c}</span>
              </button>
            ))}
          </div>
          {list.length === 0 ? (
            <p className="display px-[18px] py-4 text-2xl italic leading-tight text-muted-foreground">
              {filter === "you" ? "Nothing is waiting on you." : filter === "open" ? "No open tasks." : "No tasks yet. Send a request to start."}
            </p>
          ) : (
            <ol className="flex flex-col">
              {list.map((t) => {
                const on = t.id === selected;
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      aria-current={on ? "true" : undefined}
                      onClick={() => setOpenTask(t.id)}
                      className={cn(
                        "flex w-full flex-col gap-1.5 border-l-2 border-t border-l-transparent border-t-border px-4 py-3.5 text-left hover:bg-card",
                        on && "border-l-gold bg-card",
                      )}
                    >
                      <span className="font-mono text-[11px] tracking-wider text-muted-foreground [overflow-wrap:anywhere]">
                        <StateWord task={t} /> · {names.who(t.metadata.from)} → {names.who(t.metadata.to)}
                      </span>
                      <span className="display text-[23px] leading-[1.1] [overflow-wrap:anywhere]">{t.metadata.title}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        {selected && (
          <div className={cn("min-h-0 min-w-0 flex-1 overflow-y-auto", openTask ? "block" : "hidden min-[900px]:block")}>
            <TaskDetail key={selected} id={selected} s={s} names={names} onBack={() => setOpenTask(null)} onOpenItem={onOpenItem} />
          </div>
        )}
      </div>
    </div>
  );
}
