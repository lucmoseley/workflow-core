import fs from "node:fs";
import { afterEach, beforeEach } from "vitest";
import type { Sandbox } from "./arbiter-testkit.ts";
import { makeProcRoot } from "./proc-fake.ts";
import { ENTRIES, parseArgs } from "./rescue-cli.js";
import { createRescuePorts } from "./rescue-ports-fake.ts";
import {
	buildHolderRow,
	type Row,
	type Run,
	rescueKit,
} from "./rescue-testkit.ts";

const isEntry = (sub: string): sub is keyof typeof ENTRIES =>
	Object.hasOwn(ENTRIES, sub);

export function rescueCoreKit(sb: Sandbox) {
	const files = rescueKit(sb);
	const { plan } = files;
	let current: {
		proc: ReturnType<typeof makeProcRoot>;
		world: ReturnType<typeof createRescuePorts>;
	} | null = null;
	const live = () => {
		if (!current) throw new Error("rescueCoreKit read outside a test");
		return current;
	};
	const argvOf = new Map<number, { ppid: number; argv: string }>();

	beforeEach(() => {
		const proc = makeProcRoot();
		current = { proc, world: createRescuePorts(proc.root) };
		argvOf.clear();
	});
	afterEach(() => live().proc.remove());

	const lists = (rows: Row[], dir = plan(), after = false) =>
		live().world.lists(dir, rows, after);

	const writeProc = (
		pid: number,
		ppid: number,
		ticks: number,
		argv: string,
	) => {
		argvOf.set(pid, { ppid, argv });
		live().proc.proc(pid, { ppid, utime: ticks, argv, comm: "x y" });
	};

	const cpuTo = (pid: number, ticks: number) => {
		const was = argvOf.get(pid);
		if (!was) throw new Error(`no process ${pid} to spend CPU`);
		writeProc(pid, was.ppid, ticks, was.argv);
	};

	const removeProc = (pid: number) =>
		fs.rmSync(`${live().proc.root}/${pid}`, { recursive: true, force: true });

	const ghostJob = (
		intent: string,
		rows: Row[] = [buildHolderRow({ pid: undefined })],
	) => {
		files.ghostJob(intent, rows, live().world.ports.now());
		lists([
			...rows,
			{ sessionId: "neighbour", kind: "background", state: "working", pid: 7 },
		]);
	};

	const run = (sub: string, argv: string[]): Promise<Run> => {
		if (!isEntry(sub)) throw new Error(`no core for ${sub}`);
		return ENTRIES[sub]()(parseArgs([sub, ...argv]), live().world.ports);
	};

	return {
		plan,
		transcript: files.transcript,
		writeTranscript: files.writeTranscript,
		jobState: files.jobState,
		procRoot: () => live().proc.root,
		world: () => live().world,
		lists,
		proc: writeProc,
		cpuTo,
		removeProc,
		ghostJob,
		run,
	};
}
