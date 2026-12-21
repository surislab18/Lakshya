import "@xterm/xterm/css/xterm.css";
import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Settings2, Square, Users } from "lucide-react";
import { STATIONS, stationsOf, type Activity, type Persona, type SessionInfo, type Team } from "../shared/types";
import { APP_NAME, APP_NAME_NATIVE } from "../shared/brand";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { api, useLive, type LiveState } from "./live";
import { TerminalView } from "./terminal";
import { PersonaEditor } from "./personas";
import { TasksPanel } from "./tasks";
import { ACTIVITY, forTeam, needsUser, shortId, shortOf, useNames, type Names } from "./names";
import { NewTeamDialog, TeamSettingsDialog, TeamSwitcher } from "./teams";
import { FactoryView, ItemDrawer } from "./factory";
import { Mark, statusTone } from "./mark";

// ---------- small pieces ----------

/** Lakshya: an arrow in the target's eye, the only thing the archer sees. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-7", className)} aria-hidden>
      <circle cx="21" cy="16" r="8.25" fill="none" stroke="currentColor" strokeWidth="2.5" />
      <circle cx="21" cy="16" r="3.25" className="fill-destructive" />
      <path d="M3 16 H17.5" stroke="currentColor" strokeWidth="2.5" />
      <path d="M3.5 12 L6.5 16 L3.5 20 M7.5 12 L10.5 16 L7.5 20" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

/** Side padding shared by the header, the views and the request bar, so their edges line up. */
const GUTTER = "px-[clamp(16px,3vw,48px)]";

/** A quiet mono button: toggles and chips around the terminals. */
const QUIET = "inline-flex min-h-11 items-center gap-2 rounded-[2px] border border-gold-dim bg-transparent px-4 font-mono text-xs tracking-[0.18em] text-foreground uppercase transition-colors hover:bg-card";
const CHIP = "inline-flex min-h-11 items-center gap-2 rounded-[2px] border px-3.5 font-mono text-xs text-foreground transition-colors";

const STATE_WORD: Record<Activity, string> = { starting: "Starting", idle: "Idle", working: "Working", attention: "Waiting for you", exited: "Stopped" };

const RUNTIME_NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };

/** What an agent is doing, in words: its activity, and the question when it is asking. */
const doing = (x: SessionInfo) => `${ACTIVITY[x.activity]}${x.activity === "attention" && x.attentionText ? `: ${x.attentionText}` : ""}`;

/** "4 Press": the stations a persona works in a factory team, numbered as on the line. */
function stationOf(team: Team, personaId: string) {
  return stationsOf(team.factory, personaId)
    .map((id) => {
      const st = STATIONS.find((x) => x.id === id);
      return st ? `${st.n} ${st.machine}` : id;
    })
    .join(" · ");
}

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
const say = (n: number) => WORDS[n] ?? String(n);

/** A boolean remembered per browser. */
function useStoredFlag(key: string): [boolean, () => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    const next = !on;
    setOn(next);
    try {
      localStorage.setItem(key, next ? "1" : "0");
    } catch {}
  };
  return [on, toggle];
}

/** Starts a session of a persona and selects it; a failure shows for five seconds. */
function useStart(team: string, onStarted: (id: string) => void) {
  const [error, setError] = useState<string | null>(null);
  const start = async (p: Persona) => {
    setError(null);
    try {
      onStarted((await api<SessionInfo>("/api/sessions", "POST", { personaId: p.id, team })).id);
    } catch (e) {
      setError((e as Error).message);
      setTimeout(() => setError(null), 5000);
    }
  };
  return { start, error };
}

