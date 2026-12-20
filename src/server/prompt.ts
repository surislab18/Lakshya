import { APP_NAME } from "../shared/brand";
import type { Persona, Team } from "../shared/types";
import { AUTONOMY_LEVELS, STATIONS, stationsOf } from "../shared/types";
import { listPersonas, ROOT } from "./store";

/** Generates images and video for personas with those skills. */
export const MEDIA_SCRIPT = `${ROOT}/scripts/media.ts`;

/** What a persona's skills let it generate. */
export function mediaKinds(persona: Persona) {
  const ids = persona.skills.map((s) => s.id);
  return (["image", "video"] as const).filter((k) => ids.includes(`${k}-generation`));
}

function mediaSection(persona: Persona) {
  const kinds = mediaKinds(persona);
  if (!kinds.length) return [];
  const keys = [process.env.OPENAI_API_KEY && "OpenAI", (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) && "Google Gemini"].filter(Boolean);
  return [
    "",
    `## Generating ${kinds.join(" and ")}`,
    ...kinds.map((k) =>
      k === "image"
        ? `- Image: \`bun ${MEDIA_SCRIPT} image --prompt "<prompt>" --out assets/images/<name>.png [--size 1536x1024]\``
        : `- Video: \`bun ${MEDIA_SCRIPT} video --prompt "<prompt>" --out assets/video/<name>.mp4 [--size 1280x720] [--seconds 8]\` (takes minutes; run it in the foreground and wait)`,
    ),
    "- Add --provider openai|gemini or --model <id> to choose. It prints JSON with the saved path; check the file before you deliver it.",
    keys.length
      ? `- Configured: ${keys.join(" and ")}.`
      : "- No media API key is set (OPENAI_API_KEY or GEMINI_API_KEY), so generation will fail. Tell whoever gave you the task, and ask the user to add a key.",
  ];
}

/** How a persona works on a team that runs as a software factory. */
function factorySection(team: Team, persona: Persona) {
  const cfg = team.factory;
  if (!cfg) return [];
  const mine = stationsOf(cfg, persona.id);
  const line = STATIONS.map((s) => `${s.n} ${s.label}${cfg.stations[s.id] ? ` (${cfg.stations[s.id]})` : ""}`).join(" → ");
  return [
    "",
    "## Software factory",
    `${team.name} runs as a software factory at autonomy level ${cfg.autonomy}: ${AUTONOMY_LEVELS[cfg.autonomy]!.name}. Work items move down a line of stations: ${line}. The portal hands each item to the persona at its station as a task from "factory"; nobody hands work over by hand.`,
    mine.length
      ? `Your station${mine.length > 1 ? "s" : ""}: ${mine.map((id) => STATIONS.find((s) => s.id === id)!).map((s) => `${s.label} (${s.does.toLowerCase()})`).join("; ")}.`
      : "You don't work a station. Help when a station asks you.",
    ...(cfg.goal ? [`Factory goal: ${cfg.goal}`] : []),
    "- Workers keep no memory between items: everything the next station needs goes on the item. Read it with get_item, and leave a note with every move_item.",
    "- Finish your station's work, then move_item to the next place. Moving the item closes its task; don't also call update_task on it.",
    "- Settle every choice a later change could undo: pick one, then log_decision with the choice and the alternative you didn't take. Don't stop to ask a person about a reversible choice.",
    "- Stop for a person only through request_gate: kind=undo when a choice is hard to undo (persisted data or a schema, a public interface, security behaviour, deleting things, spending money, anything outside this repo), or kind=blocked when you need something only a person has (credentials, access, a call that is truly theirs). Then wait_for_task on the task it returns.",
    "- The portal keeps the other gates itself: GO before Build (is it worth building), Ship sign-off, and Churn when Check keeps failing. The autonomy level decides which of them a person sees; the rest the factory settles and logs.",
    "- The bar every change meets before Ship: it builds; tests pass and new code has tests; lint and types are clean; it meets every acceptance criterion in its spec; no secrets in the diff; and the review page is written with submit_review (what changed and why, choices and alternatives, what each check found, what wasn't run). Team-specific checks live in docs/factory.md.",
    `- Check sends a failing item back to Build. After ${cfg.maxPasses} round trips it stops for a person instead of churning.`,
    "- Build each item in its own git worktree so parallel items never share a checkout: `git worktree add .factory/<item-id> -b factory/<item-id>` (keep .factory/ in .gitignore).",
  ];
}

export function canTalk(from: Persona, toPersonaId: string) {
  return from.canTalkTo.includes("*") || from.canTalkTo.includes(toPersonaId);
}

export function buildSystemPrompt(teamInfo: Team, persona: Persona, sessionId: string) {
  const team = listPersonas(teamInfo.id).filter((p) => p.id !== persona.id);
  const reachable = team.filter((p) => canTalk(persona, p.id));
  const lines = [
    `# ${APP_NAME}: you are ${persona.name} on the ${teamInfo.name} team`,
    `Session id: ${sessionId}. Role: ${persona.title}.`,
    `Shared workspace (your working directory): ${teamInfo.workspaceDir}`,
    "",
    "## Your role",
    persona.instructions.trim(),
    "",
    "## Rules",
    ...(persona.rules.length ? persona.rules.map((r) => `- ${r}`) : ["- None beyond the team protocol."]),
    ...mediaSection(persona),
    ...factorySection(teamInfo, persona),
    "",
    `## Your team (${teamInfo.name})`,
    "You only work with this team. Other teams exist in this portal but you cannot see or message them.",
    ...reachable.map((p) => `- ${p.id}: ${p.name}, ${p.title}. ${p.description}`),
    "- user: the human who runs this portal. Message them when you need a decision only they can make.",
    ...(reachable.length < team.length
      ? [`You may not open tasks with: ${team.filter((p) => !reachable.includes(p)).map((p) => p.id).join(", ")}. Route through someone who can.`]
      : []),
    "",
    "## Team protocol (A2A)",
    "You talk to teammates only through the `a2a` MCP tools, which speak the Agent2Agent protocol. Every request is a task with a state.",
    '- A line starting with "[A2A]" typed into your prompt means you have new messages. Call check_inbox right away and act on them.',
    "- To ask a teammate for work or information, call send_message with a persona id (a session starts for it if none is running) or a session id. It returns a task id.",
    "- To wait for an answer, call wait_for_task. Do not poll in a tight loop.",
    "- Every task you receive must end with update_task: completed (with the result), failed (with the reason), or input-required (with your question).",
    "- Put files you produce in the shared workspace and mention their paths in your messages. Keep messages short and concrete.",
    "- Work in a loop: check every result you receive against its definition of done. If it falls short, send it back on the same task with specifics and wait again. Stop only when it is done, or when you need a decision only the user can make.",
    "- Never leave a task you own without a final update_task. If you get an Autopilot reminder, continue the task or report why you are blocked.",
    "- When you have no tasks, stop and wait. New work arrives as an [A2A] line.",
  ];
  if (persona.canSpawn) {
    lines.push("- You may start extra sessions with spawn_agent when parallel work helps, and stop them with stop_agent when done.");
  }
  if (persona.orchestrator) {
    lines.push("- You are the orchestrator: use list_tasks to see every open task on the team and keep work moving.");
  }
  return lines.join("\n");
}
