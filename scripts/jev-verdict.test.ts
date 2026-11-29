// @vitest-environment node
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcess } from "./lib/run-in-process";

const require_ = createRequire(__filename);
const { logPath, previousLogPath } = require_("./lib/jev-log.js");
const jevTrial = require_("./lib/jev-trial.js");

const EMPTY_STAND = jevTrial.stand({ lines: [], verdicts: new Map() });
const TRIAL_START_MS = Date.parse(EMPTY_STAND.start);
const OUTAGE_START_MS = Date.parse(EMPTY_STAND.outageStart);
const OUTAGE_VOID_FROM_MS = Date.parse(
	(
		EMPTY_STAND.outageVoids.find((v: { why: string }) =>
			v.why.includes("#670"),
		) ?? {
			from: "",
		}
	).from,
);

/** #175's limb 1 is measured over the trial's first 20 sessions. */
const LIMB1_SESSIONS = 20;

const SCRIPT = path.join(__dirname, "jev-verdict.js");

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "jev-verdict-"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

interface Line {
	at: string;
	session?: string;
	outcome: string;
	messageHash?: string;
}

function writeLog(lines: Line[], file = logPath(dir)) {
	fs.writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
}

function buildFlag(messageHash: string, at = "2026-09-20T10:00:00.000Z"): Line {
	return { at, session: "abcdef0123456789", outcome: "flagged", messageHash };
}

function run(...args: string[]) {
	const res = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: { ...process.env, WFC_REPO_ROOT: dir, CLAUDE_PROJECT_DIR: dir },
	});
	return { ...res, out: `${res.stdout}${res.stderr}` };
}

describe("recording a verdict", () => {
	it("joins it to the flagged turn by hash", () => {
		writeLog([buildFlag("9cf2bbd42b4a")]);

		const { status, stdout } = run("9cf2bbd42b4a", "wrong");

		expect(status).toBe(0);
		expect(stdout).toContain("9cf2bbd42b4a: wrong");
		expect(jevTrial.readVerdicts(dir).get("9cf2bbd42b4a").verdict).toBe(
			"wrong",
		);
	});

	it("takes a unique prefix in place of the whole digest", () => {
		writeLog([buildFlag("9cf2bbd42b4a")]);

		expect(run("9cf2bb", "right").status).toBe(0);
		expect(jevTrial.readVerdicts(dir).get("9cf2bbd42b4a").verdict).toBe(
			"right",
		);
	});

	it("keeps the note the founder gave", () => {
		writeLog([buildFlag("9cf2bbd42b4a")]);

		run("9cf2bbd42b4a", "right", "it really was a choice");

		expect(jevTrial.readVerdicts(dir).get("9cf2bbd42b4a").note).toBe(
			"it really was a choice",
		);
	});

	it("names the verdict it replaces when one is corrected", () => {
		writeLog([buildFlag("9cf2bbd42b4a")]);
		run("9cf2bbd42b4a", "right");

		const { stdout } = run("9cf2bbd42b4a", "wrong");

		expect(stdout).toContain("right → wrong");
		expect(jevTrial.readVerdicts(dir).get("9cf2bbd42b4a").verdict).toBe(
			"wrong",
		);
	});

	it("finds a flag that a rotation moved out of the live log", () => {
		writeLog([buildFlag("aaaaaaaaaaaa")], previousLogPath(dir));
		writeLog([buildFlag("bbbbbbbbbbbb")]);

		expect(run("aaaaaaaaaaaa", "right").status).toBe(0);
	});
});

