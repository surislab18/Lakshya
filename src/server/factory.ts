// The software factory: work items move down a line of stations (Find, Triage, Spec, Build, Check,
// Ship, Watch), and Learn turns people's corrections into rules. The portal is the conveyor: when an
// item reaches a station, it hands the item to the persona working that station as an A2A task.
//
// Human attention is the scarce resource, so people are asked only at gates, and the team's autonomy
// level decides which gates need a person. A gate that doesn't is settled by the factory and logged.
import type {
  A2ATask,
  AutonomyLevel,
  Correction,
  FactoryConfig,
  Gate,
  GateKind,
  GateStatus,
  GateVerdict,
  ItemPlace,
  Station,
  Team,
  WorkItem,
  WorkKind,
} from "../shared/types";
import { ITEM_PLACES, STATIONS, stationsOf, TERMINAL_STATES } from "../shared/types";
import { A2AError, cancelTask, closeTask, ERR, sendMessage, senderKey, updateTask, type Sender } from "./a2a";
import { emit } from "./bus";
import { getSession, runningSessions } from "./sessions";
import {
  getGate,
  getItem,
  getPersona,
  getTask,
  getTeam,
  listCorrections,
  listGates,
  listItems,
  listPersonas,
  listTasks,
  newId,
  saveCorrection,
  saveGate,
  saveItem,
  savePersona,
} from "./store";

export const DEFAULT_FACTORY: FactoryConfig = {
  autonomy: 4,
  maxPasses: 3,
  stations: {
    find: "scout",
    triage: "triager",
    spec: "spec-writer",
    build: "builder",
    check: "checker",
    ship: "shipper",
    watch: "watcher",
    learn: "learner",
  },
};

const WORK_KINDS: WorkKind[] = ["feature", "bug", "chore", "follow-up"];

/** Where a station may send an item next. People can move an item anywhere. */
export const NEXT: Record<ItemPlace, ItemPlace[]> = {
  find: ["triage", "dropped"],
  triage: ["spec", "build", "dropped"],
  spec: ["build", "triage", "dropped"],
  build: ["check", "spec"],
  check: ["ship", "build"],
  ship: ["watch", "build"],
  watch: ["done"],
  done: [],
  dropped: [],
};

/** Order down the line, to tell a move back from a move forward. Dropped is off the line. */
const rank = (p: ItemPlace) => (p === "dropped" ? -1 : ITEM_PLACES.indexOf(p));

/**
 * Does this gate need a person at this autonomy level? Hard-to-undo choices, churn, blockers and new
 * rules always do: the factory may settle what a later change can undo, never what it can't.
 */
export function needsPerson(kind: GateKind, level: AutonomyLevel, item?: Pick<WorkItem, "hardToUndo">): boolean {
  if (kind === "go") return level <= 4;
  if (kind === "ship") return level <= 3 || !!item?.hardToUndo;
  return true;
}

const GATE_NAME: Record<GateKind, string> = { go: "GO", ship: "Ship", undo: "hard-to-undo", churn: "Churn", blocked: "Blocked", learn: "Learn" };
const GATE_TAG: Record<GateKind, string> = { go: "GO", ship: "SHIP", undo: "STOP, hard to undo", churn: "CHURN", blocked: "BLOCKED", learn: "LEARN" };

const station = (p: ItemPlace) => STATIONS.find((s) => s.id === p);
export const placeName = (p: ItemPlace) => {
  const s = station(p);
  return s ? `${s.n} ${s.machine} · ${s.label}` : p === "done" ? "Done" : "Dropped";
};

// ---------- config ----------

/** The team and its factory config, or an error an agent or the UI can act on. */
export function factoryOf(teamId: string): { team: Team; cfg: FactoryConfig } {
  const team = getTeam(teamId);
  if (!team) throw new A2AError(ERR.invalidParams, `No team "${teamId}"`);
  if (!team.factory) throw new A2AError(ERR.invalidParams, `${team.name} doesn't run as a software factory. Turn it on in the team's settings.`);
  return { team, cfg: team.factory };
}

