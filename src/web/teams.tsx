import { useEffect, useState } from "react";
import { Check, ChevronDown, Plus, Settings2 } from "lucide-react";
import { AUTONOMY_LEVELS, STATIONS, TEAM_TEMPLATES, type AutonomyLevel, type FactoryConfig, type Persona, type Station, type Team } from "../shared/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { api, type LiveState } from "./live";
import { waitingOn } from "./names";

/** Header control: which team you're looking at, and what the other teams need from you. */
export function TeamSwitcher({ s, team, onPick, onNew, onSettings }: { s: LiveState; team: Team; onPick: (id: string) => void; onNew: () => void; onSettings: () => void }) {
  const elsewhere = s.teams.filter((t) => t.id !== team.id).reduce((n, t) => n + waitingOn(s, t.id), 0);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="eyebrow h-11 max-w-56 gap-1.5 px-2 text-muted-foreground hover:bg-transparent hover:text-foreground" aria-label={`Team: ${team.name}. Switch team`}>
          <span className="truncate">{team.name}</span>
          {elsewhere > 0 && (
            <span className="bg-destructive px-1.5 text-xs text-destructive-foreground" title={`${elsewhere} waiting on you in other teams`}>
              {elsewhere}
            </span>
          )}
          <ChevronDown className="size-3.5" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72 max-w-[calc(100vw-2rem)] border-border bg-card">
        <DropdownMenuLabel className="eyebrow text-gold">Teams</DropdownMenuLabel>
        {s.teams.map((t) => {
          const running = s.sessions.filter((x) => x.teamId === t.id && x.activity !== "exited").length;
          const waiting = waitingOn(s, t.id);
          return (
            <DropdownMenuItem key={t.id} onSelect={() => onPick(t.id)}>
              <Check className={cn(t.id !== team.id && "invisible")} />
              <span className="min-w-0 flex-1">
                <span className="display block truncate text-xl leading-tight">{t.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {running ? `${running} running` : "No agents running"}
                  {waiting > 0 && <span className="text-destructive">, {waiting} waiting on you</span>}
                </span>
              </span>
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onNew}>
          <Plus /> New team
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onSettings}>
          <Settings2 /> {team.name} settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const FIELD = "min-h-11 border-gold-dim bg-card text-base";
const LABEL = "eyebrow text-muted-foreground";
const HINT = "text-sm text-muted-foreground";
const TITLE = "display text-3xl leading-none";

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "team";

export function NewTeamDialog({ s, open, onOpenChange, onCreated }: { s: LiveState; open: boolean; onOpenChange: (v: boolean) => void; onCreated: (t: Team) => void }) {
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [personas, setPersonas] = useState("template:engineering");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setName("");
      setFolder("");
      setPersonas("template:engineering");
      setError(null);
    }
  }, [open]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const [kind, id] = personas.split(":");
      const team = await api<Team>("/api/teams", "POST", { name, workspaceDir: folder || undefined, [kind === "template" ? "template" : "copyFrom"]: id });
      onOpenChange(false);
      onCreated(team);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-[calc(100vw-1.5rem)] overflow-y-auto border-border bg-background">
        <form
          className="grid min-w-0 gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create();
          }}
        >
          <DialogHeader>
            <DialogTitle className={TITLE}>New team</DialogTitle>
            <DialogDescription className={HINT}>A team works on one project, in its own folder, with its own personas. Agents only see their own team.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="team-name" className={LABEL}>
              Name
            </Label>
            <Input id="team-name" className={FIELD} autoFocus placeholder="Mobile app" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="team-folder" className={LABEL}>
              Folder
            </Label>
            <Input id="team-folder" className={cn(FIELD, "font-mono text-sm")} placeholder={`${s.settings.workspacesRoot}/${slug(name || "team")}`} value={folder} onChange={(e) => setFolder(e.target.value)} />
            <p className={HINT}>Where this team's agents work. Leave empty for the default; it's created when the first agent starts.</p>
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label className={LABEL}>Personas</Label>
            <Select value={personas} onValueChange={setPersonas}>
              <SelectTrigger className={cn(FIELD, "w-full min-w-0")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TEAM_TEMPLATES.map((t) => (
                  <SelectItem key={t.id} value={`template:${t.id}`}>
                    <span className="truncate">{t.label}</span>
                  </SelectItem>
                ))}
                {s.teams.map((t) => (
                  <SelectItem key={t.id} value={`team:${t.id}`}>
                    Copy {t.name}'s personas
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className={HINT}>
              The new team gets its own copy. Edits in one team never change another.
              {personas === "template:factory" && " It runs as a software factory at autonomy level 4: work moves down a line of stations and stops for you at the gates."}
            </p>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11 border-foreground bg-transparent px-5 text-foreground" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className="min-h-11 px-6 font-semibold" disabled={busy || !name.trim()}>
              Create team
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Who works each station when a team turns the factory on: the factory template's personas, else the engineering team's (as the server guesses). */
function guessStations(personas: Persona[]): Partial<Record<Station, string>> {
  const ids = new Set(personas.map((p) => p.id));
  const pick = (...candidates: string[]) => candidates.find((c) => ids.has(c));
  const guess: Record<Station, string | undefined> = {
    find: pick("scout", "product-manager"),
    triage: pick("triager", "product-manager"),
    spec: pick("spec-writer", "product-manager"),
    build: pick("builder", "sde"),
    check: pick("checker", "qa-engineer"),
    ship: pick("shipper", "project-manager"),
    watch: pick("watcher", "qa-engineer"),
    learn: pick("learner", "project-manager"),
  };
  return Object.fromEntries(Object.entries(guess).filter(([, v]) => v)) as Partial<Record<Station, string>>;
}

const UNMANNED = "__unmanned";

/** Factory settings: the autonomy level, the churn limit, the goal, and who works each station. */
function FactoryFields({ cfg, setCfg, personas }: { cfg: FactoryConfig; setCfg: (c: FactoryConfig) => void; personas: Persona[] }) {
  const levels = AUTONOMY_LEVELS.filter((l) => l.level >= 3);
  const current = levels.find((l) => l.level === cfg.autonomy);
  const setPasses = (n: number) => setCfg({ ...cfg, maxPasses: Math.min(10, Math.max(1, Math.round(n) || 1)) });
  return (
    <div className="grid gap-5 border-l border-gold-dim pl-4">
      <div className="grid gap-3">
        <p id="ts-autonomy" className={LABEL}>
          Draw of the bow: autonomy
        </p>
        <div className="flex items-center gap-3" role="group" aria-labelledby="ts-autonomy">
          {levels.map((l) => {
            const on = l.level === cfg.autonomy;
            return (
              <button
                key={l.level}
                type="button"
                aria-pressed={on}
                aria-label={`Level ${l.level}: ${l.name}`}
                onClick={() => setCfg({ ...cfg, autonomy: l.level as AutonomyLevel })}
                className={cn(
                  "display grid size-14 shrink-0 place-items-center rounded-full border border-gold text-[28px] leading-none",
                  on ? "bg-gold text-background" : "bg-transparent text-foreground hover:bg-card",
                )}
              >
                {l.level}
              </button>
            );
          })}
          <span aria-hidden className="h-px min-w-0 flex-1 bg-gold" />
        </div>
        <p className="display text-[26px] italic leading-[1.1]">{current?.name}</p>
        <p className="text-[15px] leading-normal text-muted-foreground">{current?.you}</p>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-border pt-5">
        <div className="min-w-0 flex-[999_1_200px]">
          <p id="ts-passes-label" className={cn(LABEL, "mb-1")}>
            Round trips before it stops
          </p>
          <p className="text-[15px] leading-snug text-muted-foreground">How many times Check may send an item back to Build.</p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-labelledby="ts-passes-label">
          <button
            type="button"
            aria-label="Fewer round trips"
            disabled={cfg.maxPasses <= 1}
            onClick={() => setPasses(cfg.maxPasses - 1)}
            className="size-11 rounded-sm border border-gold-dim text-[22px] leading-none hover:bg-card disabled:opacity-40"
          >
            −
          </button>
          <output id="ts-passes" aria-live="polite" className="display min-w-[52px] text-center text-[40px] leading-none">
            {cfg.maxPasses}
          </output>
          <button
            type="button"
            aria-label="More round trips"
            disabled={cfg.maxPasses >= 10}
            onClick={() => setPasses(cfg.maxPasses + 1)}
            className="size-11 rounded-sm border border-gold-dim text-[22px] leading-none hover:bg-card disabled:opacity-40"
          >
            +
          </button>
        </div>
      </div>

      <div className="grid gap-2 border-t border-border pt-5">
        <Label htmlFor="ts-goal" className={LABEL}>
          The target: goal
        </Label>
        <Textarea id="ts-goal" rows={2} className="border-gold-dim bg-card text-base" placeholder="What the factory is for. Every station sees it." value={cfg.goal ?? ""} onChange={(e) => setCfg({ ...cfg, goal: e.target.value })} />
      </div>

      <fieldset className="grid min-w-0 gap-2 border-t border-border pt-5">
        <legend className={cn(LABEL, "mb-2 text-gold")}>Who works each station</legend>
        <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
          {STATIONS.map((st) => (
            <div key={st.id} className="grid min-w-0 gap-1">
              <span className="font-mono text-xs uppercase tracking-wider text-muted-foreground" aria-hidden>
                {st.n} {st.machine} · {st.label}
              </span>
              <Select
                value={cfg.stations[st.id] ?? UNMANNED}
                onValueChange={(v) => {
                  const stations = { ...cfg.stations };
                  if (v === UNMANNED) delete stations[st.id];
                  else stations[st.id] = v;
                  setCfg({ ...cfg, stations });
                }}
              >
                <SelectTrigger className={cn(FIELD, "w-full min-w-0")} aria-label={`${st.label} (${st.machine}): who works it`}>
                  <span className="min-w-0 truncate">
                    <SelectValue />
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNMANNED}>Unmanned</SelectItem>
                  {personas.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ))}
        </div>
        <p className={HINT}>An unmanned station holds items until you move them.</p>
      </fieldset>
    </div>
  );
}

export function TeamSettingsDialog({ s, team, open, onOpenChange, onDeleted }: { s: LiveState; team: Team; open: boolean; onOpenChange: (v: boolean) => void; onDeleted: () => void }) {
  const [name, setName] = useState(team.name);
  const [folder, setFolder] = useState(team.workspaceDir);
  const [error, setError] = useState<string | null>(null);
  const personas = s.personas.filter((p) => p.teamId === team.id);
  const fresh = (): FactoryConfig => team.factory ?? { autonomy: 4, maxPasses: 3, stations: guessStations(personas) };
  const [factoryOn, setFactoryOn] = useState(!!team.factory);
  const [cfg, setCfg] = useState<FactoryConfig>(fresh);
  useEffect(() => {
    if (open) {
      setName(team.name);
      setFolder(team.workspaceDir);
      setFactoryOn(!!team.factory);
      setCfg(fresh());
      setError(null);
    }
  }, [open, team.id]);
  const running = s.sessions.filter((x) => x.teamId === team.id && x.activity !== "exited").length;

  const save = async () => {
    setError(null);
    // An object turns the factory on or changes it; null turns it off (its items and gates stay).
    const factory = factoryOn ? { ...cfg, goal: cfg.goal?.trim() ?? "" } : team.factory ? null : undefined;
    try {
      await api(`/api/teams/${team.id}`, "PUT", { name, workspaceDir: folder, factory });
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const remove = async () => {
    if (!confirm(`Delete ${team.name}? Its personas, tasks and history are removed. Its folder (${team.workspaceDir}) stays on disk.`)) return;
    try {
      await api(`/api/teams/${team.id}`, "DELETE");
      onOpenChange(false);
      onDeleted();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-[calc(100vw-1.5rem)] overflow-y-auto border-border bg-background sm:max-w-xl">
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <DialogHeader>
            <DialogTitle className={TITLE}>{team.name} settings</DialogTitle>
            <DialogDescription className={HINT}>Team id: {team.id}. A folder change applies to agents started from now on.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="ts-name" className={LABEL}>
              Name
            </Label>
            <Input id="ts-name" className={FIELD} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ts-folder" className={LABEL}>
              Folder
            </Label>
            <Input id="ts-folder" className={cn(FIELD, "font-mono text-sm")} value={folder} onChange={(e) => setFolder(e.target.value)} />
          </div>
          <div className="grid gap-3 border-t border-border pt-5">
            <div className="flex items-start justify-between gap-4">
              <div className="grid gap-0.5">
                <Label htmlFor="ts-factory" className={LABEL}>
                  Run as a software factory
                </Label>
                <p className={HINT}>Work items move down a line of stations, and you are asked only at the gates.</p>
              </div>
              <Switch id="ts-factory" checked={factoryOn} onCheckedChange={setFactoryOn} />
            </div>
            {factoryOn && <FactoryFields cfg={cfg} setCfg={setCfg} personas={personas} />}
            {!factoryOn && team.factory && <p className={HINT}>Turning it off keeps the items and gates. Turn it back on to pick up where it stopped.</p>}
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="sm:justify-between">
            {team.id === "main" ? (
              <span className="self-center text-sm text-muted-foreground">The main team can't be deleted.</span>
            ) : (
              <Button type="button" variant="ghost" className="min-h-11 px-1 text-destructive underline underline-offset-4 hover:bg-transparent hover:text-destructive" disabled={running > 0} title={running ? "Stop this team's agents first" : undefined} onClick={remove}>
                Delete team
              </Button>
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="min-h-11 border-foreground bg-transparent px-5 text-foreground" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-11 px-6 font-semibold" disabled={!name.trim()}>
                Save
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