describe("what it refuses", () => {
	it("refuses a hash no flagged turn carries", () => {
		writeLog([buildFlag("9cf2bbd42b4a")]);

		const { status, out } = run("deadbeefcafe", "wrong");

		expect(status).toBe(1);
		expect(out).toContain("no flagged turn");
		expect(jevTrial.readVerdicts(dir).size).toBe(0);
	});

	it("refuses a prefix matching more than one flagged turn, giving the count and recording no verdict", () => {
		writeLog([buildFlag("abcdef000001"), buildFlag("abcdef000002")]);

		const { status, out } = run("abcdef", "wrong");

		expect(status).toBe(1);
		expect(out).toContain("matches 2 flagged turns");
		expect(jevTrial.readVerdicts(dir).size).toBe(0);
	});

	it("refuses a prefix too short to identify a turn", () => {
		writeLog([buildFlag("9cf2bbd42b4a")]);

		const { status, out } = run("9cf2", "wrong");

		expect(status).toBe(2);
		expect(out).toContain("at least 6 characters");
	});

	it("refuses a verdict outside right and wrong", () => {
		writeLog([buildFlag("9cf2bbd42b4a")]);

		const { status, out } = run("9cf2bbd42b4a", "unsure");

		expect(status).toBe(2);
		expect(out).toContain("right, wrong");
	});

	it("refuses to judge a turn that was never flagged", () => {
		writeLog([
			{
				at: "2026-09-20T10:00:00.000Z",
				outcome: "clear",
				messageHash: "c1c1c1c1c1c1",
			},
		]);

		expect(run("c1c1c1c1c1c1", "right").status).toBe(1);
	});
});

describe("--list", () => {
	it("marks a session that straddles the start line as pre-trial throughout, on limb 1", () => {
		const earlier = new Date(TRIAL_START_MS - 60_000).toISOString();
		const later = new Date(TRIAL_START_MS + 60_000).toISOString();
		writeLog([
			buildFlag("aaaaaaaaaaaa", earlier),
			buildFlag("bbbbbbbbbbbb", later),
		]);

		const { stdout } = run("--list");

		expect(stdout).not.toContain("limb1 trial");
	});

	it("says so where no flag has ever been raised", () => {
		expect(run("--list").stdout).toContain("no flagged turn on record");
	});

	it("marks each flag trial or pre-trial on limb 1, and says what it was judged", () => {
		const inTrial = new Date(TRIAL_START_MS + 60_000).toISOString();
		const earlier = new Date(TRIAL_START_MS - 60_000).toISOString();
		writeLog([
			{ ...buildFlag("aaaaaaaaaaaa", earlier), session: "older" },
			{ ...buildFlag("bbbbbbbbbbbb", inTrial), session: "newer" },
		]);
		run("bbbbbbbbbbbb", "wrong");

		const { stdout } = run("--list");

		expect(stdout).toContain("aaaaaaaaaaaa");
		expect(stdout).toContain("unjudged  (limb1 pre-trial,");
		expect(stdout).toContain("wrong  (limb1 trial,");
	});

	// #288
	it("marks a turn between OUTAGE_START and TRIAL_START as limb 2 evidence", () => {
		const between = new Date(OUTAGE_START_MS + 60_000).toISOString();
		writeLog([{ ...buildFlag("cccccccccccc", between), session: "straddler" }]);

		const { stdout } = run("--list");

		expect(stdout).toContain("(limb1 pre-trial, limb2 trial)");
	});

	it("marks a turn before OUTAGE_START as pre-trial on both limbs", () => {
		const before = new Date(OUTAGE_START_MS - 60_000).toISOString();
		writeLog([{ ...buildFlag("dddddddddddd", before), session: "earliest" }]);

		const { stdout } = run("--list");

		expect(stdout).toContain("(limb1 pre-trial, limb2 pre-trial)");
	});

	// #670
	it("marks a turn inside limb 2's billing-wall void as void on limb 2", () => {
		const at = new Date(OUTAGE_VOID_FROM_MS + 60_000).toISOString();
		writeLog([{ ...buildFlag("eeeeeeeeeeee", at), session: "walled" }]);

		const { stdout } = run("--list");

		expect(stdout).toContain("limb2 void)");
	});

	it("marks a trial session past limb 1's first-20 window as closed, not trial", () => {
		const lines = [];
		for (let i = 0; i < LIMB1_SESSIONS; i++) {
			const at = new Date(TRIAL_START_MS + (i + 1) * 60_000).toISOString();
			lines.push({
				...buildFlag(`${i}`.padStart(12, "0"), at),
				session: `s${i}`,
			});
		}
		const pastWindow = new Date(
			TRIAL_START_MS + (LIMB1_SESSIONS + 1) * 60_000,
		).toISOString();
		lines.push({
			...buildFlag("eeeeeeeeeeee", pastWindow),
			session: "s-past-window",
		});
		writeLog(lines);

		const { stdout } = run("--list");

		expect(stdout).toContain("eeeeeeeeeeee");
		expect(stdout).toContain("(limb1 closed, limb2 trial)");
	});
});
