import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Row } from "./agents-stop-fake.ts";
import { recorded as stops } from "./agents-stop-fake.ts";
import { AUTH_STATUS_FAKE, AUTH_STATUS_SHELL } from "./auth-status-fake.ts";
import { buildRecordedAnswer } from "./bg-launch-fake.ts";
import type { spawnRaw } from "./child-spawn.js";
import { childStatus } from "./signal-status.js";

export const FAKE_VERSION = "2.1.304";

export type Answer = ReturnType<typeof spawnRaw>;

type CallOpts = Parameters<typeof spawnRaw>[2];

const cwdPath = (cwd: string | URL | undefined) =>
	cwd instanceof URL ? fileURLToPath(cwd) : cwd;

export interface Launch {
	bin: string;
	argv: string[];
	cwd: string | undefined;
	cfg: string | undefined;
	path: string | undefined;
}

export type Outcome = "ok" | { fail: string };

export interface ArmClaudeOptions {
	silent?: string[];
	listing?: (configDir: string | undefined, n: number) => Row[] | null;
	launch?: (n: number) => Outcome;
	stop?: (job: string, n: number) => Outcome | "noJob";
}

const buildAnswer = (status: number, stdout = "", stderr = ""): Answer => ({
	status,
	signal: null,
	stdout,
	stderr,
	error: undefined,
});

const recordedStop = (kind: "ok" | "noJob", job: string): Answer => {
	const r = stops.stops[kind];
	return buildAnswer(
		r.status,
		r.stdout.replaceAll(r.id, job),
		r.stderr.replaceAll(r.id, job),
	);
};

export const launchedJob = (n: number) => n.toString(16).padStart(8, "0");

export function createArmClaudeFake(opts: ArmClaudeOptions = {}) {
	const calls: { bin: string; args: string[] }[] = [];
	const launches: Launch[] = [];
	const jobs: string[] = [];
	const stopped: string[] = [];
	let listings = 0;

	const onLaunch = (bin: string, args: string[], o: CallOpts) => {
		launches.push({
			bin,
			argv: args,
			cwd: cwdPath(o.cwd),
			cfg: o.env?.CLAUDE_CONFIG_DIR,
			path: o.env?.PATH,
		});
		const outcome = opts.launch?.(launches.length) ?? "ok";
		if (outcome !== "ok") return buildAnswer(1, "", `${outcome.fail}\n`);
		const job = launchedJob(launches.length);
		jobs.push(job);
		const { stdout, stderr } = buildRecordedAnswer(job, "positional");
		return buildAnswer(0, stdout, stderr);
	};

	const onStop = (job: string) => {
		stopped.push(job);
		const outcome = opts.stop?.(job, stopped.length) ?? "ok";
		if (outcome === "ok" || outcome === "noJob")
			return recordedStop(outcome, job);
		return buildAnswer(1, "", `${outcome.fail}\n`);
	};

	const onVersion = (bin: string) =>
		opts.silent?.includes(bin)
			? buildAnswer(1)
			: buildAnswer(0, `${FAKE_VERSION} (Claude Code)\n`);

	const onAuth = (args: string[], o: CallOpts) => {
		const r = spawnSync(AUTH_STATUS_SHELL, [AUTH_STATUS_FAKE, ...args], {
			encoding: "utf8",
			cwd: cwdPath(o.cwd) ?? path.parse(process.cwd()).root,
			env: o.env ?? process.env,
		});
		return buildAnswer(childStatus(r.status, r.signal, 1), r.stdout, r.stderr);
	};

	const onAgents = (o: CallOpts) => {
		listings++;
		const rows = opts.listing
			? opts.listing(o.env?.CLAUDE_CONFIG_DIR, listings)
			: [];
		return rows === null
			? buildAnswer(1)
			: buildAnswer(0, JSON.stringify(rows));
	};

	const spawn = (bin: string, args: string[], o: CallOpts): Answer => {
		calls.push({ bin, args });
		const [verb] = args;
		if (verb === "--version") return onVersion(bin);
		if (verb === "auth" || verb === "daemon") return onAuth(args, o);
		if (verb === "agents") return onAgents(o);
		if (verb === "stop") return onStop(String(args[1]));
		return onLaunch(bin, args, o);
	};

	return {
		spawn,
		calls,
		launches,
		jobs,
		stopped,
		get listings() {
			return listings;
		},
	};
}
