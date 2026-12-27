// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";
import { buildLoadavgLine } from "./lib/proc-fake.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const HOLD = `const fs = require("node:fs");
const { holdForLoad } = require("./scripts/lib/cpu-sample.js");
let clock = 0;
Date.now = () => clock;
holdForLoad({
	sleepFn: async (ms) => {
		clock += ms;
		fs.appendFileSync("stub.log", "held\\n");
		if (fs.existsSync("stub-dip")) fs.copyFileSync("stub-dip", "stub-loadavg");
	},
}).then((clear) => process.exit(clear ? 0 : 75));
`;

function buildLoadedFixture({ dips }: { dips: boolean }) {
	const f = fixture();
	const at = (name: string) => path.join(f.root, name);
	const canary = "stub-canary";
	const runner = at("stub-loaded.sh");
	fs.writeFileSync(at("stub-hold.js"), HOLD);
	fs.writeFileSync(at(canary), "fails under the probe\n");
	fs.writeFileSync(at("stub-loadavg"), buildLoadavgLine(30));
	if (dips) fs.writeFileSync(at("stub-dip"), buildLoadavgLine(3));
	fs.writeFileSync(
		runner,
		`cd ${shellQuote(f.root)}
if [ -z "$1" ]; then echo whole >> stub.log; exit 0; fi
lock=0; [ -f .git/index.lock ] && lock=1
echo "canary lock=$lock" >> stub.log
node stub-hold.js || exit 75
if [ -n "$WFC_VERDICT_PROBE" ]; then echo " FAIL  $1"; exit 1; fi
`,
	);
	fs.writeFileSync(
		at(".claude/workflow-core.json"),
		JSON.stringify({
			commands: { test: `sh ${shellQuote(runner)}`, testCanary: canary },
		}),
	);
	vi.stubEnv("WFC_LOADAVG", at("stub-loadavg"));
	f.edit("a.txt", "mine\n");
	return f;
}

beforeEach(() => {
	vi.stubEnv("WFC_LOAD_CEILING", "24");
	vi.stubEnv("WFC_LOAD_NO_HOLD", undefined);
	vi.stubEnv("WFC_VERDICT_PROBE", undefined);
	return () => vi.unstubAllEnvs();
});

it("holds the pre-lock probe until load dips, then commits with no whole-suite run (#8612)", () => {
	const r = buildLoadedFixture({ dips: true }).commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["canary lock=0", "held", "canary lock=0"]);
	expect(r.out).toContain("the verdict probe waits here");
});

it("refuses a bad message before the probe holds for load (#8612)", () => {
	const f = buildLoadedFixture({ dips: false });
	fs.writeFileSync(
		path.join(f.root, ".husky/commit-msg"),
		'#!/usr/bin/env sh\necho "message refused" >&2\nexit 1\n',
		{ mode: 0o755 },
	);
	const r = f.commitPaths();
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.out).toContain("message refused");
	expect(r.runs).toEqual([]);
});

it("runs the whole suite where the pre-lock probe's hold runs out, and never holds the hook's own probe (#8612)", () => {
	const r = buildLoadedFixture({ dips: false }).commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.out).toMatch(
		/verdict probe: inconclusive, nothing recorded — the red run exited 75.*load1 still 30/,
	);
	expect(r.out).toContain("WFC_LOAD_NO_HOLD=1 asks for no load hold");
	const whole = r.runs.indexOf("whole");
	expect(r.runs.slice(0, 2)).toEqual(["canary lock=0", "held"]);
	expect(r.runs.slice(whole)).toEqual(["whole", "canary lock=1"]);
});
