// Types shared by the server, the MCP bridge and the web UI.

export type RuntimeId = "claude" | "codex" | "opencode";
/** yolo = skip every approval prompt (claude --dangerously-skip-permissions, codex --yolo, opencode --auto). */
export type PermissionMode = "default" | "acceptEdits" | "yolo";

export interface Skill {
  id: string;
  name: string;
  description: string;
  tags: string[];
}

/** A team works on one project: its own folder and its own copy of the personas. Teams can't see each other. */
export interface Team {
  id: string;
  name: string;
  workspaceDir: string;
  createdAt: number;
  /** The persona template the team started from; "Reset to defaults" goes back to it. */
  template?: TeamTemplate;
  /** Set when the team runs as a software factory: a board of work items moved through stations. */
  factory?: FactoryConfig;
}

export type TeamTemplate = "engineering" | "marketing" | "devops" | "shorts" | "factory";

/** Starting personas for a new team. */
export const TEAM_TEMPLATES: { id: TeamTemplate; label: string }[] = [
  { id: "engineering", label: "Engineering (PM, Project Manager, SDE, Frontend, QA, Tester)" },
  { id: "marketing", label: "Marketing (Marketing Lead, Copywriter, Image Designer, Video Producer)" },
  { id: "devops", label: "DevOps (DevOps Lead, Platform, CI/CD, SRE, Security)" },
  { id: "shorts", label: "Video Shorts (Producer, Researcher, Scriptwriter, Motion Designer, Editor, Social Packager)" },
  { id: "factory", label: "Software Factory (Scout, Triager, Spec Writer, Builder, Checker, Shipper, Watcher, Learner)" },
];

// ---- Software factory ----
// A line of stations that work items move through. The portal moves each item to the persona that works
// its next station, so nobody picks tickets and hands them over. People are asked only at gates.

export type Station = "find" | "triage" | "spec" | "build" | "check" | "ship" | "watch" | "learn";

export const STATIONS: { id: Station; n: number; machine: string; label: string; does: string }[] = [
  { id: "find", n: 1, machine: "Radar", label: "Find", does: "Puts new work on the board" },
  { id: "triage", n: 2, machine: "Magnifier", label: "Triage", does: "Settles the problem and whether it's worth doing" },
  { id: "spec", n: 3, machine: "Drafting table", label: "Spec", does: "Writes what to build and how to know it works" },
  { id: "build", n: 4, machine: "Press", label: "Build", does: "Builds it, with tests" },
  { id: "check", n: 5, machine: "Test rig", label: "Check", does: "Checks it against the spec and the bar, and sends failures back round" },
  { id: "ship", n: 6, machine: "Loading dock", label: "Ship", does: "Gets the change to users" },
  { id: "watch", n: 7, machine: "Periscope", label: "Watch", does: "Checks it helped and raises follow-ups" },
  { id: "learn", n: 8, machine: "Notebook", label: "Learn", does: "Turns your corrections into better rules" },
];

/** Where an item can be. Learn is a loop over corrections, not a place items sit. */
export type ItemPlace = Exclude<Station, "learn"> | "done" | "dropped";
export const ITEM_PLACES: ItemPlace[] = ["find", "triage", "spec", "build", "check", "ship", "watch", "done", "dropped"];

/** Levels of autonomy (after Dan Shapiro). A factory runs at 3, 4 or 5; 0-2 are one person with one assistant. */
export type AutonomyLevel = 3 | 4 | 5;
export const AUTONOMY_LEVELS: { level: number; name: string; you: string }[] = [
  { level: 0, name: "Autocomplete", you: "You write the code. AI suggests the next line." },
  { level: 1, name: "Coding intern", you: "You hand off small, scoped tasks and check each one." },
  { level: 2, name: "Junior developer", you: "You pair with an agent and read everything it writes." },
  { level: 3, name: "You review all day", you: "Specs and every change stop for you before they ship." },
  { level: 4, name: "You write specs, agents build", you: "You approve what gets built. Only hard-to-undo changes stop for you at Ship." },
  { level: 5, name: "Dark factory", you: "Agents decide what to build and ship it. Only hard-to-undo changes stop for you." },
];

