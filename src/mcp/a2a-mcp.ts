#!/usr/bin/env bun
// Stdio MCP server that gives a coding agent (Claude Code, Codex, OpenCode) its A2A tools.
// Each agent session runs its own copy, identified to the portal by a per-session bearer token.
import type { A2AMessage, A2ATask, FactoryConfig, Gate, Persona, Station, WorkItem } from "../shared/types";
import { textOf } from "../shared/types";

const argv = process.argv.slice(2);
const arg = (name: string, env: string) => {
  const i = argv.indexOf(`--${name}`);
  return (i >= 0 ? argv[i + 1] : undefined) ?? process.env[env] ?? "";
};
const URL_BASE = arg("url", "AOS_PORTAL_URL") || "http://localhost:4777";
const SESSION = arg("session", "AOS_SESSION_ID");
const TOKEN = arg("token", "AOS_TOKEN");

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${URL_BASE}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...init.headers },
  });
  const body = (await res.json()) as any;
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body as T;
}

let rpcId = 0;
async function a2a<T>(agent: string | null, method: string, params: unknown): Promise<T> {
  const body = await call<any>(agent ? `/a2a/${encodeURIComponent(agent)}` : "/a2a", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  if (body.error) throw new Error(body.error.message);
  return body.result as T;
}

// ---------- formatting ----------

function fmtTask(t: A2ATask, withHistory = false) {
  const lines = [
    `${t.id} [${t.status.state}] "${t.metadata.title}"`,
    `  from ${t.metadata.from} to ${t.metadata.to} · context ${t.contextId}`,
  ];
  if (t.status.message) lines.push(`  latest: ${textOf(t.status.message.parts)}`);
  for (const a of t.artifacts ?? []) lines.push(`  artifact ${a.name ?? a.artifactId}:\n${indent(textOf(a.parts))}`);
  if (withHistory && t.history?.length) {
    lines.push("  history:");
    for (const m of t.history) lines.push(`  - ${m.metadata?.from} → ${m.metadata?.to}:\n${indent(textOf(m.parts), 6)}`);
  }
  return lines.join("\n");
}
const indent = (s: string, n = 4) =>
  s
    .split("\n")
    .map((l) => " ".repeat(n) + l)
    .join("\n");

function fmtItem(i: WorkItem, gates: Gate[] = [], full = false) {
  const facts = [
    i.kind,
    i.owner && `owner ${i.owner}`,
    i.passes && `sent back by Check ${i.passes}x`,
    i.waiting && `WAITING for a person at gate ${i.waiting}`,
    i.hardToUndo && `hard to undo: ${i.hardToUndo}`,
  ].filter(Boolean);
  const lines = [`${i.id} [${i.place}] "${i.title}" (${facts.join(" · ")})`];
  if (!full) return lines.join("\n");
  if (i.summary) lines.push(`  summary:\n${indent(i.summary, 4)}`);
  if (i.decisions.length) {
    lines.push("  decisions settled:");
    for (const d of i.decisions) {
      lines.push(`  - [${d.station}] ${d.choice} (instead of ${d.alternative})${d.why ? `: ${d.why}` : ""} by ${d.by}${d.overruled ? `\n    OVERRULED by a person: ${d.overruled.note}` : ""}`);
    }
  }
  if (gates.length) {
    lines.push("  gates:");
    for (const g of gates) lines.push(`  - ${g.id} ${g.kind} [${g.status}] ${g.title}${g.note ? `: ${g.note}` : ""}`);
  }
  if (i.review) lines.push(`  review page:\n${indent(i.review, 4)}`);
  lines.push("  history:");
  for (const e of i.events) lines.push(`  - ${e.from ? `${e.from} → ` : ""}${e.to} by ${e.by}${e.note ? `:\n${indent(e.note, 6)}` : ""}`);
  return lines.join("\n");
}

// ---------- tools ----------

type Me = { persona: Persona; factory: FactoryConfig | null; stations: Station[] };

type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  when?: (me: Me) => boolean;
  run: (args: any) => Promise<string>;
};

