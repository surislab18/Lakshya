import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const PORT = 4797;
const BASE = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(`${tmpdir()}/aos-factory-`);
let server: Bun.Subprocess;

beforeAll(async () => {
  server = Bun.spawn(["bun", "src/server/index.ts"], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      AOS_PORT: String(PORT),
      AOS_DATA_DIR: `${dir}/data`,
      AOS_WORKSPACE: `${dir}/ws`,
      AOS_CLAUDE_BIN: `${import.meta.dir}/fake-agent.sh`,
      AOS_SWEEP_MS: "300",
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${BASE}/api/state`).then((r) => r.ok, () => false)) return;
    await Bun.sleep(100);
  }
  throw new Error("server did not start");
});

afterAll(() => {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
});

// ---------- helpers ----------

type Res = { status: number; body: any };
const api = async (path: string, method = "GET", body?: unknown, token?: string): Promise<Res> => {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
/** Call and require a 2xx, returning the body. */
const ok = async (path: string, method = "GET", body?: unknown, token?: string) => {
  const r = await api(path, method, body, token);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const tokenOf = async (sessionId: string): Promise<string> => {
  for (let i = 0; i < 50; i++) {
    const row = new Database(`${dir}/data/agentic-os.sqlite`, { readonly: true })
      .query<{ token: string }, [string]>("SELECT token FROM sessions WHERE id = ?")
      .get(sessionId);
    if (row) return row.token;
    await Bun.sleep(100);
  }
  throw new Error(`no session ${sessionId}`);
};

let n = 0;
async function newTeam(template?: "factory") {
  const t = await ok("/api/teams", "POST", { name: `Fx ${++n} ${template ?? "eng"}`, ...(template ? { template } : {}) });
  return t.id as string;
}
const newFactoryTeam = async (patch?: object) => {
  const id = await newTeam("factory");
  if (patch) await ok(`/api/teams/${id}`, "PUT", { factory: patch });
  return id;
};

const state = () => ok("/api/state");
const itemOf = async (id: string) => (await state()).items.find((i: any) => i.id === id);
const gateOf = async (id: string) => (await state()).gates.find((g: any) => g.id === id);
const correctionsOf = async (team: string) => (await state()).corrections.filter((c: any) => c.teamId === team);
const taskOf = (id: string) => ok(`/api/tasks/${id}`);

/** The token of a running session of the persona; starts one if none runs. */
async function agentToken(teamId: string, personaId: string): Promise<string> {
  const s = (await state()).sessions.find((x: any) => x.teamId === teamId && x.personaId === personaId && x.activity !== "exited");
  if (s) return tokenOf(s.id);
  const started = await ok("/api/sessions", "POST", { personaId, team: teamId });
  return tokenOf(started.id);
}
/** The token of the session working the item right now. */
async function ownerToken(itemId: string) {
  const item = await itemOf(itemId);
  expect(item.owner).toBeTruthy();
  return tokenOf(item.owner);
}

const addItem = (team: string, title = "Add dark mode") => ok(`/api/teams/${team}/items`, "POST", { title, summary: "Users want it" });
/** Move as the session currently working the item. */
const agentMove = async (itemId: string, to: string, note = "done", extra: object = {}) =>
  api(`/api/agent/items/${itemId}/move`, "POST", { to, note, ...extra }, await ownerToken(itemId));

/** Walk an item along the line as its stations would, approving a GO gate if one opens. */
async function walk(itemId: string, ...places: string[]) {
  for (const to of places) {
    const r = await agentMove(itemId, to);
    expect(r.status).toBe(200);
    if (r.body.gate?.status === "open") await ok(`/api/gates/${r.body.gate.id}/decide`, "POST", { verdict: "approve" });
  }
  return itemOf(itemId);
}
/** A new item, advanced to the given place (find -> triage -> spec -> build -> check). */
async function itemAt(team: string, place: "find" | "triage" | "spec" | "build" | "check") {
  const item = await addItem(team);
  const route = ["triage", "spec", "build", "check"];
  return walk(item.id, ...route.slice(0, route.indexOf(place) + 1).filter(() => place !== "find"));
}

// ---------- tests ----------

test("1. a factory team starts with the factory config and its eight personas", async () => {
  const team = await ok("/api/teams", "POST", { name: "Factory One", template: "factory" });
  expect(team.factory).toEqual({
    autonomy: 4,
    maxPasses: 3,
    stations: { find: "scout", triage: "triager", spec: "spec-writer", build: "builder", check: "checker", ship: "shipper", watch: "watcher", learn: "learner" },
  });
  const personas = await ok(`/api/teams/${team.id}/personas`);
  expect(personas.map((p: any) => p.id).sort()).toEqual(["builder", "checker", "learner", "scout", "shipper", "spec-writer", "triager", "watcher"]);
  expect(personas.filter((p: any) => p.entry).map((p: any) => p.id)).toEqual(["scout"]);
});

test("2. turning the factory on, off, and validating its config", async () => {
  const id = await newTeam();
  expect((await ok(`/api/teams/${id}`, "PUT", {})).factory).toBeUndefined();
  const on = await ok(`/api/teams/${id}`, "PUT", { factory: {} });
  expect(on.factory.autonomy).toBe(4);
  expect(on.factory.stations).toEqual({
    find: "product-manager",
    triage: "product-manager",
    spec: "product-manager",
    build: "sde",
    check: "qa-engineer",
    ship: "project-manager",
    watch: "qa-engineer",
    learn: "project-manager",
  });
  expect((await api(`/api/teams/${id}`, "PUT", { factory: { stations: { build: "nobody" } } })).status).toBe(400);
  expect((await api(`/api/teams/${id}`, "PUT", { factory: { autonomy: 2 } })).status).toBe(400);
  const off = await ok(`/api/teams/${id}`, "PUT", { factory: null });
  expect(off.factory).toBeUndefined();
  expect((await state()).teams.find((t: any) => t.id === id).factory).toBeUndefined();
});

test("3. dispatch: a person's item starts at find with the scout, an agent's goes to triage", async () => {
  const team = await newFactoryTeam();
  const item = await addItem(team);
  expect(item.place).toBe("find");
  expect(item.owner).toMatch(new RegExp(`^${team}\\.scout-\\d+$`));
  const task = await taskOf(item.dispatchTask);
  expect(task.metadata).toMatchObject({ item: item.id, from: "factory", to: item.owner });

  const created = await api("/api/agent/items", "POST", { title: "Found a bug", summary: "crashes", kind: "bug" }, await tokenOf(item.owner));
  expect(created.status).toBe(201);
  expect(created.body.place).toBe("triage");
  expect(created.body.owner).toMatch(new RegExp(`^${team}\\.triager-\\d+$`));
  expect((await taskOf(created.body.dispatchTask)).metadata.item).toBe(created.body.id);
});

test("4. agent move rules: station, NEXT, note; a valid move hands the item on", async () => {
  const team = await newFactoryTeam();
  const item = await addItem(team);
  const scout = await tokenOf(item.owner);
  const builder = await agentToken(team, "builder");

  const wrongStation = await api(`/api/agent/items/${item.id}/move`, "POST", { to: "triage", note: "x" }, builder);
  expect(wrongStation.status).toBe(403);
  const notAllowed = await api(`/api/agent/items/${item.id}/move`, "POST", { to: "build", note: "x" }, scout);
  expect(notAllowed.status).toBe(400);
  const noNote = await api(`/api/agent/items/${item.id}/move`, "POST", { to: "triage" }, scout);
  expect(noNote.status).toBe(400);

  const moved = await api(`/api/agent/items/${item.id}/move`, "POST", { to: "triage", note: "Looks real" }, scout);
  expect(moved.status).toBe(200);
  expect(moved.body.item.place).toBe("triage");
  expect((await taskOf(item.dispatchTask)).status.state).toBe("completed");
  expect(moved.body.item.dispatchTask).not.toBe(item.dispatchTask);
  expect(moved.body.item.owner).toMatch(new RegExp(`^${team}\\.triager-\\d+$`));
});

test("5. GO gate at level 4 stops for a person; approving builds, deciding twice fails", async () => {
  const team = await newFactoryTeam();
  const item = await itemAt(team, "spec");
  const moved = await agentMove(item.id, "build", "Spec is ready");
  expect(moved.status).toBe(200);
  const gate = moved.body.gate;
  expect(gate).toMatchObject({ kind: "go", status: "open" });
  expect(moved.body.item).toMatchObject({ place: "spec", waiting: gate.id });
  const gateTask = await taskOf(gate.taskId);
  expect(gateTask.metadata).toMatchObject({ to: "user", gate: gate.id });

  const decided = await api(`/api/gates/${gate.id}/decide`, "POST", { verdict: "approve" });
  expect(decided.status).toBe(200);
  expect(decided.body.status).toBe("approved");
  const after = await itemOf(item.id);
  expect(after.place).toBe("build");
  expect(after.waiting).toBeUndefined();
  expect(after.owner).toMatch(new RegExp(`^${team}\\.builder-\\d+$`));
  expect((await taskOf(gate.taskId)).status.state).toBe("completed");

  const again = await api(`/api/gates/${gate.id}/decide`, "POST", { verdict: "approve" });
  expect(again.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(again.body)).toContain("already");
});

test("6. GO gate at level 5 is settled by the factory", async () => {
  const team = await newFactoryTeam({ autonomy: 5 });
  const item = await itemAt(team, "spec");
  const moved = await agentMove(item.id, "build", "Spec is ready");
  expect(moved.status).toBe(200);
  expect(moved.body.gate.status).toBe("auto");
  expect(moved.body.gate.decidedBy).toBe("factory");
  expect(moved.body.item.place).toBe("build");
  expect(moved.body.gate.taskId).toBeUndefined();
  const toUser = (await state()).tasks.filter((t: any) => t.metadata.team === team && t.metadata.to === "user");
  expect(toUser).toHaveLength(0);
});

test("7. sending a gate back needs a note, returns the item, and records a correction", async () => {
  const team = await newFactoryTeam();
  const item = await itemAt(team, "spec");
  const { body } = await agentMove(item.id, "build", "Spec is ready");
  const gate = body.gate;

  expect((await api(`/api/gates/${gate.id}/decide`, "POST", { verdict: "send-back" })).status).toBe(400);
  const sent = await api(`/api/gates/${gate.id}/decide`, "POST", { verdict: "send-back", note: "Missing acceptance criteria" });
  expect(sent.status).toBe(200);
  expect(sent.body.status).toBe("sent-back");
  const after = await itemOf(item.id);
  expect(after.place).toBe("spec");
  expect(after.waiting).toBeUndefined();
  expect(after.dispatchTask).toBeTruthy();
  expect(after.owner).toMatch(new RegExp(`^${team}\\.spec-writer-\\d+$`));

  const fixes = await correctionsOf(team);
  expect(fixes).toHaveLength(1);
  expect(fixes[0]).toMatchObject({ kind: "sent-back", persona: "spec-writer", gateId: gate.id, itemId: item.id });
});

test("8. Ship gate needs a review page; auto at level 4 unless hard to undo", async () => {
  const team = await newFactoryTeam();
  const item = await itemAt(team, "check");
  const noReview = await agentMove(item.id, "ship", "All green");
  expect(noReview.status).toBe(400);
  const token = await ownerToken(item.id);
  expect((await api(`/api/agent/items/${item.id}/review`, "POST", { review: "What changed: dark mode." }, token)).status).toBe(200);
  const shipped = await agentMove(item.id, "ship", "All green");
  expect(shipped.status).toBe(200);
  expect(shipped.body.gate.status).toBe("auto");
  expect(shipped.body.item.place).toBe("ship");

  const risky = await itemAt(team, "check");
  await ok(`/api/agent/items/${risky.id}/review`, "POST", { review: "Drops a column." }, await ownerToken(risky.id));
  const stopped = await agentMove(risky.id, "ship", "All green", { hardToUndo: "drops the legacy column" });
  expect(stopped.status).toBe(200);
  expect(stopped.body.gate).toMatchObject({ kind: "ship", status: "open" });
  expect(stopped.body.item).toMatchObject({ place: "check", waiting: stopped.body.gate.id });
});

test("9. churn: after maxPasses round trips the next send-back to build asks a person", async () => {
  const team = await newFactoryTeam({ maxPasses: 1 });
  const item = await itemAt(team, "check");

  const first = await agentMove(item.id, "build", "Test fails");
  expect(first.status).toBe(200);
  expect(first.body.item).toMatchObject({ place: "build", passes: 1 });
  await walk(item.id, "check");

  const second = await agentMove(item.id, "build", "Still fails");
  expect(second.status).toBe(200);
  expect(second.body.gate).toMatchObject({ kind: "churn", status: "open" });
  expect(second.body.item).toMatchObject({ place: "check", waiting: second.body.gate.id });

  await ok(`/api/gates/${second.body.gate.id}/decide`, "POST", { verdict: "approve" });
  const after = await itemOf(item.id);
  expect(after.place).toBe("build");
  expect(after.waiting).toBeUndefined();
});

test("10. request_gate: kinds, hard_to_undo, and answering a blocked gate by replying to its task", async () => {
  const team = await newFactoryTeam();
  const scout = await agentToken(team, "scout");
  const post = (b: object) => api("/api/agent/gates", "POST", b, scout);

  expect((await post({ kind: "question", question: "Which colour?" })).status).toBe(400);
  expect((await post({ kind: "undo", question: "Drop the table?" })).status).toBe(400);

  const blocked = await post({ kind: "blocked", question: "I need the Stripe key" });
  expect(blocked.status).toBe(201);
  expect(blocked.body).toMatchObject({ kind: "blocked", status: "open" });
  expect((await taskOf(blocked.body.taskId)).metadata.to).toBe("user");
  const replied = await api(`/api/tasks/${blocked.body.taskId}/reply`, "POST", { text: "It is in 1Password" });
  expect(replied.status).toBe(200);
  expect(await gateOf(blocked.body.id)).toMatchObject({ status: "answered", note: "It is in 1Password" });

  // A GO gate is decided as a gate, not by a free-text reply.
  const item = await itemAt(team, "spec");
  const go = (await agentMove(item.id, "build", "Ready")).body.gate;
  const bad = await api(`/api/tasks/${go.taskId}/reply`, "POST", { text: "sure" });
  expect(bad.status).toBe(400);
  expect((await gateOf(go.id)).status).toBe("open");
});

test("11. worth it: only a decided gate can be rated, and 'not worth it' records a correction", async () => {
  const team = await newFactoryTeam();
  const item = await itemAt(team, "spec");
  const gate = (await agentMove(item.id, "build", "Ready")).body.gate;
  expect((await api(`/api/gates/${gate.id}/worth`, "POST", { worthIt: false })).status).toBe(400);

  await ok(`/api/gates/${gate.id}/decide`, "POST", { verdict: "approve" });
  const rated = await api(`/api/gates/${gate.id}/worth`, "POST", { worthIt: false });
  expect(rated.status).toBe(200);
  expect(rated.body.worthIt).toBe(false);
  const fixes = (await correctionsOf(team)).filter((c: any) => c.kind === "not-worth-asking");
  expect(fixes).toHaveLength(1);
  expect(fixes[0]).toMatchObject({ gateId: gate.id, persona: "spec-writer" });
});

test("12. overruling a logged decision records a should-have-asked correction", async () => {
  const team = await newFactoryTeam();
  const item = await itemAt(team, "spec");
  const logged = await api(`/api/agent/items/${item.id}/decisions`, "POST", { choice: "Use SQLite", alternative: "Postgres", why: "simpler" }, await ownerToken(item.id));
  expect(logged.status).toBe(200);
  const decision = logged.body.decisions[0];

  const over = await api(`/api/items/${item.id}/decisions/${decision.id}/overrule`, "POST", { note: "Ask me about storage", shouldHaveAsked: true });
  expect(over.status).toBe(200);
  expect(over.body.decisions[0].overruled.note).toBe("Ask me about storage");
  const fixes = await correctionsOf(team);
  expect(fixes).toHaveLength(1);
  expect(fixes[0]).toMatchObject({ kind: "should-have-asked", itemId: item.id, persona: "spec-writer" });
});

test("13. learn: corrections are read once, only by the learner, and a proposed rule needs approval", async () => {
  const team = await newFactoryTeam();
  const item = await itemAt(team, "spec");
  const gate = (await agentMove(item.id, "build", "Ready")).body.gate;
  await ok(`/api/gates/${gate.id}/decide`, "POST", { verdict: "send-back", note: "Add acceptance criteria" });

  const builder = await agentToken(team, "builder");
  expect((await api("/api/agent/corrections", "POST", {}, builder)).status).toBe(403);

  const learner = await agentToken(team, "learner");
  const first = await api("/api/agent/corrections", "POST", {}, learner);
  expect(first.status).toBe(200);
  expect(first.body).toHaveLength(1);
  expect(first.body[0].kind).toBe("sent-back");
  expect((await api("/api/agent/corrections", "POST", {}, learner)).body).toEqual([]);

  const rule = "Never merge without a passing build";
  const proposed = await api("/api/agent/rules", "POST", { persona: "builder", rule, why: "sent back twice" }, learner);
  expect(proposed.status).toBe(201);
  expect(proposed.body).toMatchObject({ kind: "learn", status: "open" });
  const before = (await ok(`/api/teams/${team}/personas`)).find((p: any) => p.id === "builder");
  expect(before.rules).not.toContain(rule);

  await ok(`/api/gates/${proposed.body.id}/decide`, "POST", { verdict: "approve" });
  const afterRules = (await ok(`/api/teams/${team}/personas`)).find((p: any) => p.id === "builder").rules;
  expect(afterRules).toContain(rule);
});

test("14. isolation: other teams' agents can't see the item, and non-factory teams can't add work", async () => {
  const team = await newFactoryTeam();
  const other = await newFactoryTeam();
  const item = await addItem(team);

  const outsider = await agentToken(other, "scout");
  expect((await api(`/api/agent/items/${item.id}`, "GET", undefined, outsider)).status).toBe(404);
  expect((await api(`/api/agent/items/${item.id}`, "GET", undefined, await tokenOf(item.owner))).status).toBe(200);

  const plain = await newTeam();
  const pm = await agentToken(plain, "product-manager");
  const r = await api("/api/agent/items", "POST", { title: "Nope" }, pm);
  expect(r.status).toBe(400);
});

test("15. a person moving an item settles its gate; moving backward records a correction", async () => {
  const team = await newFactoryTeam();
  const item = await itemAt(team, "spec");
  const gate = (await agentMove(item.id, "build", "Ready")).body.gate;

  const forward = await api(`/api/items/${item.id}/move`, "POST", { to: "build" });
  expect(forward.status).toBe(200);
  expect(forward.body.item.place).toBe("build");
  expect(forward.body.item.waiting).toBeUndefined();
  expect(await gateOf(gate.id)).toMatchObject({ status: "approved", decidedBy: "user" });
  expect((await taskOf(gate.taskId)).status.state).toBe("completed");
  expect((await correctionsOf(team)).filter((c: any) => c.kind === "moved-back")).toHaveLength(0);

  const back = await api(`/api/items/${item.id}/move`, "POST", { to: "spec", note: "Needs more thought" });
  expect(back.status).toBe(200);
  expect(back.body.item.place).toBe("spec");
  const fixes = (await correctionsOf(team)).filter((c: any) => c.kind === "moved-back");
  expect(fixes).toHaveLength(1);
  expect(fixes[0]).toMatchObject({ itemId: item.id, persona: "builder", station: "build" });
});
