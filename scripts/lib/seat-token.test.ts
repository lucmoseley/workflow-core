// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSeatListing } from "./agent-liveness.js";
import { buildAgentsBranch } from "./agents-stop-fake.ts";
import { readJobStates } from "./arm-claude.js";
import { spawnRaw } from "./child-spawn.js";
import { writeClaudeStub } from "./claude-stub.ts";
import { keptSpawn } from "./kept-spawn.js";
import { noop } from "./noop.js";
import { writeExpiry as writeSeatExpiry } from "./seat-credentials-testkit.ts";
import { settleSeatTokens } from "./seat-token.mts";
import {
	buildTokenRefreshBranch,
	REFRESH_CALL,
	REFRESHED,
} from "./usage-probe-fake.ts";
import { waitUntil } from "./wait-for.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const WINDOW_MS = 300_000;
const FRESH_MS = 3_600_000;
const SETTLED_THEN_LISTED = [REFRESH_CALL, REFRESHED, "agents --json"];

let dir = "";
let seat = "";
let log = "";
let hold = "";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-token-"));
	log = path.join(dir, "calls");
	hold = path.join(dir, "hold");
	seat = makeSeat("seat");
	fs.writeFileSync(log, "");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function makeSeat(name: string) {
	const at = path.join(dir, name);
	fs.mkdirSync(at);
	return at;
}

const calls = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean);

function stubClaude(holdFile?: string) {
	const bin = writeClaudeStub(
		path.join(dir, "claude"),
		[
			buildTokenRefreshBranch(log, { delayS: 0.3, holdFile }),
			buildAgentsBranch([], {}, log),
		],
		1,
		log,
	);
	vi.stubEnv("WFC_CLAUDE_BIN", bin);
	return bin;
}

function stubHeldRefresh() {
	fs.writeFileSync(hold, "");
	stubClaude(hold);
}

const writeOauth = (oauth: object) =>
	fs.writeFileSync(
		path.join(seat, ".credentials.json"),
		JSON.stringify({ claudeAiOauth: oauth }),
	);

const writeExpiry = (expiresAt: number, at = seat) =>
	writeSeatExpiry(at, expiresAt);

describe("a seat whose token is due (#8421)", () => {
	it("has its refresh finish before agents starts", () => {
		stubClaude();
		writeExpiry(Date.now() - 60_000);
		expect(readSeatListing(seat, 10_000)).toEqual({ agents: [] });
		expect(calls()).toEqual(SETTLED_THEN_LISTED);
	});

	it("is settled on an odd timeout, whose half is no whole number", () => {
		stubClaude();
		writeExpiry(Date.now() - 60_000);
		expect(readSeatListing(seat, 5001)).toEqual({ agents: [] });
		expect(calls()).toEqual(SETTLED_THEN_LISTED);
	});

	it("is settled before a run-arm job listing", () => {
		const bin = stubClaude();
		writeExpiry(Date.now() - 60_000);
		const ports = {
			env: process.env,
			claude: spawnRaw,
			node: () => {
				throw new Error("no node program here");
			},
			clock: () => 0,
			now: () => 0,
			sleep: noop,
			out: noop,
			err: noop,
			hostRoot: () => dir,
		};
		expect(readJobStates(ports, seat, bin)).toEqual(new Map());
		expect(calls()).toEqual([
			...SETTLED_THEN_LISTED.slice(0, 2),
			"agents --json --all",
		]);
	});

	it("is not listed where no time is left to start its refresh", () => {
		stubClaude();
		writeExpiry(Date.now() - 60_000);
		expect(() => readSeatListing(seat, 1000)).toThrow(
			expect.objectContaining({ code: "ETIMEDOUT" }),
		);
		expect(calls()).toEqual([]);
	});

	it("keeps a slow refresh running past the settle's cap, and is still listed", async () => {
		stubHeldRefresh();
		writeExpiry(Date.now() - 60_000);
		expect(readSeatListing(seat, 10_000)).toEqual({ agents: [] });
		expect(calls()).toEqual([REFRESH_CALL, "agents --json"]);
		fs.rmSync(hold);
		await waitUntil("the refresh to finish", () =>
			expect(calls()).toContain(REFRESHED),
		);
	});
});

describe("the refresher of a due seat (#8549)", () => {
	// guess, #8549
	const ShortWaitMs = 1500;
	// guess, #8549
	const LongWaitMs = 20_000;
	// guess, #8549
	const LimitMs = 1000;
	// guess, #8564
	const ReleaseS = 0.3;
	const settle = (timeoutMs: number, limitMs?: number) =>
		settleSeatTokens([seat], { timeoutMs, limitMs });
	const releaseDuringNextSettle = () =>
		spawnRaw(
			"/bin/sh",
			["-c", '(sleep "$1"; rm "$2") &', "sh", String(ReleaseS), hold],
			{ stdio: "ignore", timeout: LongWaitMs },
		);

	it("is one process however many settles overlap, and a later settle waits for it", () => {
		stubHeldRefresh();
		writeExpiry(Date.now() - 60_000);
		expect(settle(ShortWaitMs).stillDue).toEqual([seat]);
		expect(calls()).toEqual([REFRESH_CALL]);
		releaseDuringNextSettle();
		settle(LongWaitMs);
		expect(calls()).toEqual([REFRESH_CALL, REFRESHED]);
	});

	it("is ended at its upper limit, and the seat is free for the next", () => {
		stubHeldRefresh();
		writeExpiry(Date.now() - 60_000);
		settle(LongWaitMs, LimitMs);
		expect(calls()).toEqual([REFRESH_CALL]);
		fs.rmSync(hold);
		settle(LongWaitMs);
		expect(calls()).toEqual([REFRESH_CALL, REFRESH_CALL, REFRESHED]);
	});
});

