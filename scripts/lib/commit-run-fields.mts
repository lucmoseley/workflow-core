import path from "node:path";
import { paths } from "./arbiter-core.js";
import type { CommonFields } from "./commit-runs.mts";
import { readWorkingAt } from "./concurrency-tick.mts";
import { readText } from "./file-read.js";
import { gitOrNull } from "./git.js";
import { hostRoot, worktreeRoot } from "./host-root.js";
import { asObject, stringOrNull } from "./json-shape.mts";
import { coreRoot, isCoreRepo } from "./script-path.js";
import { fromEnv } from "./session-id.js";

export interface HookContext {
	dir: string;
	fields: CommonFields;
	merging: boolean;
	working_sessions: number | null;
}

const TICKET = /-(\d+)-[0-9a-f]{6}$/;

function ticketOf(worktree: string): number | null {
	const m = TICKET.exec(path.basename(worktree));
	return m?.[1] ? Number(m[1]) : null;
}

const readSha = (rev: string, cwd: string): string | null =>
	gitOrNull(["rev-parse", "-q", "--verify", rev], { cwd })?.trim() || null;

function parsedOrNull(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function readPin(cwd: string, env: NodeJS.ProcessEnv): string | null {
	if (isCoreRepo(env, cwd)) {
		const sha = readSha("HEAD", cwd);
		return sha === null ? "src" : `src@${sha}`;
	}
	const read = readText(
		path.join(coreRoot(env), ".claude-plugin", "plugin.json"),
	);
	if (read.state !== "read") return null;
	return stringOrNull(asObject(parsedOrNull(read.data))?.version);
}

export function readCommonFields(
	cwd: string,
	env: NodeJS.ProcessEnv = process.env,
): CommonFields {
	const worktree = worktreeRoot(cwd);
	return {
		repo: path.basename(hostRoot(cwd)),
		worktree,
		ticket: ticketOf(worktree),
		session_id: fromEnv(env),
		pin: readPin(cwd, env),
	};
}

export function readHookContext(cwd: string, at = Date.now()): HookContext {
	return {
		dir: paths.commitRunsDir(),
		fields: readCommonFields(cwd),
		merging: readSha("MERGE_HEAD", cwd) !== null,
		working_sessions: readWorkingAt(at),
	};
}