const inFactory = (me: Me) => !!me.factory;
const worksLearn = (me: Me) => me.stations.includes("learn");
const PLACES = ["find", "triage", "spec", "build", "check", "ship", "watch", "done", "dropped"];

const str = (description: string) => ({ type: "string", description });

const TOOLS: Tool[] = [
  {
    name: "list_agents",
    description: "List the team: every persona, whether you may contact it, and its running sessions with their activity and open task count.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      const dir = await call<any[]>("/api/agent/directory");
      return dir
        .map((p) => {
          const sessions = p.sessions.length
            ? p.sessions.map((s: any) => `${s.id} (${s.activity}, ${s.openTasks} open)`).join(", ")
            : "none running (a message will start one)";
          return `${p.id}: ${p.name}, ${p.title} [${p.runtime}]${p.yourRole ? " (your role)" : ""}${p.canContact ? "" : " (you may not contact)"}\n  ${p.description}\n  sessions: ${sessions}`;
        })
        .join("\n");
    },
  },
  {
    name: "send_message",
    description:
      "Send an A2A message. Without task_id it opens a new task with `to` (a persona id such as \"sde\", a session id such as \"sde-2\", or \"user\"); messaging a persona starts a session for it when none is running. With task_id it adds a follow-up message to that existing task (answer a question, add detail, push back). Returns the task id; use wait_for_task to wait for the result.",
    inputSchema: {
      type: "object",
      properties: {
        to: str("Persona id, session id, or \"user\". Not needed with task_id."),
        message: str("What you need, with enough context to act on without asking. Mention file paths."),
        task_id: str("Existing task to continue."),
        context_id: str("Group this task with an existing context (project). Defaults to the context you are working in."),
        new_session: { type: "boolean", description: "Start a fresh session of the persona for this task (parallel work). Needs spawn permission." },
      },
      required: ["message"],
    },
    async run(a) {
      if (!a.to && !a.task_id) throw new Error("Give `to` for a new task, or `task_id` to continue one.");
      const message: Partial<A2AMessage> = {
        kind: "message",
        messageId: crypto.randomUUID(),
        role: "user",
        parts: [{ kind: "text", text: a.message }],
        taskId: a.task_id,
        contextId: a.context_id,
      };
      const t = await a2a<A2ATask>(a.task_id ? null : a.to, "message/send", { message, metadata: { newSession: !!a.new_session } });
      return `${a.task_id ? "Follow-up sent on" : "Opened"} task ${t.id} with ${t.metadata.to} (state: ${t.status.state}, context ${t.contextId}).`;
    },
  },
  {
    name: "check_inbox",
    description: "Read your unread A2A messages: new tasks for you, questions, replies and results for tasks you opened. Opening a new task marks it working.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      const { messages, tasks } = await call<{ messages: A2AMessage[]; tasks: A2ATask[] }>("/api/agent/inbox", { method: "POST" });
      if (!messages.length) return "Inbox is empty. Wait for the next [A2A] notice.";
      const byTask = new Map(tasks.map((t) => [t.id, t]));
      const out = messages.map((m) => {
        const t = m.taskId ? byTask.get(m.taskId) : undefined;
        const mine = t?.metadata.to === SESSION;
        const head = t
          ? `${mine ? "TASK FOR YOU" : "REPLY ON YOUR TASK"} ${t.id} [${t.status.state}] "${t.metadata.title}" (context ${t.contextId})`
          : "MESSAGE";
        return `${head}\nfrom ${m.metadata?.from}:\n${indent(textOf(m.parts))}${mine ? `\n→ When done: update_task task_id=${t!.id}` : ""}`;
      });
      return out.join("\n\n");
    },
  },
  {
    name: "update_task",
    description:
      "Report on a task assigned to you. state=working for a progress note, input-required to ask the requester a question, completed with the result (what you did, files, how to verify), failed or rejected with the reason. The requester is notified.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: str("Task id"),
        state: { type: "string", enum: ["working", "input-required", "completed", "failed", "rejected"] },
        message: str("Progress note, question, result or reason."),
        artifact_name: str("Optional name for the result artifact when completing, e.g. \"api-contract\"."),
      },
      required: ["task_id", "state", "message"],
    },
    async run(a) {
      const t = await call<A2ATask>(`/api/agent/tasks/${a.task_id}/status`, {
        method: "POST",
        body: JSON.stringify({ state: a.state, message: a.message, artifactName: a.artifact_name }),
      });
      return `Task ${t.id} is now ${t.status.state}. ${t.metadata.from} has been notified.`;
    },
  },
  {
    name: "get_task",
    description: "Get a task's state, artifacts and full message history.",
    inputSchema: { type: "object", properties: { task_id: str("Task id") }, required: ["task_id"] },
    async run(a) {
      return fmtTask(await a2a<A2ATask>(null, "tasks/get", { id: a.task_id }), true);
    },
  },
  {
    name: "wait_for_task",
    description:
      "Block until a task you opened is completed, failed, canceled or needs your input, or until the timeout. Use this instead of polling. If it times out, the task is still running; do other work or wait again.",
    inputSchema: {
      type: "object",
      properties: { task_id: str("Task id"), timeout_seconds: { type: "number", description: "Default 300, max 840." } },
      required: ["task_id"],
    },
    async run(a) {
      const t = await call<A2ATask>(`/api/agent/tasks/${a.task_id}/wait?timeout=${a.timeout_seconds ?? 300}`);
      const settled = ["completed", "failed", "canceled", "rejected", "input-required"].includes(t.status.state);
      return `${settled ? "" : "Still running after the timeout.\n"}${fmtTask(t, true)}`;
    },
  },
  {
    name: "cancel_task",
    description: "Cancel a task you opened. The assignee is told to stop.",
    inputSchema: { type: "object", properties: { task_id: str("Task id") }, required: ["task_id"] },
    async run(a) {
      const t = await a2a<A2ATask>(null, "tasks/cancel", { id: a.task_id });
      return `Task ${t.id} is ${t.status.state}.`;
    },
  },
  {
    name: "list_tasks",
    description: "List tasks. scope=mine (default): tasks you opened or own. scope=all (orchestrator only): every open task on the team.",
    inputSchema: { type: "object", properties: { scope: { type: "string", enum: ["mine", "all"] } } },
    async run(a) {
      const tasks = await call<A2ATask[]>(`/api/agent/tasks?scope=${a.scope ?? "mine"}`);
      return tasks.length ? tasks.map((t) => fmtTask(t)).join("\n") : "No tasks.";
    },
  },
  {
    name: "spawn_agent",
    description: "Start a new session of a persona (e.g. a second sde for parallel work). Returns its session id; address tasks to that id.",
    inputSchema: { type: "object", properties: { persona: str("Persona id") }, required: ["persona"] },
    when: (me) => me.persona.canSpawn,
    async run(a) {
      const s = await call<any>("/api/agent/spawn", { method: "POST", body: JSON.stringify({ persona: a.persona }) });
      return `Started session ${s.id} (${s.runtime}). Send it work with send_message to="${s.id}".`;
    },
  },
  {
    name: "stop_agent",
    description: "Stop a session that is no longer needed. Its unfinished tasks are marked failed.",
    inputSchema: { type: "object", properties: { session_id: str("Session id") }, required: ["session_id"] },
    when: (me) => me.persona.canSpawn,
    async run(a) {
      const r = await call<{ stopped: boolean }>("/api/agent/stop", { method: "POST", body: JSON.stringify({ session: a.session_id }) });
      return r.stopped ? `Stopping ${a.session_id}.` : `${a.session_id} was not running.`;
    },
  },

  // ----- software factory -----
  {
    name: "create_item",
    description: "Put new work on the factory board. It goes straight to Triage. One item = one change that can ship on its own.",
    inputSchema: {
      type: "object",
      properties: {
        title: str("Short, concrete title, e.g. \"CSV export on the orders page\"."),
        summary: str("What and why, in the requester's words where you have them, with hints at how to tell it works."),
        kind: { type: "string", enum: ["feature", "bug", "chore", "follow-up"] },
      },
      required: ["title", "summary"],
    },
    when: inFactory,
    async run(a) {
      const i = await call<WorkItem>("/api/agent/items", { method: "POST", body: JSON.stringify({ title: a.title, summary: a.summary, kind: a.kind }) });
      return `Created ${i.id} at ${i.place}: "${i.title}".`;
    },
  },
  {
    name: "list_items",
    description: "List the factory board: open work items with their place, owner and whether they wait on a person. Filter by place to see one station, or done/dropped.",
    inputSchema: { type: "object", properties: { place: { type: "string", enum: PLACES } } },
    when: inFactory,
    async run(a) {
      const items = await call<WorkItem[]>(`/api/agent/items${a.place ? `?place=${a.place}` : ""}`);
      return items.length ? items.map((i) => fmtItem(i)).join("\n") : "No items.";
    },
  },
  {
    name: "get_item",
    description: "Everything on a work item: summary, settled decisions (and any a person overruled), gates, the review page and the full history of notes between stations.",
    inputSchema: { type: "object", properties: { item_id: str("Work item id, e.g. wi_ab12cd34ef") }, required: ["item_id"] },
    when: inFactory,
    async run(a) {
      const { item, gates } = await call<{ item: WorkItem; gates: Gate[] }>(`/api/agent/items/${a.item_id}`);
      return fmtItem(item, gates, true);
    },
  },
  {
    name: "move_item",
    description:
      "Finish your station's work on an item and send it on. The portal hands it to the next station and closes your task. Moving into Build passes the GO gate and Check → Ship passes the Ship gate; whether a person must approve depends on the autonomy level. Check → Build counts a failed pass.",
    inputSchema: {
      type: "object",
      properties: {
        item_id: str("Work item id"),
        to: { type: "string", enum: PLACES.filter((p) => p !== "find"), description: "Where it goes next. Your task message lists the allowed places." },
        note: str("For the next station: what you did, where it is (files, branch, worktree), how to verify, what it needs to know."),
        hard_to_undo: str("If anything about this change is hard to undo (persisted data, a public interface, security behaviour), say what. It makes the Ship gate stop for a person."),
      },
      required: ["item_id", "to", "note"],
    },
    when: inFactory,
    async run(a) {
      const { item, gate } = await call<{ item: WorkItem; gate?: Gate }>(`/api/agent/items/${a.item_id}/move`, {
        method: "POST",
        body: JSON.stringify({ to: a.to, note: a.note, hardToUndo: a.hard_to_undo }),
      });
      if (gate?.status === "open") return `${item.id} stopped at the ${gate.kind} gate (${gate.id}) for a person. Your part is done; the item moves on when they decide.`;
      return `${item.id} is now at ${item.place}${gate ? ` (the ${gate.kind} gate was settled by the factory)` : ""}.${item.owner ? ` ${item.owner} has it.` : ""}`;
    },
  },
  {
    name: "log_decision",
    description: "Record a choice you settled yourself because a later change could undo it: the choice, the alternative you didn't take, and why. It shows on the item and the review page; a person may overrule it.",
    inputSchema: {
      type: "object",
      properties: { item_id: str("Work item id"), choice: str("What you chose"), alternative: str("The main alternative you didn't take"), why: str("Why, in a sentence") },
      required: ["item_id", "choice", "alternative"],
    },
    when: inFactory,
    async run(a) {
      await call(`/api/agent/items/${a.item_id}/decisions`, { method: "POST", body: JSON.stringify({ choice: a.choice, alternative: a.alternative, why: a.why }) });
      return `Logged on ${a.item_id}: ${a.choice} (instead of ${a.alternative}).`;
    },
  },
  {
    name: "submit_review",
    description:
      "Write (or rewrite) the item's review page, the verifiable output a person reads at the Ship gate: what changed and why; choices and alternatives; each check, its command and result; what was not run and why. Required before Check can move an item to Ship.",
    inputSchema: { type: "object", properties: { item_id: str("Work item id"), review: str("The review page, in Markdown.") }, required: ["item_id", "review"] },
    when: inFactory,
    async run(a) {
      await call(`/api/agent/items/${a.item_id}/review`, { method: "POST", body: JSON.stringify({ review: a.review }) });
      return `Review page saved on ${a.item_id}.`;
    },
  },
  {
    name: "request_gate",
    description:
      "Stop for a person. Only two reasons qualify: kind=undo for a choice that is hard to undo (persisted data or a schema, a public interface, security behaviour, deleting something, spending money), or kind=blocked for something only a person has (credentials, access, a call that is truly theirs). Reversible choices: settle them and log_decision instead. Returns a task id: wait_for_task on it for the answer.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["undo", "blocked"] },
        question: str("What you need decided, with enough context to decide without opening anything else."),
        item_id: str("The work item this is about, if any."),
        title: str("Short headline for the person's queue."),
        recommendation: str("What you'd do and why."),
        options: { type: "array", items: { type: "string" }, description: "The choices, if it is a choice." },
        hard_to_undo: str("For kind=undo: what exactly is hard to undo."),
      },
      required: ["kind", "question"],
    },
    when: inFactory,
    async run(a) {
      const g = await call<Gate>("/api/agent/gates", {
        method: "POST",
        body: JSON.stringify({ kind: a.kind, question: a.question, itemId: a.item_id, title: a.title, recommendation: a.recommendation, options: a.options, hardToUndo: a.hard_to_undo }),
      });
      return g.status === "open" ? `Gate ${g.id} is with a person. Wait for the answer with wait_for_task task_id=${g.taskId}.` : `Gate ${g.id} was settled by the factory: ${g.note ?? g.status}.`;
    },
  },
  {
    name: "list_corrections",
    description: "Learn station: read the corrections people made since the last round (sent back at a gate, overruled a decision, said a gate wasn't worth asking, moved an item back). Reading them marks them read.",
    inputSchema: { type: "object", properties: {} },
    when: worksLearn,
    async run() {
      const list = await call<{ id: string; kind: string; persona?: string; station?: string; text: string }[]>("/api/agent/corrections", { method: "POST" });
      return list.length ? list.map((c) => `${c.id} [${c.kind}]${c.persona ? ` persona ${c.persona}` : ""}${c.station ? ` at ${c.station}` : ""}: ${c.text}`).join("\n") : "No new corrections.";
    },
  },
  {
    name: "propose_rule",
    description: "Learn station: propose one rule for a persona, drawn from corrections. A person approves it before it is added to that persona's rules.",
    inputSchema: {
      type: "object",
      properties: {
        persona: str("Persona id the rule is for"),
        rule: str("One short sentence, in the imperative"),
        why: str("The pattern behind it"),
        correction_ids: { type: "array", items: { type: "string" }, description: "Corrections this comes from" },
      },
      required: ["persona", "rule", "why"],
    },
    when: worksLearn,
    async run(a) {
      const g = await call<Gate>("/api/agent/rules", { method: "POST", body: JSON.stringify({ persona: a.persona, rule: a.rule, why: a.why, corrections: a.correction_ids }) });
      return `Proposed as gate ${g.id}; a person will approve or send it back (task ${g.taskId}).`;
    },
  },
];

// ---------- MCP stdio protocol ----------

let me: Me | null = null;
async function whoAmI() {
  if (!me) me = await call<Me>("/api/agent/me").catch(() => null);
  return me;
}

const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");

async function handle(msg: any) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notification
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "agentic-os-a2a", version: "1.0.0" },
        instructions: `A2A tools for session ${SESSION}. When a line starting with [A2A] appears, call check_inbox.`,
      });
    case "ping":
      return reply({});
    case "tools/list": {
      const m = await whoAmI();
      return reply({
        tools: TOOLS.filter((t) => !t.when || (m && t.when(m))).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    }
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool ${params?.name}` } });
      try {
        const text = await tool.run(params.arguments ?? {});
        return reply({ content: [{ type: "text", text }] });
      } catch (e) {
        return reply({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }], isError: true });
      }
    }
    default:
      return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method ${method} not found` } });
  }
}

for await (const line of console) {
  if (!line.trim()) continue;
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    continue;
  }
  // Handle concurrently: wait_for_task may block for minutes.
  handle(msg).catch((e) => send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(e) } }));
}
