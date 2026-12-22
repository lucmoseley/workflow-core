// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSeatListing } from "./agent-liveness.js";
import { readJobStates } from "./arm-claude.js";
import { spawnRaw } from "./child-spawn.js";
import { noop } from "./noop.js";
import {
	REFRESH_WINDOW_MS,
	START_LAG_MS,
	settleSeatTokens,
} from "./seat-token.js";
import { shellQuote } from "./sh-quote.mts";
import { waitUntil } from "./wait-for.ts";

let dir = "";
let seat = "";
let log = "";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-token-"));
	seat = path.join(dir, "seat");
	log = path.join(dir, "calls");
	fs.mkdirSync(seat);
	fs.writeFileSync(log, "");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const calls = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean);

function stubClaude(statusS = "0.3") {
	const bin = path.join(dir, "claude");
	fs.writeFileSync(
		bin,
		`#!/bin/sh
say() { echo "$1 \${CLAUDE_CONFIG_DIR##*/}" >> ${shellQuote(log)}; }
case "$1" in
auth) say "auth start"; sleep ${statusS}; say "auth end" ;;
agents) say agents; echo '[]' ;;
esac
`,
		{ mode: 0o755 },
	);
	vi.stubEnv("WFC_CLAUDE_BIN", bin);
	return bin;
}

const writeOauth = (oauth: object, at = seat) =>
	fs.writeFileSync(
		path.join(at, ".credentials.json"),
		JSON.stringify({ claudeAiOauth: oauth }),
	);

const writeExpiry = (leftMs: number, at = seat) =>
	writeOauth(
		{ accessToken: "a", refreshToken: "r", expiresAt: Date.now() + leftMs },
		at,
	);

const FRESH_MS = REFRESH_WINDOW_MS + 600_000;

describe("a seat whose token is due", () => {
	it.each([
		["past its expiry", -60_000],
		["inside the refresh window", REFRESH_WINDOW_MS - 20_000],
	])("%s has auth status finish before agents starts", (_, leftMs) => {
		stubClaude();
		writeExpiry(leftMs);
		expect(readSeatListing(seat, 10_000)).toEqual({ agents: [] });
		expect(calls()).toEqual([
			"auth start seat",
			"auth end seat",
			"agents seat",
		]);
	});

	it("is settled before a run-arm job listing", () => {
		const bin = stubClaude();
		writeExpiry(-60_000);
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
			"auth start seat",
			"auth end seat",
			"agents seat",
		]);
	});

	it("is waited into the window where it is about to enter it", () => {
		const bin = stubClaude();
		const enters = Date.now() + 500;
		writeExpiry(REFRESH_WINDOW_MS + 500);
		settleSeatTokens([seat], { bin });
		expect(Date.now()).toBeGreaterThanOrEqual(enters);
		expect(calls()).toEqual(["auth start seat", "auth end seat"]);
	});

	it("is settled alone among fresh seats", () => {
		const bin = stubClaude();
		const fresh = path.join(dir, "fresh");
		fs.mkdirSync(fresh);
		writeExpiry(FRESH_MS, fresh);
		writeExpiry(-60_000);
		settleSeatTokens([fresh, seat], { bin });
		expect(calls()).toEqual(["auth start seat", "auth end seat"]);
	});

	it("keeps its slow refresh running past the timeout, and is still listed", async () => {
		stubClaude("3");
		writeExpiry(-60_000);
		expect(readSeatListing(seat, 4000)).toEqual({ agents: [] });
		expect(calls()).toEqual(["auth start seat", "agents seat"]);
		await waitUntil("the refresh to finish", () =>
			expect(calls()).toContain("auth end seat"),
		);
	});

	it("is settled by the command line, on the config dir in force", () => {
		stubClaude();
		writeExpiry(-60_000);
		execFileSync(process.execPath, [path.join(__dirname, "seat-token.js")], {
			env: { ...process.env, CLAUDE_CONFIG_DIR: seat },
		});
		expect(calls()).toEqual(["auth start seat", "auth end seat"]);
	});
});

describe("a seat with nothing to refresh", () => {
	const file = () => path.join(seat, ".credentials.json");
	it.each<[string, () => void]>([
		["a fresh token", () => writeExpiry(FRESH_MS)],
		[
			"a token just outside the window and the start lag",
			() => writeExpiry(REFRESH_WINDOW_MS + START_LAG_MS + 30_000),
		],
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
	])("lists %s with no auth status call", (_, arrange) => {
		stubClaude();
		arrange();
		expect(readSeatListing(seat, 10_000)).toEqual({ agents: [] });
		expect(calls()).toEqual(["agents seat"]);
	});
});
