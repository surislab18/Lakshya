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
        <Button variant="ghost" className="h-8 max-w-56 gap-1.5 px-2 font-bold" aria-label={`Team: ${team.name}. Switch team`}>
          <span className="truncate">{team.name}</span>
          {elsewhere > 0 && (
            <span className="bg-destructive px-1.5 text-xs text-destructive-foreground" title={`${elsewhere} waiting on you in other teams`}>
              {elsewhere}
            </span>
          )}
          <ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>Teams</DropdownMenuLabel>
        {s.teams.map((t) => {
          const running = s.sessions.filter((x) => x.teamId === t.id && x.activity !== "exited").length;
          const waiting = waitingOn(s, t.id);
          return (
            <DropdownMenuItem key={t.id} onSelect={() => onPick(t.id)}>
              <Check className={cn(t.id !== team.id && "invisible")} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-bold">{t.name}</span>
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
      <DialogContent>
        <form
          className="grid min-w-0 gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create();
          }}
        >
          <DialogHeader>
            <DialogTitle>New team</DialogTitle>
            <DialogDescription>A team works on one project, in its own folder, with its own personas. Agents only see their own team.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="team-name" className="text-xs font-bold">
              Name
            </Label>
            <Input id="team-name" autoFocus placeholder="Mobile app" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="team-folder" className="text-xs font-bold">
              Folder
            </Label>
            <Input id="team-folder" className="font-mono text-xs" placeholder={`${s.settings.workspacesRoot}/${slug(name || "team")}`} value={folder} onChange={(e) => setFolder(e.target.value)} />
            <p className="text-xs text-muted-foreground">Where this team's agents work. Leave empty for the default; it's created when the first agent starts.</p>
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label className="text-xs font-bold">Personas</Label>
            <Select value={personas} onValueChange={setPersonas}>
              <SelectTrigger className="w-full min-w-0">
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
            <p className="text-xs text-muted-foreground">
              The new team gets its own copy. Edits in one team never change another.
              {personas === "template:factory" && " It runs as a software factory at autonomy level 4: work moves down a line of stations and stops for you at the gates."}
            </p>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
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
  return (
    <div className="grid gap-4 border-l-2 border-foreground pl-4">
      <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <div className="grid gap-1.5">
          <Label htmlFor="ts-autonomy" className="text-xs font-bold">
            Autonomy
          </Label>
          <Select value={String(cfg.autonomy)} onValueChange={(v) => setCfg({ ...cfg, autonomy: Number(v) as AutonomyLevel })}>
            <SelectTrigger id="ts-autonomy" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AUTONOMY_LEVELS.filter((l) => l.level >= 3).map((l) => (
                <SelectItem key={l.level} value={String(l.level)}>
                  {l.level} · {l.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{AUTONOMY_LEVELS.find((l) => l.level === cfg.autonomy)?.you}</p>
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor="ts-passes" className="text-xs font-bold">
            Round trips before churn
          </Label>
          <Input
            id="ts-passes"
            type="number"
            min={1}
            max={10}
            className="w-24"
            value={cfg.maxPasses}
            onChange={(e) => setCfg({ ...cfg, maxPasses: Math.round(Number(e.target.value)) })}
          />
          <p className="max-w-44 text-xs text-muted-foreground">Check to Build and back, before it stops for you.</p>
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="ts-goal" className="text-xs font-bold">
          Goal
        </Label>
        <Textarea id="ts-goal" rows={2} placeholder="What the factory is for. Every station sees it." value={cfg.goal ?? ""} onChange={(e) => setCfg({ ...cfg, goal: e.target.value })} />
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 text-xs font-bold">Who works each station</legend>
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {STATIONS.map((st) => (
            <div key={st.id} className="grid grid-cols-[1.75rem_1fr] items-center gap-x-2">
              <span className="text-lg font-bold leading-none tabular-nums" aria-hidden>
                {st.n}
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
                <SelectTrigger className="w-full" aria-label={`${st.label} (${st.machine}): who works it`}>
                  <span className="mr-auto flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 font-bold">{st.label}</span>
                    <span className="truncate text-muted-foreground">
                      <SelectValue />
                    </span>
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
        <p className="text-xs text-muted-foreground">An unmanned station holds items until you move them.</p>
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
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <DialogHeader>
            <DialogTitle>{team.name} settings</DialogTitle>
            <DialogDescription>Team id: {team.id}. A folder change applies to agents started from now on.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="ts-name" className="text-xs font-bold">
              Name
            </Label>
            <Input id="ts-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="ts-folder" className="text-xs font-bold">
              Folder
            </Label>
            <Input id="ts-folder" className="font-mono text-xs" value={folder} onChange={(e) => setFolder(e.target.value)} />
          </div>
          <div className="grid gap-3">
            <div className="flex items-start justify-between gap-4">
              <div className="grid gap-0.5">
                <Label htmlFor="ts-factory" className="text-xs font-bold">
                  Run as a software factory
                </Label>
                <p className="text-xs text-muted-foreground">Work items move down a line of stations, and you are asked only at the gates.</p>
              </div>
              <Switch id="ts-factory" checked={factoryOn} onCheckedChange={setFactoryOn} />
            </div>
            {factoryOn && <FactoryFields cfg={cfg} setCfg={setCfg} personas={personas} />}
            {!factoryOn && team.factory && <p className="text-xs text-muted-foreground">Turning it off keeps the items and gates. Turn it back on to pick up where it stopped.</p>}
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter className="sm:justify-between">
            {team.id === "main" ? (
              <span className="self-center text-xs text-muted-foreground">The main team can't be deleted.</span>
            ) : (
              <Button type="button" variant="ghost" className="text-destructive" disabled={running > 0} title={running ? "Stop this team's agents first" : undefined} onClick={remove}>
                Delete team
              </Button>
            )}
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!name.trim()}>
                Save
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