function StartMenu({ s, start, children }: { s: LiveState; start: (p: Persona) => void; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>Start a session</DropdownMenuLabel>
        {s.personas.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => start(p)}>
            <span className="size-2.5 rounded-full" style={{ background: p.color }} />
            {p.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---------- header ----------

/** Factory board, the agents' terminals, or the task list. Only the first two are remembered per team. */
type View = "factory" | "sessions" | "tasks";

function Header(p: { s: LiveState; team: Team; view: View; setView: (v: View) => void; onNeedYou: () => void; switcher: React.ReactNode; openPersonas: () => void }) {
  const { s, team, view } = p;
  const asks = s.tasks.filter(needsUser).length;
  const links: { id: View; label: string }[] = [...(team.factory ? [{ id: "factory" as const, label: "Factory" }] : []), { id: "sessions", label: "Agents" }, { id: "tasks", label: "Tasks" }];

  const setYolo = (v: boolean) => {
    if (v && !confirm("New agents will run commands and edit files without asking. Agents already running keep their mode. Turn on YOLO?")) return;
    api("/api/settings", "PUT", { yoloAll: v });
  };

  return (
    <header className={cn("flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b bg-background py-2.5 sm:gap-x-8", GUTTER)}>
      <div className="flex items-baseline gap-3">
        <span className="display text-[30px] italic">{APP_NAME}</span>
        {APP_NAME_NATIVE && (
          <span lang="hi" className="font-mono text-xs text-gold">
            {APP_NAME_NATIVE}
          </span>
        )}
      </div>

      <nav aria-label="Views" className="flex flex-1 flex-wrap gap-x-4 font-mono text-xs tracking-[0.14em] sm:gap-x-6">
        {links.map((l) => {
          const active = view === l.id;
          return (
            <button
              key={l.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => p.setView(l.id)}
              className={cn("min-h-11 border-b uppercase transition-colors", active ? "border-gold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
            >
              {l.label}
            </button>
          );
        })}
      </nav>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {asks > 0 && (
          <button type="button" onClick={p.onNeedYou} className="min-h-11 font-mono text-xs tracking-[0.14em] text-destructive uppercase hover:underline">
            <span aria-hidden>● </span>
            {asks} need you
          </button>
        )}
        {!s.connected && (
          <span role="status" className="animate-blink font-mono text-xs tracking-[0.14em] text-gold uppercase">
            Reconnecting
          </span>
        )}
        {s.settings.yoloAll && <span className="rounded-[2px] border border-gold px-1.5 font-mono text-[11px] font-bold tracking-[0.14em] text-gold">YOLO</span>}
        {p.switcher}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-11" aria-label="Settings">
              <Settings2 />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuLabel>Settings</DropdownMenuLabel>
            <DropdownMenuItem onSelect={p.openPersonas}>
              <Users /> Edit this team's personas
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked={s.settings.autopilot} onCheckedChange={(v) => api("/api/settings", "PUT", { autopilot: v === true })}>
              <span>
                Autopilot loop
                <span className="block text-xs text-muted-foreground">Re-prompt agents that stall on open tasks</span>
              </span>
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={s.settings.yoloAll} onCheckedChange={(v) => setYolo(v === true)}>
              <span>
                YOLO for new agents
                <span className="block text-xs text-muted-foreground">Skip every approval prompt</span>
              </span>
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}

// ---------- the terminal ----------

const KEYS: [string, string, string][] = [
  ["Enter", "\r", "Enter"],
  ["Esc", "\x1b", "Escape"],
  ["↑", "\x1b[A", "Up arrow"],
  ["↓", "\x1b[B", "Down arrow"],
  ["Tab", "\t", "Tab"],
  ["^C", "\x03", "Control C"],
];

/** Terminal keyboard for touch screens: type a line into the agent, or press keys a TUI needs (menus, approvals, interrupts). */
function KeyRow({ session }: { session: SessionInfo }) {
  const [line, setLine] = useState("");
  const send = (data: string) => api(`/api/sessions/${session.id}/input`, "POST", { data });
  return (
    <form
      className="hidden shrink-0 flex-wrap items-center gap-1.5 border-t bg-background px-2 py-1.5 sm:flex-nowrap [@media(pointer:coarse)]:flex"
      onSubmit={async (e) => {
        e.preventDefault();
        if (line) await send(line);
        // Enter as its own write so TUIs don't treat it as part of a paste.
        setTimeout(() => send("\r"), line ? 120 : 0);
        setLine("");
      }}
    >
      <label htmlFor="keyline" className="sr-only">
        Type into {shortId(session.id)}
      </label>
      <Input
        id="keyline"
        value={line}
        onChange={(e) => setLine(e.target.value)}
        placeholder={`Type into ${shortId(session.id)}`}
        autoComplete="off"
        className="h-10 basis-full rounded-[2px] border-gold-dim bg-card font-mono text-sm sm:min-w-40 sm:flex-1 sm:basis-auto"
      />
      <div className="flex w-full gap-1.5 sm:w-auto sm:shrink-0" role="group" aria-label="Keys">
        {KEYS.map(([label, data, aria]) => (
          <Button
            key={label}
            type="button"
            variant="outline"
            size="sm"
            className="h-10 min-w-10 flex-1 rounded-[2px] border-gold-dim bg-transparent px-2 font-mono text-xs font-bold hover:bg-card sm:flex-none"
            aria-label={aria}
            onClick={() => send(data)}
          >
            {label}
          </Button>
        ))}
      </div>
    </form>
  );
}

/** The frame both banners share: a red hairline, since a person is needed. */
const BANNER = "mx-4 mt-4 flex shrink-0 flex-wrap items-center gap-x-5 gap-y-3 rounded-[2px] border border-destructive px-4 py-3.5";

/**
 * The CLI has no credentials. Accepting a prompt can't fix that, so offer the CLI's own login flow in
 * the terminal, and the env-var alternative.
 */
function LoginBanner({ session, send }: { session: SessionInfo; send: (data: string) => void }) {
  const typeLine = (line: string) => {
    send(line);
    setTimeout(() => send("\r"), 150);
  };
  const how =
    session.runtime === "codex"
      ? { button: "Log in with a device code", run: () => (send("\x1b[B"), setTimeout(() => send("\r"), 150)), steps: "Open the link Codex shows, sign in, and enter the code it gives you.", env: "OPENAI_API_KEY" }
      : session.runtime === "claude"
        ? { button: "Log in here", run: () => typeLine("/login"), steps: "Pick your account type, open the link Claude shows, and paste the code back into the terminal.", env: "CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY" }
        : null;
  return (
    <div role="alert" className={BANNER}>
      <div className="min-w-0 flex-[999_1_280px] space-y-1.5">
        <p className="display text-2xl leading-[1.15] text-destructive">
          {shortId(session.id)} isn't logged in to {RUNTIME_NAMES[session.runtime] ?? session.runtime}.
        </p>
        <p className="text-sm leading-snug">{how?.steps ?? "Log it in from the terminal below."}</p>
        {how && <p className="text-xs text-muted-foreground">Or set {how.env} in the environment and restart. Logins are remembered for every later agent.</p>}
      </div>
      {how && (
        <Button className="h-11 rounded-[2px] px-5 text-[15px] font-semibold" onClick={how.run}>
          {how.button}
        </Button>
      )}
    </div>
  );
}

/** The focused agent: its bar, any question it is asking, the live terminal, and keys for touch screens. */
function TerminalBlock({ current, names, onPick }: { current: SessionInfo; names: Names; onPick: (id: string) => void }) {
  const send = (data: string) => api(`/api/sessions/${current.id}/input`, "POST", { data });
  const asking = current.activity === "attention";
  return (
    <div className="flex min-h-0 min-w-0 flex-col rounded-[2px] border border-gold-dim bg-terminal">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4.5 gap-y-2 border-b px-4 py-2.5">
        <span className="font-mono text-[15px] font-bold break-all">{current.id}</span>
        <span className="font-mono text-xs text-muted-foreground">{RUNTIME_NAMES[current.runtime] ?? current.runtime}</span>
        <span className="text-xs text-muted-foreground">started by {names.who(current.spawnedBy)}</span>
        <span className="ml-auto flex items-center gap-4">
          <span className={cn("flex items-center gap-2 font-mono text-xs tracking-[0.08em] uppercase", statusTone(current.activity).text)}>
            <Mark activity={current.activity} ring />
            {STATE_WORD[current.activity]}
          </span>
          {current.activity !== "exited" && (
            <Button
              variant="outline"
              size="sm"
              className="h-9 rounded-[2px] border-gold-dim bg-transparent font-mono text-[11px] tracking-[0.14em] uppercase hover:bg-card"
              aria-label={`Stop ${shortId(current.id)}`}
              onClick={() => api(`/api/sessions/${current.id}`, "DELETE")}
            >
              <Square className="size-3" /> Stop
            </Button>
          )}
        </span>
      </div>

      {asking && current.attentionKind === "login" && <LoginBanner session={current} send={send} />}
      {asking && current.attentionKind !== "login" && (
        <div role="alert" className={BANNER}>
          <p className="display min-w-0 flex-[999_1_280px] text-2xl leading-[1.15] break-words">
            <span className="text-destructive">{shortId(current.id)} is asking.</span> {current.attentionText}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button className="h-11 rounded-[2px] px-5 text-[15px] font-semibold" onClick={() => send("\r")}>
              Accept highlighted option
            </Button>
            <Button variant="outline" className="h-11 rounded-[2px] border-gold-dim bg-transparent px-5 text-[15px] hover:bg-card" onClick={() => send("\x1b")}>
              Decline
            </Button>
          </div>
        </div>
      )}

      <TerminalView key={current.id} sessionId={current.id} mode="focus" />

      {current.activity === "exited" ? (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-t px-4 py-2.5 text-sm text-muted-foreground">
          This session has stopped.
          <Button
            className="h-11 rounded-[2px] px-5 font-semibold"
            onClick={() => api<SessionInfo>("/api/sessions", "POST", { personaId: current.personaId, team: current.teamId }).then((x) => onPick(x.id))}
          >
            Start a new one
          </Button>
        </div>
      ) : (
        <KeyRow session={current} />
      )}
    </div>
  );
}

// ---------- agents view ----------

function EmptyState({ s, team, start }: { s: LiveState; team: Team; start: (p: Persona) => void }) {
  const entry = s.personas.find((p) => p.entry);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 items-end overflow-y-auto rounded-[2px] border border-gold-dim bg-terminal p-6 sm:p-10">
      <div className="max-w-2xl space-y-4">
        <h2 className="display text-4xl leading-[1.05] sm:text-5xl">
          What should <span className="italic">{team.name}</span> build?
        </h2>
        <p className="max-w-[58ch] leading-relaxed text-muted-foreground">
          Type a request below. The {entry?.name ?? "entry persona"} picks it up in its own terminal and brings in the rest of the team as needed. Every agent you start shows up here; pick one to
          watch it or type into it.
        </p>
        <p className="font-mono text-xs break-all text-muted-foreground/70">{team.workspaceDir}</p>
        {s.personas.length > 0 && (
          <div className="space-y-2.5 pt-2">
            <p className="eyebrow text-muted-foreground">Or start one yourself</p>
            <div className="flex flex-wrap gap-2">
              {s.personas.map((p) => (
                <button key={p.id} type="button" onClick={() => start(p)} className={cn(CHIP, "border-border hover:border-gold-dim")}>
                  <span aria-hidden className="text-gold">
                    +
                  </span>
                  Start {p.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** One running agent in the strip; hover or focus shows who it is and what it is doing. */
function AgentChip({ x, persona, station, selected, onPick }: { x: SessionInfo; persona?: Persona; station: string; selected: boolean; onPick: (id: string) => void }) {
  const name = persona?.name ?? shortId(x.id);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-pressed={selected}
          aria-label={`${name} ${shortId(x.id)}: ${doing(x)}`}
          onClick={() => onPick(x.id)}
          className={cn(CHIP, selected ? "border-gold bg-card" : "border-border hover:border-gold-dim")}
        >
          <Mark activity={x.activity} ring still className="size-[9px]" />
          {shortId(x.id)}
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="start"
        sideOffset={8}
        className="flex w-[270px] flex-col gap-1.5 rounded-[2px] border border-gold-dim bg-card px-4 py-3.5 text-left text-foreground [&>span:has(>svg)]:hidden"
      >
        <span className="display text-2xl">{name}</span>
        {station && <span className="font-mono text-[11px] text-gold uppercase">{station}</span>}
        <span className="text-sm leading-snug text-pretty">{doing(x)}</span>
        <span className={cn("font-mono text-[11px] font-bold uppercase", statusTone(x.activity).text)}>{STATE_WORD[x.activity]}</span>
      </TooltipContent>
    </Tooltip>
  );
}

function AgentsView({ s, team, names, current, onPick }: { s: LiveState; team: Team; names: Names; current?: SessionInfo; onPick: (id: string) => void }) {
  const [details, toggleDetails] = useStoredFlag("lakshya.agentDetails");
  const [wall, toggleWall] = useStoredFlag("lakshya.otherTerminals");
  const { start, error } = useStart(team.id, onPick);

  const running = s.sessions.filter((x) => x.activity !== "exited");
  const waiting = running.filter((x) => x.activity === "attention").length;
  const others = running.filter((x) => x.id !== current?.id);
  const hasTiles = others.length > 0;
  const notRunning = s.personas.filter((p) => !running.some((x) => x.personaId === p.id));
  const personaOf = (x: SessionInfo) => names.personaOfSession(x.id);

  const headline = (
    <section className="flex shrink-0 animate-rise flex-wrap items-baseline justify-between gap-x-10 gap-y-2">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-4.5 gap-y-1.5">
        <p className="eyebrow text-gold">The archers</p>
        <h1 className="display text-[clamp(24px,2.2vw,30px)] leading-[1.1]">
          {running.length === 0 ? (
            "No agents running yet."
          ) : (
            <>
              {say(running.length)} {running.length === 1 ? "agent" : "agents"} running.{" "}
              {waiting > 0 ? (
                <>
                  <span className="text-destructive italic">{say(waiting)}</span> {waiting === 1 ? "waits" : "wait"} for you.
                </>
              ) : (
                <span className="text-muted-foreground">None wait for you.</span>
              )}
            </>
          )}
        </h1>
      </div>
      <p className="font-mono text-xs text-muted-foreground">Gold: working · Red: waiting for you · Grey: idle</p>
    </section>
  );

  const toast = error && (
    <p role="alert" className="fixed bottom-28 left-4 z-50 max-w-80 rounded-[2px] bg-destructive px-3 py-2 text-sm text-destructive-foreground">
      {error}
    </p>
  );

  if (!current && running.length === 0) {
    return (
      <div className={cn("flex min-h-0 flex-1 flex-col gap-4 py-4", GUTTER)}>
        {headline}
        <EmptyState s={s} team={team} start={start} />
        {toast}
      </div>
    );
  }

  const detailsLabel = details ? "Hide agent details" : "Show agent details";
  const startMore = (
    <StartMenu s={s} start={start}>
      <button type="button" aria-label="Start a session" className={cn(CHIP, "border-dashed border-gold-dim tracking-[0.14em] text-gold uppercase hover:bg-card")}>
        <span aria-hidden>+</span> Start
      </button>
    </StartMenu>
  );

  // The grid keeps the terminal at least 260px tall; the roster column and the tiles take what is left.
  const rows = hasTiles ? "grid-rows-[auto_minmax(260px,1fr)_auto]" : "grid-rows-[auto_minmax(260px,1fr)]";
  const shell = details
    ? cn(
        "grid-cols-[260px_minmax(0,1fr)] max-[720px]:grid-cols-[minmax(0,1fr)]",
        hasTiles ? "grid-rows-[minmax(260px,1fr)_auto] max-[720px]:grid-rows-[auto_minmax(260px,1fr)_auto]" : "grid-rows-[minmax(260px,1fr)] max-[720px]:grid-rows-[auto_minmax(260px,1fr)]",
      )
    : cn("grid-cols-[minmax(0,1fr)]", rows);

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-4 py-4", GUTTER)}>
      {headline}

      {/* -m-1 p-1: room for focus outlines inside the scroll box, which only scrolls on very short screens. */}
      <section aria-label="Agents" className={cn("-m-1 grid min-h-0 flex-1 gap-x-6 gap-y-4 overflow-y-auto p-1", shell)}>
        <div
          className={cn(
            "min-w-0",
            details ? "row-[1/-1] flex min-h-0 flex-col overflow-y-auto max-[720px]:row-auto max-[720px]:max-h-[40vh] max-[720px]:min-h-44" : "flex flex-wrap content-start items-start gap-2",
          )}
        >
          <button type="button" aria-expanded={details} onClick={toggleDetails} className={cn(QUIET, "shrink-0 self-start", details && "mb-3")}>
            {detailsLabel}
          </button>

          {details ? (
            <>
              {running.map((x) => {
                const sel = current?.id === x.id;
                const persona = personaOf(x);
                const station = persona ? stationOf(team, persona.id) : "";
                return (
                  <button
                    key={x.id}
                    type="button"
                    aria-pressed={sel}
                    onClick={() => onPick(x.id)}
                    className={cn(
                      "flex min-h-[58px] w-full shrink-0 items-center gap-3.5 border-t border-l-2 py-2 pr-3 pl-2.5 text-left transition-colors",
                      sel ? "border-l-gold bg-card" : "border-l-transparent hover:bg-card/60",
                    )}
                  >
                    <Mark activity={x.activity} ring still className="size-2.5" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="display truncate text-[22px] leading-[1.1]">{persona?.name ?? shortId(x.id)}</span>
                      <span className="line-clamp-2 text-[13px] leading-snug text-muted-foreground">{doing(x)}</span>
                    </span>
                    <span className="flex max-w-[6.5rem] shrink-0 flex-col items-end gap-0.5 text-right font-mono text-[11px] text-gold">
                      <span className="break-all">{shortId(x.id)}</span>
                      {station && <span className="uppercase opacity-75">{station}</span>}
                    </span>
                  </button>
                );
              })}
              {notRunning.length > 0 && (
                <div className="mt-5 flex shrink-0 flex-col">
                  <p className="eyebrow pb-2 text-muted-foreground">Not running</p>
                  {notRunning.map((p) => (
                    <div key={p.id} className="flex min-h-12 items-center gap-3 border-t py-1.5 pr-1 pl-3">
                      <span className="display min-w-0 flex-1 truncate text-[22px] leading-[1.1] text-muted-foreground/70">{p.name}</span>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-9 rounded-[2px] border-gold-dim bg-transparent font-mono text-[11px] tracking-[0.14em] uppercase hover:bg-card"
                        aria-label={`Start ${p.name}`}
                        onClick={() => start(p)}
                      >
                        Start
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-4 shrink-0">{startMore}</div>
            </>
          ) : (
            <>
              {running.map((x) => {
                const persona = personaOf(x);
                return <AgentChip key={x.id} x={x} persona={persona} station={persona ? stationOf(team, persona.id) : ""} selected={current?.id === x.id} onPick={onPick} />;
              })}
              {startMore}
            </>
          )}
        </div>

        {current ? <TerminalBlock current={current} names={names} onPick={onPick} /> : <EmptyState s={s} team={team} start={start} />}

        {hasTiles && (
          <div className="col-[-2/-1] flex min-w-0 flex-col gap-3">
            <button type="button" aria-expanded={wall} onClick={toggleWall} className={cn(QUIET, "self-start")}>
              {wall ? "Hide the other terminals" : `Show ${others.length} more running ${others.length === 1 ? "terminal" : "terminals"}`}
            </button>
            {wall && (
              <div className="grid max-h-[min(412px,40dvh)] auto-rows-[200px] grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-3 overflow-y-auto">
                {others.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    aria-label={`Open ${shortId(x.id)}, ${ACTIVITY[x.activity]}`}
                    onClick={() => onPick(x.id)}
                    className="grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] overflow-hidden rounded-[2px] border border-border bg-terminal text-left transition-colors hover:border-gold-dim"
                  >
                    <span className="flex items-center justify-between gap-2.5 px-3.5 pt-2.5 pb-1.5 font-mono text-xs">
                      <span className="truncate font-bold">{shortId(x.id)}</span>
                      <Mark activity={x.activity} ring />
                    </span>
                    <TerminalView sessionId={x.id} mode="tile" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
      {toast}
    </div>
  );
}

// ---------- request bar ----------

function RequestBar({ s, team }: { s: LiveState; team: Team }) {
  const entry = s.personas.find((p) => p.entry) ?? s.personas[0];
  const [to, setTo] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const target = s.personas.find((p) => p.id === to) ?? entry;
  const submit = async () => {
    if (!text.trim() || !target) return;
    setBusy(true);
    setNote(null);
    try {
      await api("/api/request", "POST", { text, to: target.id, team: team.id });
      setText("");
      setNote({ ok: true, text: `Sent to ${target.name}` });
      setTimeout(() => setNote(null), 4000);
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const mod = navigator.platform.includes("Mac") ? "⌘" : "Ctrl";
  return (
    <form
      className={cn("flex shrink-0 flex-wrap items-end gap-3 border-t bg-background pt-3 pb-4", GUTTER)}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex min-w-0 flex-[999_1_320px] flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <label htmlFor="request" className="eyebrow text-gold">
            Ask {team.name} to build something
          </label>
          <p role="status" className={cn("font-mono text-xs", note?.ok ? "text-gold" : "text-destructive")}>
            {note?.text}
          </p>
        </div>
        <Textarea
          id="request"
          rows={1}
          placeholder="Describe what you want built"
          title={`${mod}+Enter sends`}
          className="field-sizing-content max-h-40 min-h-[52px] resize-none rounded-[2px] border-gold-dim bg-card px-4 py-3.5 text-[17px] md:text-[17px]"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          }}
        />
      </div>
      <Select value={target?.id ?? ""} onValueChange={setTo}>
        <SelectTrigger className="w-14 shrink-0 rounded-[2px] border-gold-dim bg-card data-[size=default]:h-[52px] sm:w-44" aria-label="Send to">
          <span className="sm:hidden">{target ? shortOf(target) : ""}</span>
          <span className="hidden truncate sm:inline">
            <SelectValue />
          </span>
        </SelectTrigger>
        <SelectContent align="end">
          {s.personas.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button type="submit" disabled={busy || !text.trim()} className="h-[52px] shrink-0 rounded-[2px] px-7 text-base font-semibold max-sm:flex-1">
        {team.factory ? "Put it on the line" : "Send"}
      </Button>
    </form>
  );
}

// ---------- app ----------

const EMPTY: LiveState = {
  teams: [],
  personas: [],
  sessions: [],
  tasks: [],
  messages: [],
  items: [],
  gates: [],
  corrections: [],
  settings: { workspacesRoot: "", yoloAll: false, autopilot: true, nudgeAfterSec: 90 },
  runtimes: [],
  connected: false,
};

/** The team you last looked at, remembered per browser. */
const TEAM_KEY = "lakshya.team";
/** Factory board or terminals, remembered per team. A factory team opens on its board the first time. */
const viewKey = (team: string) => `lakshya.view.${team}`;
function savedView(team: string): View {
  try {
    return localStorage.getItem(viewKey(team)) === "sessions" ? "sessions" : "factory";
  } catch {
    return "factory";
  }
}
function savedTeam() {
  try {
    return localStorage.getItem(TEAM_KEY) ?? "main";
  } catch {
    return "main";
  }
}

function App() {
  const live = useLive();
  const all = live ?? EMPTY;
  const names = useNames(all);
  const [teamId, setTeamId] = useState(savedTeam);
  const team = all.teams.find((t) => t.id === teamId) ?? all.teams.find((t) => t.id === "main") ?? all.teams[0];
  const s = useMemo(() => forTeam(all, team?.id ?? ""), [all, team?.id]);

  const [selected, setSelectedRaw] = useState<string | null>(null);
  const [personasOpen, setPersonasOpen] = useState(false);
  const [newTeamOpen, setNewTeamOpen] = useState(false);
  const [teamSettingsOpen, setTeamSettingsOpen] = useState(false);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [openItem, setOpenItem] = useState<string | null>(null);
  const [views, setViews] = useState<Record<string, View>>({});
  const follow = useRef(true);

  // Follow the team's newest session until the user picks one.
  const newest = s.sessions.filter((x) => x.activity !== "exited").at(-1)?.id;
  useEffect(() => {
    if (newest && (follow.current || !selected)) setSelectedRaw(newest);
  }, [newest]);

  if (!live || !team) return <p className="p-6 text-lg text-muted-foreground">Connecting to {APP_NAME}</p>;

  const view = views[team.id] ?? savedView(team.id);
  const shown: View = view === "tasks" ? "tasks" : team.factory && view === "factory" ? "factory" : "sessions";
  const setView = (v: View) => {
    setViews((x) => ({ ...x, [team.id]: v }));
    // Tasks is somewhere you go and come back from; the team reopens on its board or its terminals.
    if (v === "tasks") return;
    try {
      localStorage.setItem(viewKey(team.id), v);
    } catch {}
  };
  const pick = (id: string) => {
    follow.current = false;
    setSelectedRaw(id);
    setView("sessions");
  };
  const showTask = (id: string) => {
    setOpenItem(null);
    setOpenTask(id);
    setView("tasks");
  };
  const showItem = (id: string) => setOpenItem(id);
  /** "N need you": open gates live on the factory board; everything else is in Tasks. */
  const needYou = () => {
    if (team.factory && s.gates.some((g) => g.status === "open")) return setView("factory");
    setOpenTask(null);
    setView("tasks");
  };
  const switchTeam = (id: string) => {
    setTeamId(id);
    try {
      localStorage.setItem(TEAM_KEY, id);
    } catch {}
    const first = all.sessions.filter((x) => x.teamId === id && x.activity !== "exited").at(-1)?.id ?? null;
    follow.current = true;
    setSelectedRaw(first);
    setOpenTask(null);
    setOpenItem(null);
  };
  const current = selected && names.session.get(selected)?.teamId === team.id ? names.session.get(selected) : undefined;

  return (
    <TooltipProvider delayDuration={200}>
      <div className="relative flex h-dvh flex-col overflow-hidden bg-background">
        <Header
          s={s}
          team={team}
          view={shown}
          setView={setView}
          onNeedYou={needYou}
          switcher={<TeamSwitcher s={all} team={team} onPick={switchTeam} onNew={() => setNewTeamOpen(true)} onSettings={() => setTeamSettingsOpen(true)} />}
          openPersonas={() => setPersonasOpen(true)}
        />
        <main className="flex min-h-0 flex-1 flex-col">
          {shown === "factory" ? (
            <FactoryView s={s} team={team} names={names} onOpenItem={showItem} onOpenSettings={() => setTeamSettingsOpen(true)} />
          ) : shown === "tasks" ? (
            <div className="flex min-h-0 flex-1 overflow-y-auto">
              <TasksPanel key={team.id} s={s} names={names} openTask={openTask} setOpenTask={setOpenTask} onOpenItem={showItem} />
            </div>
          ) : (
            <AgentsView s={s} team={team} names={names} current={current} onPick={pick} />
          )}
        </main>
        <RequestBar key={team.id} s={s} team={team} />
      </div>

      <Sheet open={personasOpen} onOpenChange={setPersonasOpen}>
        <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-3xl">
          <SheetHeader className="px-6 pt-5 pb-3">
            <SheetTitle className="display text-3xl font-normal">{team.name} personas</SheetTitle>
            <SheetDescription>This team's own roles, rules and runtimes. Other teams have their own copies. Changes apply to sessions started after you save.</SheetDescription>
          </SheetHeader>
          <PersonaEditor key={team.id} s={s} team={team.id} />
        </SheetContent>
      </Sheet>

      <ItemDrawer s={s} names={names} itemId={openItem} onClose={() => setOpenItem(null)} onOpenTask={showTask} />

      <NewTeamDialog s={all} open={newTeamOpen} onOpenChange={setNewTeamOpen} onCreated={(t) => switchTeam(t.id)} />
      <TeamSettingsDialog s={all} team={team} open={teamSettingsOpen} onOpenChange={setTeamSettingsOpen} onDeleted={() => switchTeam("main")} />
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