export interface FactoryConfig {
  autonomy: AutonomyLevel;
  /** Check → Build round trips before an item counts as churning and stops for a person. */
  maxPasses: number;
  /** Which persona works each station. A station without one holds items until a person moves them. */
  stations: Partial<Record<Station, string>>;
  /** What the factory is for. Every station sees it. */
  goal?: string;
}

/** The stations a persona works in a factory. */
export function stationsOf(cfg: FactoryConfig | undefined, personaId: string): Station[] {
  return cfg ? STATIONS.map((s) => s.id).filter((s) => cfg.stations[s] === personaId) : [];
}

export type WorkKind = "feature" | "bug" | "chore" | "follow-up";

export interface ItemEvent {
  at: number;
  /** Session id, "user" or "factory". */
  by: string;
  from?: ItemPlace;
  to: ItemPlace;
  note: string;
}

/** A choice a station settled on its own because a later change could undo it. */
export interface Decision {
  id: string;
  at: number;
  by: string;
  station: ItemPlace;
  choice: string;
  alternative: string;
  why: string;
  overruled?: { at: number; note: string };
}

export interface WorkItem {
  id: string;
  teamId: string;
  title: string;
  summary: string;
  kind: WorkKind;
  place: ItemPlace;
  /** Open gate the item is stopped at, waiting for a person. */
  waiting?: string;
  /** Session working the current station. */
  owner?: string;
  /** A2A task (from "factory") carrying the current station's work. */
  dispatchTask?: string;
  /** How many times Check has sent it back to Build. */
  passes: number;
  /** Has been in Build: later entries come from Check failing, so they don't need a GO again. */
  built?: boolean;
  /** What about this change is hard to undo, if anything. Set by any station. */
  hardToUndo?: string;
  /** The review page: what changed and why, choices and alternatives, what each check found, what wasn't run. */
  review?: string;
  decisions: Decision[];
  events: ItemEvent[];
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * go: is this worth building (before Build). ship: sign-off before Ship. undo: a hard-to-undo choice.
 * churn: Check and Build stopped converging. blocked: needs something only a person has. learn: a proposed rule.
 */
export type GateKind = "go" | "ship" | "undo" | "churn" | "blocked" | "learn";
/** auto: the autonomy level didn't need a person, so the factory settled it and logged it. */
export type GateStatus = "open" | "approved" | "sent-back" | "answered" | "dropped" | "auto";
export type GateVerdict = "approve" | "send-back" | "answer" | "drop";

export interface Gate {
  id: string;
  teamId: string;
  itemId?: string;
  kind: GateKind;
  title: string;
  question: string;
  recommendation?: string;
  options?: string[];
  /** What the person needs to decide: the spec, the review page, the failing checks. */
  evidence?: string;
  /** Session id, or "factory" for gates the line raises itself. */
  requestedBy: string;
  /** The A2A task to the user that carries the gate. */
  taskId?: string;
  status: GateStatus;
  createdAt: number;
  decidedAt?: number;
  decidedBy?: string;
  note?: string;
  /** The person's verdict afterwards: was this worth their attention? */
  worthIt?: boolean;
  /** For go, ship and churn gates: the move the item makes when approved. */
  pending?: { from: ItemPlace; to: ItemPlace; note: string };
  /** For learn gates: the rule to add to a persona, and the corrections behind it. */
  rule?: { persona: string; text: string; why: string; corrections: string[] };
}

/** not-worth-asking: a gate that shouldn't have stopped for a person. should-have-asked: a choice that should have. */
export type CorrectionKind = "sent-back" | "overruled" | "not-worth-asking" | "should-have-asked" | "moved-back";

/** Something a person corrected. Learn reads these and proposes rules. */
export interface Correction {
  id: string;
  teamId: string;
  at: number;
  kind: CorrectionKind;
  itemId?: string;
  gateId?: string;
  /** The persona whose work was corrected, when known. */
  persona?: string;
  station?: ItemPlace;
  text: string;
  consumedAt?: number;
}

export interface Persona {
  /** Unique within its team. */
  id: string;
  teamId: string;
  name: string;
  /** 1-3 letter code shown in the slim sidebar. */
  short?: string;
  title: string;
  color: string;
  description: string;
  runtime: RuntimeId;
  /** Model passed to the CLI; empty means the CLI's default. */
  model: string;
  /** Extra flags for the CLI, as typed on a command line (quotes group words), e.g. `--verbose --add-dir "../shared"`. */
  args?: string;
  permissionMode: PermissionMode;
  /** Role prompt appended to the agent's system prompt. */
  instructions: string;
  rules: string[];
  /** Persona ids this persona may open tasks with. "*" means everyone. */
  canTalkTo: string[];
  /** May start new sessions of other personas. */
  canSpawn: boolean;
  /** Coordinates the team; gets task-board tools. */
  orchestrator: boolean;
  /** Receives requests typed into the portal's request bar. */
  entry: boolean;
  maxInstances: number;
  skills: Skill[];
}

/** idle: waiting at its prompt. working: busy. attention: showing a prompt a person must answer. */
export type Activity = "starting" | "idle" | "working" | "attention" | "exited";

export interface SessionInfo {
  /** Globally unique: "<team>.<persona>-<n>", e.g. "main.sde-2". */
  id: string;
  teamId: string;
  personaId: string;
  label: string;
  runtime: RuntimeId;
  cwd: string;
  activity: Activity;
  attentionText?: string;
  /** prompt: a menu or approval to answer. login: the CLI has no credentials and needs someone to log in. */
  attentionKind?: "prompt" | "login";
  pendingDeliveries: number;
  /** When the agent last went idle at its prompt. */
  idleSince?: number;
  spawnedBy: string;
  createdAt: number;
  endedAt?: number;
  exitCode?: number | null;
}

// ---- A2A (Agent2Agent protocol v0.3) ----

export type TaskState =
  | "submitted"
  | "working"
  | "input-required"
  | "completed"
  | "canceled"
  | "failed"
  | "rejected";

export const TERMINAL_STATES: TaskState[] = ["completed", "canceled", "failed", "rejected"];

export interface TextPart {
  kind: "text";
  text: string;
}
export type Part = TextPart | { kind: "data"; data: unknown } | { kind: "file"; file: { name?: string; uri?: string; mimeType?: string } };

export interface A2AMessage {
  kind: "message";
  messageId: string;
  role: "user" | "agent";
  parts: Part[];
  taskId?: string;
  contextId?: string;
  metadata?: { from?: string; to?: string; createdAt?: number; [k: string]: unknown };
}

export interface Artifact {
  artifactId: string;
  name?: string;
  parts: Part[];
}

export interface A2ATask {
  kind: "task";
  id: string;
  contextId: string;
  status: { state: TaskState; message?: A2AMessage; timestamp: string };
  history?: A2AMessage[];
  artifacts?: Artifact[];
  metadata: {
    title: string;
    team: string;
    /** "user", "external", "factory" or a session id */
    from: string;
    /** session id of the executor */
    to: string;
    toPersona: string;
    createdAt: number;
    updatedAt: number;
    /** Set on a task that carries a factory gate to the user. */
    gate?: string;
    /** Set on a task the factory opened for a station's work on an item. */
    item?: string;
  };
}

export interface Settings {
  /** Where new teams get their folders (read-only; set with AOS_WORKSPACE). */
  workspacesRoot: string;
  /** Forces yolo mode on every agent started from now on. */
  yoloAll: boolean;
  /** Supervisor loop: re-prompt idle agents that still owe work. */
  autopilot: boolean;
  /** How long an agent may sit idle on an open task before it is re-prompted. */
  nudgeAfterSec: number;
}

export type ServerEvent =
  | { type: "snapshot"; teams: Team[]; personas: Persona[]; sessions: SessionInfo[]; tasks: A2ATask[]; messages: A2AMessage[]; settings: Settings }
  | { type: "item"; item: WorkItem }
  | { type: "gate"; gate: Gate }
  | { type: "correction"; correction: Correction }
  | { type: "teams"; teams: Team[] }
  | { type: "personas"; personas: Persona[] }
  | { type: "session"; session: SessionInfo }
  | { type: "task"; task: A2ATask }
  | { type: "message"; message: A2AMessage }
  | { type: "settings"; settings: Settings };

export function textOf(parts: Part[] | undefined): string {
  return (parts ?? [])
    .map((p) => (p.kind === "text" ? p.text : p.kind === "data" ? JSON.stringify(p.data) : `[file ${p.file.name ?? p.file.uri ?? ""}]`))
    .join("\n");
}