describe("which seats are settled, and when (#8421)", () => {
	function settle(
		dirs: string[],
		timeoutMs = 10_000,
		onSpawn: (args: string[]) => number = () => 0,
	) {
		let at = NOW;
		const runs: string[][] = [];
		const settled = settleSeatTokens(dirs, {
			bin: "claude",
			timeoutMs,
			now: () => at,
			spawn: (_file, args) => {
				const [, , , , limitS, , ...seats] = args;
				expect(limitS).toBe("120");
				runs.push(seats);
				at += onSpawn(seats);
				return {
					status: 0,
					signal: null,
					stdout: "",
					stderr: "",
					error: undefined,
				};
			},
		});
		return { runs, ...settled };
	}

	it.each([
		["past its expiry", -60_000, "0"],
		["inside the window", WINDOW_MS - 20_000, "0"],
		["about to enter the window", WINDOW_MS + 500, "0.6"],
	])("refreshes a token %s, after the wait it needs", (_, leftMs, delayS) => {
		writeExpiry(NOW + leftMs);
		expect(settle([seat])).toEqual({
			runs: [[seat, delayS]],
			unstarted: [],
			stillDue: [seat],
		});
	});

	it("leaves a fresh seat beside a due one alone", () => {
		const fresh = makeSeat("fresh");
		writeExpiry(NOW + FRESH_MS, fresh);
		writeExpiry(NOW);
		expect(settle([fresh, seat]).runs).toEqual([[seat, "0"]]);
	});

	it("names no seat still due once its token is renewed", () => {
		writeExpiry(NOW);
		const renew = () => {
			writeExpiry(NOW + FRESH_MS);
			return 0;
		};
		expect(settle([seat], 10_000, renew)).toEqual({
			runs: [[seat, "0"]],
			unstarted: [],
			stillDue: [],
		});
	});

	it("settles a seat that comes due while another is settling", () => {
		const next = makeSeat("next");
		writeExpiry(NOW);
		writeExpiry(NOW + WINDOW_MS + 3000, next);
		expect(settle([seat, next], 10_000, () => 3500).runs).toEqual([
			[seat, "0"],
			[next, "0"],
		]);
	});

	it("starts nothing where the wait into the window outlasts the time left", () => {
		writeExpiry(NOW + WINDOW_MS + 900);
		expect(settle([seat], 1500)).toEqual({
			runs: [],
			unstarted: [seat],
			stillDue: [],
		});
	});
});

describe("the command line (#8421)", () => {
	const run = (...args: string[]) =>
		keptSpawn("boundary").spawnSync(
			process.execPath,
			[path.join(__dirname, "seat-token.mts"), ...args],
			{ env: { ...process.env, CLAUDE_CONFIG_DIR: seat }, encoding: "utf8" },
		);

	it("exits 0 and says nothing on a fresh seat", () => {
		stubClaude();
		writeExpiry(Date.now() + FRESH_MS);
		const { status, stdout, stderr } = run();
		expect({ status, stdout, stderr }).toEqual({
			status: 0,
			stdout: "",
			stderr: "",
		});
		expect(calls()).toEqual([]);
	});

	it("exits 1 naming the seat whose token was not refreshed", () => {
		stubClaude();
		writeExpiry(Date.now() - 60_000);
		const { status, stderr } = run();
		expect(status).toBe(1);
		expect(stderr).toBe(
			`the token of ${seat} is still due: \`claude -p /usage\` did not refresh it\n`,
		);
		expect(calls()).toEqual(SETTLED_THEN_LISTED.slice(0, 2));
	});

	it("exits 2 with its usage on an unknown flag", () => {
		const { status, stderr } = run("--nope");
		expect(status).toBe(2);
		expect(stderr).toContain("usage: node");
	});
});

describe("a seat with nothing to refresh (#8421)", () => {
	const file = () => path.join(seat, ".credentials.json");
	it.each<[string, () => void]>([
		["a fresh token", () => writeExpiry(Date.now() + FRESH_MS)],
		["no credentials file", noop],
		["no config dir", () => fs.rmSync(seat, { recursive: true })],
		["credentials that are not JSON", () => fs.writeFileSync(file(), "{")],
		["credentials that are a list", () => fs.writeFileSync(file(), "[]")],
		["credentials that are a directory", () => fs.mkdirSync(file())],
		[
			"blanked tokens",
			() => writeOauth({ accessToken: "", refreshToken: "", expiresAt: 0 }),
		],
		[
			"an expiry that is no number",
			() => writeOauth({ refreshToken: "r", expiresAt: "soon" }),
		],
	])("lists %s with no refresh", (_, arrange) => {
		stubClaude();
		arrange();
		expect(readSeatListing(seat, 10_000)).toEqual({ agents: [] });
		expect(calls()).toEqual(["agents --json"]);
	});
});
