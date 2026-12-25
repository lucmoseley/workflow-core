#!/usr/bin/env node
// workflow-core#7366
import path from "node:path";
import { SHELL_LESS_TYPES } from "./lib/dispatch-artefact.js";
import { prefixedFailOpenLogger } from "./lib/fail-open-logger.js";
import { envelope } from "./lib/hook-envelope.js";
import { asObject } from "./lib/json-shape.mts";
import { readFdAll } from "./lib/read-fd.js";
import { agentStem } from "./lib/scratch-stem.mts";
import { writeFd } from "./lib/write-fd.js";

const REPORT_LINE =
	"Your final report says, in a few lines and with `none` where there is none: which checks failed or were not run; what it states from inference, a comment, a name or memory, not from a check; and which parts you were asked to read and only searched, sampled or saw cut short, a preview of a saved long output included. Where the brief allows only a fixed format, keep to that format."; // ruling:R8528-1

const ISOLATION_SHAPE =
	"Worktree-isolated agent: the harness runs a Bash command only when it can prove the command stays inside this worktree. So: one plain command per Bash call; no `cd … &&` prefix; create and change files with Edit or Write, never a heredoc or `python3 -` script; no loop or chain that names git.";

const logFailOpen = prefixedFailOpenLogger("inject-agent-start");

function isIsolated(payload: Record<string, unknown>): boolean {
	const { cwd, agent_id: agentId } = payload;
	if (typeof cwd !== "string" || typeof agentId !== "string" || agentId === "")
		return false;
	const worktrees = path.dirname(cwd);
	return (
		path.basename(cwd) === `agent-${agentId}` &&
		path.basename(worktrees) === "worktrees" &&
		path.basename(path.dirname(worktrees)) === ".claude"
	);
}

function buildStemBlock(payload: Record<string, unknown>): string | null {
	const { session_id: session, agent_id: agentId, agent_type: type } = payload;
	if (typeof session !== "string" || typeof agentId !== "string") return null;
	if (SHELL_LESS_TYPES.has(String(type ?? ""))) return null;
	const stem = agentStem(session, agentId);
	return (
		stem &&
		`Scratch stem: \`${stem}\`. End every scratch file name you choose in \`-${stem}\` before the extension — \`notes-${stem}.md\` — whatever writes it: Write, a shell redirect, a script. Your sibling agents share this session's id, so a name without it can overwrite theirs.`
	);
}

function main(raw: string): void {
	let payload: Record<string, unknown> | null;
	try {
		payload = asObject(JSON.parse(raw));
		if (payload === null) throw new Error("not a JSON object");
	} catch (err) {
		logFailOpen("payload unreadable", err);
		return;
	}
	const blocks = [
		REPORT_LINE,
		buildStemBlock(payload),
		isIsolated(payload) ? ISOLATION_SHAPE : null,
	].filter((b) => b !== null);
	writeFd(
		1,
		JSON.stringify(
			envelope("SubagentStart", { additionalContext: blocks.join("\n\n") }),
		),
	);
}

if (import.meta.main) {
	try {
		main(readFdAll(0).toString("utf8"));
	} catch (err) {
		logFailOpen("crashed", err);
	}
}
