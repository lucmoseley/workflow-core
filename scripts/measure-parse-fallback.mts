#!/usr/bin/env node

import fs from "node:fs";
import readline from "node:readline";
import { caught } from "./lib/caught.js";
import { flagValue, parseOrExit } from "./lib/cli-args.js";
import { now } from "./lib/clock.js";
import type { LoadedCore } from "./lib/core-contract.js";
import { withGitReadMemo } from "./lib/git-read-memo.js";
import { loadCores } from "./lib/guard-core-load.js";
import { isAdmitted } from "./lib/guard-cores.js";
import { readTranscriptCorpus, transcriptDirs } from "./lib/guard-fires.js";
import { hostAdapters } from "./lib/guard-host-ports.js";
import { coreContext, lazyTree } from "./lib/guard-judge.js";
import { fallbackPathOf } from "./lib/guard-verdict.js";
import { gitTopLevel, hostRoot } from "./lib/host-root.js";
import { isObject } from "./lib/json-shape.mts";
import { parseJsonlRow } from "./lib/jsonl.js";
import {
	measure,
	type Replay,
	type Replayed,
	type Seen,
} from "./lib/parse-fallback-tally.mts";
import { writeFd } from "./lib/write-fd.js";

// #7140 guess: set by the spec, untraced there
const DEFAULT_DAYS = 3;
const DEFAULT_TOP = 20;
// #7141 guess: enough of a command to recognise it on one report line
const SHOWN_CHARS = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const INERT: Record<string, unknown> = {
	spendSweep: () => ({ out: false, spent: 0, cap: 1, day: "" }),
	recordWrite: () => undefined,
	recordSelect: () => undefined,
};

function bashCalls(row: unknown, since: number) {
	if (!isObject(row) || !(Date.parse(String(row.timestamp)) >= since))
		return [];
	const content = isObject(row.message) ? row.message.content : null;
	if (!Array.isArray(content)) return [];
	const cwd = typeof row.cwd === "string" ? row.cwd : null;
	return content.flatMap((b: unknown) => {
		if (!isObject(b) || b.type !== "tool_use" || b.name !== "Bash") return [];
		const command = isObject(b.input) ? b.input.command : null;
		return typeof command === "string" && command !== ""
			? [{ command, cwd }]
			: [];
	});
}

async function scan(
	file: string,
	since: number,
	onCommand: (command: string, cwd: string | null) => void,
) {
	const rl = readline.createInterface({
		input: fs.createReadStream(file, { encoding: "utf8" }),
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	for await (const line of rl)
		if (line.includes('"Bash"'))
			for (const { command, cwd } of bashCalls(parseJsonlRow(line), since))
				onCommand(command, cwd);
}

const denyOf = (decision: unknown) =>
	isObject(decision) && "deny" in decision ? String(decision.deny) : "";

const inert = <C extends object>(ctx: C): C => {
	const out: Record<string, unknown> = { ...(ctx as Record<string, unknown>) };
	for (const [port, stub] of Object.entries(INERT))
		if (port in out) out[port] = stub;
	return out as C;
};

function buildReplay(root: string, here: string): Replay {
	const quiet = () => undefined;
	const adapters = hostAdapters(root, quiet);
	const cores = loadCores("PreToolUse").filter(
		(c): c is LoadedCore =>
			!("loadFault" in c) && [c.field].flat().includes("command"),
	);
	return (command, cwd) => {
		const payload = {
			session_id: "measure-parse-fallback",
			hook_event_name: "PreToolUse",
			tool_name: "Bash",
			tool_input: { command },
			cwd: cwd !== null && fs.existsSync(cwd) ? cwd : here,
		};
		const tree = lazyTree(payload, adapters, root);
		const out: Replayed = { refusedBy: [], threw: [] };
		for (const core of cores) {
			if (!isAdmitted(core, payload, quiet)) continue;
			try {
				const ctx = coreContext(
					core,
					{ payload, root, adapters, log: quiet },
					tree,
				);
				const path = fallbackPathOf(denyOf(core.decide(command, inert(ctx))));
				if (path !== null) out.refusedBy.push({ name: core.name, path });
			} catch (e) {
				out.threw.push({ name: core.name, message: caught(e).message });
			}
		}
		return out;
	};
}

type Report = ReturnType<typeof measure> & {
	days: number;
	transcripts: number;
	calls: number;
};

function writeText(out: Report) {
	const pct = (out.rate * 100).toFixed(3);
	const lines = [
		`window: ${out.days} day(s), ${out.transcripts} transcript(s), ${out.calls} Bash call(s), ${out.distinct} distinct command(s), ${out.replayed} replayed`,
		`parse-fallback refusals: ${out.refused} of ${out.distinct} distinct (${pct}%)`,
		`by path: ${JSON.stringify(out.byPath)}`,
		`by guard: ${JSON.stringify(out.byGuard)}`,
		`replays that threw: ${out.threw} — by guard: ${JSON.stringify(out.threwByGuard)}`,
		"most typed refused commands:",
		...out.top.map(
			(r) =>
				`  ${r.typed}× [${r.path}; ${r.guards.join(", ")}] ${JSON.stringify(r.command.slice(0, SHOWN_CHARS))}`,
		),
	];
	writeFd(1, `${lines.join("\n")}\n`);
}

const fail = (text: string, code: number): never => {
	writeFd(2, `measure-parse-fallback: ${text}\n`);
	process.exit(code);
};

async function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage:
			"usage: node scripts/measure-parse-fallback.mts [--days <n>] [--dir <path>] [--top <n>] [--json]",
		flags: {
			"--days": "value",
			"--dir": "value",
			"--top": "value",
			"--json": "boolean",
		},
	});
	const days = Number(flagValue(flags, "--days") ?? DEFAULT_DAYS);
	const top = Number(flagValue(flags, "--top") ?? DEFAULT_TOP);
	if (!(days > 0) || !(top >= 0))
		fail("--days must be above 0 and --top at least 0", 2);
	const given = flagValue(flags, "--dir");
	const dirs = given ? [given] : transcriptDirs();
	const { files, unreadable } = readTranscriptCorpus(dirs);
	if (unreadable.length > 0)
		fail(
			`cannot read ${unreadable.join(", ")} — name a readable transcript directory with --dir`,
			1,
		);
	const since = now() - days * DAY_MS;
	const recent = files.filter(({ file }) => fs.statSync(file).mtimeMs >= since);
	const commands = new Map<string, Seen>();
	const tally = (command: string, cwd: string | null) => {
		const seen = commands.get(command);
		if (seen) seen.typed++;
		else commands.set(command, { typed: 1, cwd });
	};
	for (const { file } of recent) await scan(file, since, tally);
	const calls = [...commands.values()].reduce((n, c) => n + c.typed, 0);
	const root = hostRoot(process.cwd(), {});
	const replay = buildReplay(root, gitTopLevel(process.cwd()));
	const out: Report = {
		days,
		transcripts: recent.length,
		calls,
		...withGitReadMemo(() => measure(commands, replay, top)),
	};
	if (flags["--json"] === true) writeFd(1, `${JSON.stringify(out, null, 2)}\n`);
	else writeText(out);
}

if (import.meta.main)
	main().catch((e: unknown) =>
		fail(e instanceof Error && e.stack ? e.stack : String(e), 1),
	);
