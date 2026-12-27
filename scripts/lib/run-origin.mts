import fs from "node:fs";
import path from "node:path";
import { orFallback } from "./caught.js";
import { configDir } from "./config-dir.js";
import { readText } from "./file-read.js";
import { GIT_TIMEOUT_MS, revParseWithCommonDirOrThrow } from "./git.js";
import { asObject } from "./json-shape.mts";
import { readAncestorsOf } from "./proc-stat.js";
import { subagentDirOf } from "./transcript.js";

const ORIGIN_ENV = "WFC_RUN_ORIGIN";

// workflow-core#7979
const TASK_FILE = /\/([^/]+)\/([^/]+)\/tasks\/(\w+)\.output$/;

interface BashTask {
	project: string;
	session: string;
	id: string;
}
type CheckoutKind = "main" | "linked";
interface RunOrigin {
	checkout: CheckoutKind | null;
	task: BashTask | null;
	atMs: number;
}
type BashBackground = "launched" | "moved" | false;

interface OriginPorts {
	cwd?: string;
	readLink?: (file: string) => string;
	pids?: () => number[];
	now?: () => number;
}

// workflow-core#7979
function ownBashTask({
	readLink = fs.readlinkSync,
	pids = () => [process.pid, ...readAncestorsOf(process.pid)],
}: OriginPorts): BashTask | null {
	for (const pid of pids()) {
		const target = orFallback(() => readLink(`/proc/${pid}/fd/1`), "");
		const m = TASK_FILE.exec(target);
		if (m?.[1] && m[2] && m[3])
			return { project: m[1], session: m[2], id: m[3] };
	}
	return null;
}

function checkoutKind(cwd: string): CheckoutKind | null {
	const [gitDir, common] = orFallback(
		() =>
			revParseWithCommonDirOrThrow(cwd, ["--git-dir"], {
				timeout: GIT_TIMEOUT_MS,
			}),
		[],
	);
	if (!gitDir || !common) return null;
	return gitDir === common ? "main" : "linked";
}

export function originEnv(ports: OriginPorts = {}): Record<string, string> {
	const origin: RunOrigin = {
		checkout: checkoutKind(ports.cwd ?? process.cwd()),
		task: ownBashTask(ports),
		atMs: (ports.now ?? Date.now)(),
	};
	return { [ORIGIN_ENV]: JSON.stringify(origin) };
}

function readOrigin(env: NodeJS.ProcessEnv): RunOrigin | null {
	const origin = asObject(
		orFallback((): unknown => JSON.parse(env[ORIGIN_ENV] ?? ""), null),
	);
	if (!origin) return null;
	const task = asObject(origin.task);
	return {
		checkout:
			origin.checkout === "main" || origin.checkout === "linked"
				? origin.checkout
				: null,
		task:
			typeof task?.project === "string" &&
			typeof task.session === "string" &&
			typeof task.id === "string"
				? { project: task.project, session: task.session, id: task.id }
				: null,
		atMs: Number.isFinite(origin.atMs) ? Number(origin.atMs) : 0,
	};
}

function subagentFilesSince(dir: string, sinceMs: number): string[] {
	return orFallback(() => fs.readdirSync(dir), [] as string[])
		.filter((name) => name.endsWith(".jsonl"))
		.map((name) => path.join(dir, name))
		.filter((file) =>
			orFallback(() => fs.statSync(file).mtimeMs >= sinceMs, false),
		);
}

function taskBackground(
	task: BashTask,
	sinceMs: number,
	config: string,
): BashBackground | null {
	const main = path.join(
		config,
		"projects",
		task.project,
		`${task.session}.jsonl`,
	);
	const launched = new RegExp(`running in background with ID: ${task.id}\\b`);
	const moved = `moved to the background (ID: ${task.id})`;
	let read = false;
	for (const file of [
		main,
		...subagentFilesSince(subagentDirOf(main), sinceMs),
	]) {
		const text = readText(file);
		if (text.state !== "read") continue;
		read = true;
		if (launched.test(text.data)) return "launched";
		if (text.data.includes(moved)) return "moved";
	}
	return read ? false : null;
}

export interface OriginFields {
	checkout: CheckoutKind | null;
	bashTask: string | null;
	bashBackground: BashBackground | null;
}

// workflow-core#7979
export function originFields(
	env: NodeJS.ProcessEnv = process.env,
	config: string = configDir(),
): OriginFields {
	const origin = readOrigin(env);
	return {
		checkout: origin?.checkout ?? null,
		bashTask: origin?.task?.id ?? null,
		bashBackground: origin?.task
			? taskBackground(origin.task, origin.atMs, config)
			: null,
	};
}