/** Who works each station when a team turns the factory on: the factory template's personas, else the engineering team's. */
export function defaultStations(teamId: string): Partial<Record<Station, string>> {
  const ids = new Set(listPersonas(teamId).map((p) => p.id));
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

/** Validate a factory config from the UI, filling what it leaves out from the current one. */
export function cleanFactory(teamId: string, input: Partial<FactoryConfig>, prev?: FactoryConfig): FactoryConfig {
  const base = prev ?? { ...DEFAULT_FACTORY, stations: defaultStations(teamId) };
  const autonomy = Number(input.autonomy ?? base.autonomy) as AutonomyLevel;
  if (![3, 4, 5].includes(autonomy)) throw new A2AError(ERR.invalidParams, "A factory runs at autonomy level 3, 4 or 5");
  const maxPasses = Number(input.maxPasses ?? base.maxPasses);
  if (!Number.isInteger(maxPasses) || maxPasses < 1 || maxPasses > 10) throw new A2AError(ERR.invalidParams, "Round trips before churn must be 1 to 10");
  const ids = new Set(listPersonas(teamId).map((p) => p.id));
  const source = input.stations ?? base.stations;
  const stations: Partial<Record<Station, string>> = {};
  for (const s of STATIONS) {
    const v = source[s.id]?.trim();
    if (!v) continue;
    if (!ids.has(v)) throw new A2AError(ERR.invalidParams, `No persona "${v}" on this team to work ${s.label}`);
    stations[s.id] = v;
  }
  const goal = (input.goal ?? base.goal)?.trim() || undefined;
  return { autonomy, maxPasses, stations, ...(goal ? { goal } : {}) };
}

// ---------- persistence + events ----------

function touch(item: WorkItem) {
  item.updatedAt = Date.now();
  saveItem(item);
  emit({ type: "item", item });
}

function putGate(gate: Gate) {
  saveGate(gate);
  emit({ type: "gate", gate });
}

function correct(c: Omit<Correction, "id" | "at">) {
  const correction: Correction = { ...c, id: newId("fix"), at: Date.now() };
  saveCorrection(correction);
  emit({ type: "correction", correction });
  return correction;
}

/** Agents only see their own team's items; to them, other teams' items don't exist. */
function visibleItem(sender: Sender, id: string): WorkItem {
  const item = getItem(id);
  if (!item || (sender.kind === "session" && item.teamId !== sender.persona.teamId)) {
    throw new A2AError(ERR.taskNotFound, `Work item ${id} not found`);
  }
  return item;
}

const personaOfKey = (key?: string) => (key ? getSession(key)?.personaId : undefined);
const contextOf = (item: WorkItem) => `ctx_${item.id}`;
const isOpenTask = (t?: A2ATask) => !!t && !TERMINAL_STATES.includes(t.status.state);

export function teamFactoryState(teamId?: string) {
  return { items: listItems(teamId), gates: listGates(teamId), corrections: listCorrections(teamId) };
}

/** Is this session waiting on a person? Autopilot leaves it alone meanwhile. */
export function hasOpenGate(sessionId: string) {
  return listGates().some((g) => g.status === "open" && g.requestedBy === sessionId);
}

// ---------- the line ----------

function dispatchText(cfg: FactoryConfig, item: WorkItem, note: string) {
  const s = station(item.place)!;
  const facts = [
    item.kind,
    item.passes ? `Check has sent it back ${item.passes} time${item.passes > 1 ? "s" : ""} (churn stops it after ${cfg.maxPasses})` : "",
    item.hardToUndo ? `hard to undo: ${item.hardToUndo}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return [
    `${s.label}: ${item.title}`,
    `Work item ${item.id} is at your station, ${placeName(item.place)}. ${facts}.`,
    item.summary && `Summary: ${item.summary}`,
    note && `Note from the last station: ${note}`,
    cfg.goal && `Factory goal: ${cfg.goal}`,
    `Read the whole record with get_item ${item.id}. When your station's work is done, call move_item item_id=${item.id} to=${NEXT[item.place].join("|")} with a note for the next station. Moving the item closes this task: don't call update_task on it.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Hand the item to the persona working its station. An unmanned station holds it until a person acts. */
async function dispatch(item: WorkItem, note: string) {
  if (item.place === "done" || item.place === "dropped") return;
  const { team, cfg } = factoryOf(item.teamId);
  const personaId = cfg.stations[item.place as Station];
  if (!personaId || !getPersona(team.id, personaId)) return;
  // A second item for a busy station gets a fresh session, up to the persona's limit.
  const open = listTasks(1000, team.id).filter(isOpenTask);
  const free = runningSessions(team.id, personaId).some((s) => !open.some((t) => t.metadata.to === s.id));
  try {
    const task = await sendMessage(
      { kind: "factory" },
      {
        to: personaId,
        team: team.id,
        parts: [{ kind: "text", text: dispatchText(cfg, item, note) }],
        contextId: contextOf(item),
        newSession: !free,
        meta: { item: item.id },
      },
    );
    item.dispatchTask = task.id;
    item.owner = task.metadata.to;
  } catch (e) {
    item.events.push({ at: Date.now(), by: "factory", from: item.place, to: item.place, note: `Couldn't hand it to ${personaId}: ${e instanceof Error ? e.message : e}` });
  }
  touch(item);
}

/** Put the item at a new place: close the old station's task and hand it to the next one. */
async function enter(item: WorkItem, to: ItemPlace, note: string, by: string) {
  const from = item.place;
  const t = item.dispatchTask ? getTask(item.dispatchTask, false) : undefined;
  if (t && isOpenTask(t)) {
    if (by === "user") cancelTask({ kind: "user" }, t.id); // a person moved it: the station stops
    else closeTask(t.id, note || `Moved it to ${placeName(to)}.`);
  }
  item.dispatchTask = undefined;
  item.owner = undefined;
  item.waiting = undefined;
  if (to === "build") item.built = true;
  item.place = to;
  item.events.push({ at: Date.now(), by, from, to, note });
  touch(item);
  await dispatch(item, note);
  if (to === "done") await runLearn(item.teamId, false).catch(() => undefined);
}

export async function createItem(sender: Sender, teamId: string, input: { title?: string; summary?: string; kind?: string }): Promise<WorkItem> {
  if (sender.kind === "external" || sender.kind === "factory") throw new A2AError(ERR.forbidden, "Only the team's agents and the user can add work");
  const team = sender.kind === "session" ? sender.persona.teamId : teamId;
  factoryOf(team);
  const title = input.title?.trim();
  if (!title) throw new A2AError(ERR.invalidParams, "Give the item a title");
  const kind = (input.kind?.trim() || "feature") as WorkKind;
  if (!WORK_KINDS.includes(kind)) throw new A2AError(ERR.invalidParams, `kind must be one of ${WORK_KINDS.join(", ")}`);
  const me = senderKey(sender);
  // An agent that adds work has found it, so it goes straight to Triage. Work a person adds starts at Find.
  const place: ItemPlace = sender.kind === "session" ? "triage" : "find";
  const now = Date.now();
  const item: WorkItem = {
    id: newId("wi"),
    teamId: team,
    title: title.slice(0, 160),
    summary: input.summary?.trim() ?? "",
    kind,
    place,
    passes: 0,
    decisions: [],
    events: [{ at: now, by: me, to: place, note: sender.kind === "session" ? "Found" : "Added by you" }],
    createdBy: me,
    createdAt: now,
    updatedAt: now,
  };
  touch(item);
  await dispatch(item, "");
  return item;
}

export async function moveItem(sender: Sender, id: string, to: ItemPlace, note = "", opts: { hardToUndo?: string } = {}): Promise<{ item: WorkItem; gate?: Gate }> {
  if (sender.kind === "external" || sender.kind === "factory") throw new A2AError(ERR.forbidden, "Only the team's agents and the user can move work");
  const item = visibleItem(sender, id);
  const { cfg } = factoryOf(item.teamId);
  if (!ITEM_PLACES.includes(to)) throw new A2AError(ERR.invalidParams, `Unknown place "${to}". One of: ${ITEM_PLACES.join(", ")}`);
  if (to === item.place) throw new A2AError(ERR.invalidParams, `${item.id} is already at ${placeName(to)}`);
  note = note.trim();
  if (opts.hardToUndo?.trim()) item.hardToUndo = opts.hardToUndo.trim();

  if (sender.kind === "user") {
    if (item.waiting) settleByMove(item, to);
    if (rank(to) >= 0 && rank(to) < rank(item.place)) {
      correct({
        teamId: item.teamId,
        kind: "moved-back",
        itemId: item.id,
        station: item.place,
        persona: cfg.stations[item.place as Station] ?? personaOfKey(item.owner),
        text: `A person moved "${item.title}" back from ${placeName(item.place)} to ${placeName(to)}${note ? `: ${note}` : "."}`,
      });
    }
    await enter(item, to, note || "Moved by you", "user");
    return { item };
  }

  const me = sender.id;
  if (item.waiting) throw new A2AError(ERR.notCancelable, `${item.id} is waiting for a person at gate ${item.waiting}. Wait for the gate's task instead of moving the item.`);
  const mine = stationsOf(cfg, sender.persona.id);
  if (!mine.includes(item.place as Station) && item.owner !== me) {
    throw new A2AError(ERR.forbidden, `${item.id} is at ${placeName(item.place)}, which ${sender.persona.name} doesn't work. Your stations: ${mine.join(", ") || "none"}.`);
  }
  if (!NEXT[item.place].includes(to)) throw new A2AError(ERR.invalidParams, `From ${item.place} an item goes to: ${NEXT[item.place].join(", ")}`);
  if (!note) throw new A2AError(ERR.invalidParams, "Leave a note for the next station: what you did, where it is, and what it needs to know.");

  const from = item.place;
  if (to === "build" && !item.built) return gateMove(item, me, "go", from, to, note);
  if (from === "check" && to === "build") {
    item.passes += 1;
    if (item.passes > cfg.maxPasses) return gateMove(item, me, "churn", from, to, note);
  }
  if (from === "check" && to === "ship") {
    if (!item.review?.trim()) {
      throw new A2AError(ERR.invalidParams, "Write the review page first with submit_review: what changed and why, choices and alternatives, what each check found, what wasn't run.");
    }
    return gateMove(item, me, "ship", from, to, note);
  }
  await enter(item, to, note, me);
  return { item };
}

// ---------- gates ----------

function decisionsText(item: WorkItem) {
  if (!item.decisions.length) return "";
  return ["Choices the factory settled:", ...item.decisions.map((d) => `- ${d.choice} (instead of ${d.alternative})${d.why ? `: ${d.why}` : ""}`)].join("\n");
}

function lineGate(kind: "go" | "ship" | "churn", item: WorkItem, cfg: FactoryConfig, note: string): Pick<Gate, "title" | "question" | "evidence"> {
  if (kind === "go") {
    return {
      title: `Build "${item.title}"?`,
      question: "Is this worth building as specced? Approve to send it to Build, send it back with what to change, or drop it.",
      evidence: [item.summary && `Summary: ${item.summary}`, `From ${placeName(item.place)}: ${note}`, decisionsText(item)].filter(Boolean).join("\n\n"),
    };
  }
  if (kind === "ship") {
    return {
      title: `Ship "${item.title}"?${item.hardToUndo ? ` Hard to undo: ${item.hardToUndo}` : ""}`,
      question: "Check passed and wrote the review page below. Approve to ship it, send it back to Build with what to fix, or drop it.",
      evidence: [item.hardToUndo && `Hard to undo: ${item.hardToUndo}`, item.review, `From Check: ${note}`].filter(Boolean).join("\n\n"),
    };
  }
  return {
    title: `"${item.title}" isn't converging`,
    question: `Check has sent it back ${item.passes} times (the limit is ${cfg.maxPasses}). Approve one more round in Build, send it back to Spec to rescope, or drop it.`,
    evidence: [`Latest from Check: ${note}`, item.review && `Review page so far:\n${item.review}`].filter(Boolean).join("\n\n"),
  };
}

function gateText(g: Gate) {
  return [
    `${GATE_TAG[g.kind]}: ${g.title}`,
    g.question,
    g.recommendation && `Recommendation: ${g.recommendation}`,
    g.options?.length ? `Options: ${g.options.join(" / ")}` : "",
    g.evidence && `\n${g.evidence}`,
    "\nDecide in the Factory view.",
  ]
    .filter(Boolean)
    .join("\n");
}

async function openGate(sender: Sender, teamId: string, g: Omit<Gate, "id" | "teamId" | "status" | "createdAt">, item?: WorkItem): Promise<Gate> {
  const { cfg } = factoryOf(teamId);
  const gate: Gate = { ...g, id: newId("gate"), teamId, status: "open", createdAt: Date.now() };
  if (!needsPerson(gate.kind, cfg.autonomy, item)) {
    Object.assign(gate, { status: "auto", decidedAt: gate.createdAt, decidedBy: "factory", note: `Level ${cfg.autonomy} doesn't stop for a person here.` });
    putGate(gate);
    return gate;
  }
  // The gate travels to the user as an A2A task: it shows under Needs you, and the requester hears back on it.
  const task = await sendMessage(sender, {
    to: "user",
    team: teamId,
    parts: [{ kind: "text", text: gateText(gate) }],
    contextId: item ? contextOf(item) : undefined,
    meta: { gate: gate.id, item: item?.id },
  });
  gate.taskId = task.id;
  putGate(gate);
  return gate;
}

/** A station's move that passes a gate the line keeps: GO before Build, Ship sign-off, Churn. */
async function gateMove(item: WorkItem, by: string, kind: "go" | "ship" | "churn", from: ItemPlace, to: ItemPlace, note: string) {
  const { cfg } = factoryOf(item.teamId);
  const gate = await openGate({ kind: "factory" }, item.teamId, { kind, itemId: item.id, requestedBy: "factory", pending: { from, to, note }, ...lineGate(kind, item, cfg, note) }, item);
  if (gate.status === "auto") {
    await enter(item, to, `${note}\n(${GATE_NAME[kind]} gate settled by the factory at level ${cfg.autonomy}.)`, by);
    return { item, gate };
  }
  // The station's work is done; the item waits for a person.
  if (item.dispatchTask) closeTask(item.dispatchTask, `${note}\nStopped at the ${GATE_NAME[kind]} gate for a person (${gate.id}).`);
  item.dispatchTask = undefined;
  item.owner = undefined;
  item.waiting = gate.id;
  touch(item);
  return { item, gate };
}

/** An agent stops for a person: a hard-to-undo choice, or something only a person has. */
export async function requestGate(
  sender: Sender,
  input: { itemId?: string; kind?: string; title?: string; question?: string; recommendation?: string; options?: string[]; hardToUndo?: string },
): Promise<Gate> {
  if (sender.kind !== "session") throw new A2AError(ERR.forbidden, "Only the team's agents open gates");
  factoryOf(sender.persona.teamId);
  const kind = input.kind as GateKind;
  if (kind !== "undo" && kind !== "blocked") {
    throw new A2AError(ERR.invalidParams, "kind must be undo (a hard-to-undo choice) or blocked (something only a person has). Settle reversible choices yourself and record them with log_decision.");
  }
  const question = input.question?.trim();
  if (!question) throw new A2AError(ERR.invalidParams, "Ask the question: what you need decided, with enough context to decide without opening anything");
  const hardToUndo = input.hardToUndo?.trim();
  if (kind === "undo" && !hardToUndo) {
    throw new A2AError(ERR.invalidParams, "Say what is hard to undo (hard_to_undo): persisted data, a public interface, security behaviour, deleting something, spending money.");
  }
  const item = input.itemId ? visibleItem(sender, input.itemId) : undefined;
  if (item && hardToUndo) item.hardToUndo = hardToUndo;
  const gate = await openGate(
    sender,
    sender.persona.teamId,
    {
      kind,
      itemId: item?.id,
      title: input.title?.trim() || question.split("\n")[0]!.slice(0, 120),
      question,
      recommendation: input.recommendation?.trim() || undefined,
      options: input.options?.map((o) => String(o).trim()).filter(Boolean),
      evidence: hardToUndo ? `Hard to undo: ${hardToUndo}` : undefined,
      requestedBy: sender.id,
    },
    item,
  );
  if (item) {
    if (gate.status === "open") item.waiting = gate.id;
    touch(item);
  }
  return gate;
}

const VERDICTS: Record<GateKind, GateVerdict[]> = {
  go: ["approve", "send-back", "drop"],
  ship: ["approve", "send-back", "drop"],
  churn: ["approve", "send-back", "drop"],
  undo: ["approve", "send-back", "answer"],
  blocked: ["answer", "approve", "send-back"],
  learn: ["approve", "send-back"],
};
const STATUS: Record<GateVerdict, GateStatus> = { approve: "approved", "send-back": "sent-back", answer: "answered", drop: "dropped" };

function verdictText(g: Gate) {
  const note = g.note ? `: ${g.note}` : ".";
  if (g.status === "approved") return `Approved${note}${g.kind === "undo" ? " Go ahead with your recommendation unless the note says otherwise." : ""}`;
  if (g.status === "sent-back") return `Sent back${note}`;
  if (g.status === "answered") return `Answer${note}`;
  return `Dropped${note}`;
}

/** Tell whoever opened the gate how it went, on the gate's task. */
function answerGateTask(g: Gate) {
  const t = g.taskId ? getTask(g.taskId, false) : undefined;
  if (t && isOpenTask(t)) updateTask({ kind: "user" }, t.id, "completed", verdictText(g));
}

/** Whose work a sent-back gate corrects: the agent that asked, or the persona at the station that moved it. */
function responsible(g: Gate, cfg?: FactoryConfig) {
  if (g.requestedBy !== "factory") return personaOfKey(g.requestedBy);
  return g.pending ? cfg?.stations[g.pending.from as Station] : undefined;
}

/** Where a sent-back item goes: GO back to whoever specced it, Ship back to Build, Churn back to Spec to rescope. */
function sendBackTo(g: Gate): ItemPlace {
  if (g.kind === "go") return g.pending?.from ?? "spec";
  if (g.kind === "ship") return "build";
  return "spec";
}

export async function decideGate(id: string, verdict: GateVerdict, note = ""): Promise<Gate> {
  const gate = getGate(id);
  if (!gate) throw new A2AError(ERR.taskNotFound, `Gate ${id} not found`);
  if (gate.status !== "open") throw new A2AError(ERR.notCancelable, `This gate is already ${gate.status}`);
  if (!VERDICTS[gate.kind].includes(verdict)) throw new A2AError(ERR.invalidParams, `A ${GATE_NAME[gate.kind]} gate takes: ${VERDICTS[gate.kind].join(", ")}`);
  note = note.trim();
  if (verdict === "answer" && !note) throw new A2AError(ERR.invalidParams, "Write your answer");
  if (verdict === "send-back" && !note) throw new A2AError(ERR.invalidParams, "Say what to change, so the station can act on it");
  const team = getTeam(gate.teamId);
  Object.assign(gate, { status: STATUS[verdict], decidedAt: Date.now(), decidedBy: "user", note: note || undefined });
  putGate(gate);
  answerGateTask(gate);

  const item = gate.itemId ? getItem(gate.itemId) : undefined;
  if (verdict === "send-back" && gate.kind !== "churn") {
    correct({
      teamId: gate.teamId,
      kind: "sent-back",
      gateId: gate.id,
      itemId: item?.id,
      persona: responsible(gate, team?.factory),
      station: gate.pending?.from ?? item?.place,
      text: `Sent back at the ${GATE_NAME[gate.kind]} gate, "${gate.title}": ${note}`,
    });
  }
  if (gate.kind === "learn" && gate.rule && verdict === "approve") {
    const p = getPersona(gate.teamId, gate.rule.persona);
    if (p && !p.rules.includes(gate.rule.text)) {
      savePersona({ ...p, rules: [...p.rules, gate.rule.text] });
      emit({ type: "personas", personas: listPersonas() });
    }
  }
  if (item && item.waiting === gate.id) {
    item.waiting = undefined;
    if (!gate.pending) touch(item);
    else if (verdict === "approve") await enter(item, gate.pending.to, [gate.pending.note, note && `From the person who approved it: ${note}`].filter(Boolean).join("\n"), "user");
    else if (verdict === "drop") await enter(item, "dropped", note || "Dropped at the gate.", "user");
    else await enter(item, sendBackTo(gate), `Sent back at the ${GATE_NAME[gate.kind]} gate: ${note}`, "user");
  }
  return gate;
}

/** A person moved an item that was waiting at a gate: the move is their decision. */
function settleByMove(item: WorkItem, to: ItemPlace) {
  const gate = getGate(item.waiting!);
  item.waiting = undefined;
  if (!gate || gate.status !== "open") return;
  const status: GateStatus = gate.pending?.to === to ? "approved" : to === "dropped" ? "dropped" : "sent-back";
  Object.assign(gate, { status, decidedAt: Date.now(), decidedBy: "user", note: `A person moved the item to ${placeName(to)}.` });
  putGate(gate);
  answerGateTask(gate);
}

/** The person's verdict on a gate afterwards. "Not worth it" teaches the factory to settle such choices itself. */
export function rateGate(id: string, worthIt: boolean): Gate {
  const gate = getGate(id);
  if (!gate) throw new A2AError(ERR.taskNotFound, `Gate ${id} not found`);
  if (gate.status === "open" || gate.status === "auto") throw new A2AError(ERR.invalidParams, "Rate a gate after you've decided it");
  if (gate.worthIt === worthIt) return gate;
  gate.worthIt = worthIt;
  putGate(gate);
  if (!worthIt) {
    correct({
      teamId: gate.teamId,
      kind: "not-worth-asking",
      gateId: gate.id,
      itemId: gate.itemId,
      persona: responsible(gate, getTeam(gate.teamId)?.factory),
      text: `"${gate.title}" stopped for a person but wasn't worth their attention. Settle choices like this and record them with log_decision.`,
    });
  }
  return gate;
}

// ---------- decisions and the review page ----------

export function logDecision(sender: Sender, itemId: string, input: { choice?: string; alternative?: string; why?: string }): WorkItem {
  if (sender.kind !== "session") throw new A2AError(ERR.forbidden, "Only the team's agents log decisions");
  const item = visibleItem(sender, itemId);
  const choice = input.choice?.trim();
  const alternative = input.alternative?.trim();
  if (!choice || !alternative) throw new A2AError(ERR.invalidParams, "Give the choice you made and the alternative you didn't take");
  item.decisions.push({ id: newId("dec"), at: Date.now(), by: sender.id, station: item.place, choice, alternative, why: input.why?.trim() ?? "" });
  touch(item);
  return item;
}

/** A person overrules a settled choice; the station working the item hears about it. */
export async function overruleDecision(itemId: string, decisionId: string, note: string, shouldHaveAsked = false): Promise<WorkItem> {
  const item = getItem(itemId);
  if (!item) throw new A2AError(ERR.taskNotFound, `Work item ${itemId} not found`);
  const d = item.decisions.find((x) => x.id === decisionId);
  if (!d) throw new A2AError(ERR.taskNotFound, `Decision ${decisionId} not found`);
  if (d.overruled) throw new A2AError(ERR.notCancelable, "That decision is already overruled");
  note = note.trim();
  if (!note) throw new A2AError(ERR.invalidParams, "Say what it should be instead");
  d.overruled = { at: Date.now(), note };
  touch(item);
  correct({
    teamId: item.teamId,
    kind: shouldHaveAsked ? "should-have-asked" : "overruled",
    itemId: item.id,
    persona: personaOfKey(d.by),
    station: d.station,
    text: `${shouldHaveAsked ? "Should have asked a person before choosing" : "Overruled"} "${d.choice}" (over "${d.alternative}"): ${note}`,
  });
  const t = item.dispatchTask ? getTask(item.dispatchTask, false) : undefined;
  if (t && isOpenTask(t)) {
    await sendMessage({ kind: "user" }, { taskId: t.id, parts: [{ kind: "text", text: `A person overruled a choice on ${item.id}: "${d.choice}". Instead: ${note}. Change the work to match.` }] });
  }
  return item;
}

export function submitReview(sender: Sender, itemId: string, review: string): WorkItem {
  if (sender.kind !== "session") throw new A2AError(ERR.forbidden, "Only the team's agents write review pages");
  const item = visibleItem(sender, itemId);
  if (!review?.trim()) throw new A2AError(ERR.invalidParams, "The review page is empty");
  item.review = review.trim();
  touch(item);
  return item;
}

export function agentItems(sender: Extract<Sender, { kind: "session" }>, place?: string) {
  factoryOf(sender.persona.teamId);
  const items = listItems(sender.persona.teamId);
  return place ? items.filter((i) => i.place === place) : items.filter((i) => i.place !== "done" && i.place !== "dropped");
}

export function agentItem(sender: Sender, id: string) {
  const item = visibleItem(sender, id);
  return { item, gates: listGates(item.teamId).filter((g) => g.itemId === item.id) };
}

/** A person re-hands an item to its station, e.g. after the agent working it stopped. */
export async function redispatch(id: string) {
  const item = getItem(id);
  if (!item) throw new A2AError(ERR.taskNotFound, `Work item ${id} not found`);
  if (item.waiting) throw new A2AError(ERR.invalidParams, "It's waiting at a gate. Decide the gate instead.");
  const t = item.dispatchTask ? getTask(item.dispatchTask, false) : undefined;
  if (t && isOpenTask(t)) throw new A2AError(ERR.invalidParams, "Its station is still working on it");
  item.dispatchTask = undefined;
  item.owner = undefined;
  await dispatch(item, "Handed back to this station by a person.");
  return item;
}

// ---------- learn ----------

function mustWorkLearn(sender: Sender) {
  if (sender.kind !== "session") throw new A2AError(ERR.forbidden, "Only the team's agents work Learn");
  const { cfg } = factoryOf(sender.persona.teamId);
  if (cfg.stations.learn !== sender.persona.id) throw new A2AError(ERR.forbidden, `${sender.persona.name} doesn't work the Learn station`);
  return sender;
}

/** Corrections people made since the last round. Reading them marks them read, like an inbox. */
export function takeCorrections(sender: Sender): Correction[] {
  const me = mustWorkLearn(sender);
  const fresh = listCorrections(me.persona.teamId).filter((c) => !c.consumedAt);
  const now = Date.now();
  for (const c of fresh) {
    c.consumedAt = now;
    saveCorrection(c);
    emit({ type: "correction", correction: c });
  }
  return fresh;
}

export async function proposeRule(sender: Sender, input: { persona?: string; rule?: string; why?: string; corrections?: string[] }): Promise<Gate> {
  const me = mustWorkLearn(sender);
  const team = me.persona.teamId;
  const persona = input.persona ? getPersona(team, input.persona.trim()) : undefined;
  if (!persona) throw new A2AError(ERR.invalidParams, `No persona "${input.persona ?? ""}" on this team`);
  const rule = input.rule?.trim();
  if (!rule) throw new A2AError(ERR.invalidParams, "Write the rule: one short sentence, in the imperative");
  if (rule.length > 300) throw new A2AError(ERR.invalidParams, "Keep the rule under 300 characters");
  const known = new Map(listCorrections(team).map((c) => [c.id, c]));
  const ids = (input.corrections ?? []).filter((c) => known.has(c));
  return openGate(me, team, {
    kind: "learn",
    title: `New rule for ${persona.name}`,
    question: `Add this rule to ${persona.name}? It applies to sessions started after you approve.\n"${rule}"`,
    recommendation: input.why?.trim() || undefined,
    evidence: ids.length ? ["From these corrections:", ...ids.map((c) => `- ${known.get(c)!.text}`)].join("\n") : undefined,
    requestedBy: me.id,
    rule: { persona: persona.id, text: rule, why: input.why?.trim() ?? "", corrections: ids },
  });
}

/** Start a Learn round when there are corrections to learn from and none is running. */
export async function runLearn(teamId: string, force: boolean): Promise<A2ATask | undefined> {
  const { cfg } = factoryOf(teamId);
  const fail = (msg: string) => {
    if (force) throw new A2AError(ERR.invalidParams, msg);
    return undefined;
  };
  const learner = cfg.stations.learn;
  if (!learner || !getPersona(teamId, learner)) return fail("No persona works the Learn station. Pick one in the team's settings.");
  const fresh = listCorrections(teamId).filter((c) => !c.consumedAt).length;
  if (!fresh) return fail("No new corrections to learn from");
  const running = listTasks(1000, teamId).some((t) => isOpenTask(t) && t.metadata.from === "factory" && !t.metadata.item && t.metadata.toPersona === learner);
  if (running) return fail("A Learn round is already running");
  return sendMessage(
    { kind: "factory" },
    {
      to: learner,
      team: teamId,
      contextId: `ctx_learn_${teamId}`,
      parts: [
        {
          kind: "text",
          text: [
            `Learn: ${fresh} correction${fresh > 1 ? "s" : ""} from people since the last round`,
            "Call list_corrections to read them. Where a pattern deserves a rule, call propose_rule with the persona, one short rule in the imperative, why, and the correction ids behind it. A person approves each rule before it is added. Skip one-offs.",
            "Then complete this task with update_task: what you proposed and what you skipped.",
          ].join("\n"),
        },
      ],
    },
  );
}
