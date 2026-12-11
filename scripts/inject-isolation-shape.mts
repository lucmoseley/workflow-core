#!/usr/bin/env node
// #7366
import path from "node:path";
import { prefixedFailOpenLogger } from "./lib/fail-open-logger.js";
import { envelope } from "./lib/hook-envelope.js";
import { asObject } from "./lib/json-shape.mts";
import { readFdAll } from "./lib/read-fd.js";
import { writeFd } from "./lib/write-fd.js";

export const SHAPE =
	"Worktree-isolated agent: the harness runs a Bash command only when it can prove the command stays inside this worktree, and refuses the rest. So: one plain command per Bash call; no `cd … &&` prefix, as your working directory is already the worktree; create and change files with Edit or Write, never a heredoc or `python3 -` script; no loop or chain that names git.";

const logFailOpen = prefixedFailOpenLogger("inject-isolation-shape");

// measured, #7366: an isolated agent's SubagentStart cwd is <project>/.claude/worktrees/agent-<agent_id>
export function isIsolated(payload: Record<string, unknown>): boolean {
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

function main(raw: string): void {
	let payload: Record<string, unknown> | null;
	try {
		payload = asObject(JSON.parse(raw));
	} catch (err) {
		logFailOpen("payload unreadable", err);
		return;
	}
	if (payload === null) {
		logFailOpen("payload unreadable", new Error("not a JSON object"));
		return;
	}
	if (!isIsolated(payload)) return;
	writeFd(
		1,
		JSON.stringify(envelope("SubagentStart", { additionalContext: SHAPE })),
	);
}

if (import.meta.main) {
	try {
		main(readFdAll(0).toString("utf8"));
	} catch (err) {
		logFailOpen("crashed", err);
	}
}
