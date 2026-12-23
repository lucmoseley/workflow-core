// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	buildAgentsBranch,
	buildJobRow,
	buildStopBranch,
	type Row,
	recorded,
} from "./agents-stop-fake.ts";
import { readJobStates, start } from "./arm-claude.js";
import {
	createArmClaudeFake,
	FAKE_VERSION,
	launchedJob,
} from "./arm-claude-fake.ts";
import { REFUSED_AUTH } from "./auth-status-fake.ts";
import { buildAnswerBranch, buildRecordedAnswer } from "./bg-launch-fake.ts";
import { spawnRaw } from "./child-spawn.js";
import { type StopOutcome, stopOn } from "./claude-stop.js";
import {
	buildVersionBranch,
	claudeLiveSkipReason,
	writeClaudeStub,
} from "./claude-stub.ts";
import { readClaudeVersionOrWhy } from "./claude-version.js";
import { launchAuthRefusal } from "./launch-auth.js";
import { noop } from "./noop.js";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "arm-claude-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const STOP_ID = recorded.stops.ok.id;
const NO_JOB_ID = recorded.stops.noJob.id;

const buildPortsOn = (spawn: typeof spawnRaw) => ({
	env: { ...process.env, PATH: process.env.PATH },
	claude: spawn,
	node: () => {
		throw new Error("no node program in a claude contract case");
	},
	clock: () => 0,
	now: () => 0,
	sleep: noop,
	out: noop,
	err: noop,
	hostRoot: () => dir,
});

const bgBranch = () => {
	const { stdout, stderr } = buildRecordedAnswer(launchedJob(1), "positional");
	return `if [ "$1" = "--bg" ]; then ${buildAnswerBranch({ status: 0, stdout, stderr })}; fi`;
};

interface Side {
	bin: string;
	spawn: typeof spawnRaw;
}

const stubSide = (rows: Row[] | null): Side => {
	const log = path.join(dir, "stops");
	const bin = writeClaudeStub(path.join(dir, "claude"), [
		buildVersionBranch(recorded.harness),
		buildAgentsBranch(rows),
		buildStopBranch(log, { [path.join(dir, "gone")]: "noJob" }),
		bgBranch(),
	]);
	return { bin, spawn: spawnRaw };
};

const fakeSide = (rows: Row[] | null): Side => {
	const fake = createArmClaudeFake({
		listing: () => rows,
		stop: (job) => (job === NO_JOB_ID ? "noJob" : "ok"),
	});
	return { bin: path.join(dir, "claude"), spawn: fake.spawn };
};

const ROWS = [
	buildJobRow("j-working", "working"),
	buildJobRow("j-done", "done"),
	buildJobRow("j-blocked", "blocked"),
];

const buildStopShape = (s: StopOutcome) => ({
	ok: s.ok,
	noJob: s.ok ? false : s.noJob,
});

const verdicts = (side: Side) => {
	const p = buildPortsOn(side.spawn);
	const version = readClaudeVersionOrWhy(side.bin, side.spawn);
	const seat = path.join(dir, "seat");
	fs.mkdirSync(seat, { recursive: true });
	const states = readJobStates(p, seat, side.bin);
	const stop = stopOn(seat, STOP_ID, side.bin, { spawn: side.spawn });
	const gone = stopOn(path.join(dir, "gone"), NO_JOB_ID, side.bin, {
		spawn: side.spawn,
	});
	const sandbox = path.join(dir, "sandbox");
	fs.mkdirSync(path.join(sandbox, "bin"), { recursive: true });
	const started = start(
		{ ...p, env: { ...process.env, CLAUDE_CODE_SESSION_ID: "" } },
		{
			id: "r1",
			arm: "A",
			rev: "r0",
			configDir: seat,
			pair: 1,
			task: "t1",
			run: 1,
			sandbox,
		},
		{ repo: dir, prompt: "/implement 1" },
		{ bin: side.bin, model: "opus", effort: "medium" },
	);
	return {
		version: "version" in version,
		states: states && [...states].map(([id, j]) => [id, j.state, j.kind]),
		stop: buildStopShape(stop),
		gone: buildStopShape(gone),
		job: started.ok ? started.record.job : started.why,
	};
};

describe.each([
	["a listing of the recorded states", ROWS],
	["an unreadable listing", null],
] as const)("%s", (_, rows) => {
	it("reads the same off the fake as off the recording", () => {
		const fromStub = verdicts(stubSide(rows));
		const fromFake = verdicts(fakeSide(rows));
		expect(fromFake).toEqual(fromStub);
		expect(fromStub.version).toBe(true);
		expect(fromStub.stop).toEqual({ ok: true, noJob: false });
		expect(fromStub.gone).toEqual({ ok: false, noJob: true });
		expect(fromStub.job).toBe(launchedJob(1));
		expect(fromStub.states === null).toBe(rows === null);
	});
});

it("leaves out a listed row that carries no state", () => {
	const side = fakeSide([
		{ id: "j-bare" },
		buildJobRow("j-working", "working"),
	]);
	const seat = path.join(dir, "seat");
	fs.mkdirSync(seat, { recursive: true });
	const states = readJobStates(buildPortsOn(side.spawn), seat, side.bin);
	expect(states && [...states.keys()]).toEqual(["j-working"]);
});

it("refuses each launch environment the auth fake refuses, as the stub's does", () => {
	for (const [, env] of REFUSED_AUTH)
		for (const side of [stubSide(ROWS), fakeSide(ROWS)])
			expect(
				launchAuthRefusal({
					bin: side.bin,
					env: { ...process.env, ...env },
					cwd: dir,
					bg: false,
					spawn: side.spawn,
				}),
			).toContain("would not bill the subscription");
});

it("prints no version for a binary named silent, as a stub exiting 1 does", () => {
	const silent = path.join(dir, "silent");
	writeClaudeStub(silent, []);
	const fake = createArmClaudeFake({ silent: [silent] });
	expect(readClaudeVersionOrWhy(silent, fake.spawn)).toEqual(
		readClaudeVersionOrWhy(silent, spawnRaw),
	);
});

it("prints its version in the harness's form", () => {
	const fake = createArmClaudeFake();
	expect(readClaudeVersionOrWhy("claude", fake.spawn)).toEqual({
		version: FAKE_VERSION,
	});
});

describe("against the real claude", () => {
	const skip = claudeLiveSkipReason();
	it.skipIf(skip !== undefined)(
		`reads the version, auth and listing as off the fake${skip ? ` (skipped: ${skip})` : ""}`,
		() => {
			const seat = path.join(dir, "seat");
			fs.mkdirSync(seat);
			const env = { ...process.env, CLAUDE_CONFIG_DIR: seat };
			const fake = createArmClaudeFake({ listing: () => [] });
			const read = (spawn: typeof spawnRaw) => {
				const states = readJobStates(buildPortsOn(spawn), seat, "claude");
				return {
					version: "version" in readClaudeVersionOrWhy("claude", spawn),
					auth: launchAuthRefusal({
						bin: "claude",
						env: { ...env, WFC_FAKE_AUTH_NO_LOGIN: "1" },
						cwd: dir,
						bg: false,
						spawn,
					}),
					listing: states && [...states.keys()],
				};
			};
			const live = read(spawnRaw);
			expect(read(fake.spawn)).toEqual(live);
			expect(live.version).toBe(true);
			expect(live.auth).toContain("the seat is not logged in");
		},
	);
});
