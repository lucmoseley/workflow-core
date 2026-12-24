import type { SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import {
	defineTemplate,
	emptyRepoTemplate,
	mkScratchDir,
} from "./git-fixture.ts";
import { chargeMb as launchChargeMb } from "./launch-charge.js";
import { noop } from "./noop.js";
import type { GateDenial } from "./suite-queue.js";

export const TSC_PEAK_MB = launchChargeMb({ kind: "tsc" });

export const buildColdTsc = (
	chargeMb: number,
	major: number | null = null,
) => ({
	major,
	warm: false,
	chargeMb,
	capMb: null,
	coldMb: chargeMb,
});

export const emptyRepo = defineTemplate(emptyRepoTemplate);

export const dirs: string[] = [];

beforeEach(() => {
	vi.stubEnv("WFC_GATE_SEAT", undefined);
});

afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

export const buildFixture = () => {
	const dir = mkScratchDir("queue-run-");
	dirs.push(dir);
	const log = path.join(dir, "exits.jsonl");
	const signals = new EventEmitter();
	const err: string[] = [];
	const spawned: {
		command: string;
		args: string[];
		opts: SpawnOptions;
		child: FakeChild;
	}[] = [];
	const readMarkers = () =>
		fs.readdirSync(dir).filter((f) => f.startsWith("wfc-suite-queue-"));
	const readLog = () =>
		fs.existsSync(log)
			? fs
					.readFileSync(log, "utf8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l))
			: [];
	const buildOptions = (extra: object = {}) => ({
		queueDir: dir,
		queueLog: log,
		ledgerRoot: null,
		sessionId: "s1",
		worktree: { toplevel: dir, cwd: dir },
		tscLaunch: buildColdTsc(TSC_PEAK_MB),
		tscScope: false,
		capLogs: { landerLog: null, namedRunLog: null },
		gate: (): GateDenial | null => null,
		turn: () => true,
		sleepFn: () => new Promise<void>(noop),
		out: { write: () => true },
		err: { write: (s: string) => err.push(s) },
		signals,
		spawnFn: (command: string, args: string[], opts: SpawnOptions) => {
			const child = new FakeChild();
			spawned.push({ command, args, opts, child });
			return child;
		},
		...extra,
	});
	return {
		dir,
		signals,
		err,
		spawned,
		readMarkers,
		readLog,
		options: buildOptions,
	};
};

const fakeStream = () =>
	Object.assign(new EventEmitter(), { setEncoding: noop });

export class FakeChild extends EventEmitter {
	killed: string[] = [];
	stdout = fakeStream();
	stderr = fakeStream();
	stdio = [null, this.stdout, this.stderr, fakeStream()];
	kill(signal: string) {
		this.killed.push(signal);
		return true;
	}
	override emit(event: string | symbol, ...args: unknown[]) {
		const heard = super.emit(event, ...args);
		if (event === "exit") super.emit("close", ...args);
		return heard;
	}
}

export const tick = () => new Promise((r) => setImmediate(r));
