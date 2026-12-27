// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import { isQuietExplained } from "./lib/queue-alarms.js";
import { shellQuote } from "./lib/sh-quote.mts";
import { loadWorkflow } from "./lib/workflow-yaml-testkit.ts";

const workflow = loadWorkflow(
	path.join(ROOT, ".github/workflows/landing-quiet.yml"),
);
const job = workflow.jobs.quiet;
const step = job?.steps?.find((s) => s.run);
if (!step?.run)
	throw new Error("landing-quiet.yml's quiet job has no run step");
const script = step.run;
const quietHours = step.env?.QUIET_HOURS;

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "landing-quiet-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const runStep = (body: string | null, forceFailure = "") => {
	const payload = path.join(dir, "payload");
	fs.writeFileSync(payload, body ?? "");
	fs.writeFileSync(
		path.join(dir, "curl"),
		body === null
			? "#!/bin/sh\nexit 22\n"
			: `#!/bin/sh\ncat ${shellQuote(payload)}\n`,
		{ mode: 0o755 },
	);
	return spawnSync("bash", ["-eo", "pipefail", "-c", script], {
		encoding: "utf8",
		env: {
			PATH: process.env.PATH,
			WFC_CURL: path.join(dir, "curl"),
			GH_TOKEN: "token",
			GITHUB_API_URL: "https://api.github.test",
			GITHUB_REPOSITORY: "owner/repo",
			FORCE_FAILURE: forceFailure,
			QUIET_HOURS: String(quietHours),
		},
	});
};

const pushed = (hours: number) =>
	JSON.stringify([
		{ timestamp: new Date(Date.now() - hours * 3600 * 1000).toISOString() },
	]);

describe("landing-quiet.yml", () => {
	it("runs hourly, in the code repo alone", () => {
		expect(workflow.on?.schedule).toEqual([{ cron: "17 * * * *" }]);
		expect(job?.if).toContain("lucmoseley/workflow-core");
	});

	it("names the threshold it applies on the run page the notice links", () => {
		const hours = quietHours;
		expect(workflow.name).toContain(`${hours}h`);
		expect(job?.name).toContain(`${hours} hours`);
	});

	it.each([
		["resumed", 0, []],
		["launching", undefined, [{ launchedAt: 0 }]],
	])(
		"allows a %s loop the same hours before its ticket",
		(_name, until, launches) => {
			const span = Number(quietHours) * 3600 * 1000;
			const control =
				until === undefined ? null : { lastPause: { at: -2 * span, until } };
			const isHeldAt = (at: number) =>
				isQuietExplained(
					{ name: String(workflow.name), run: 1, at, count: 1 },
					{ control, launches },
				);
			expect([isHeldAt(span - 1), isHeldAt(span)]).toEqual([true, false]);
		},
	);

	it("passes on a push inside the 14 hours", () => {
		const run = runStep(pushed(13.9));
		expect(run.stderr).toBe("");
		expect(run.status).toBe(0);
	});

	it("fails past 14 hours, naming what to look at first", () => {
		const run = runStep(pushed(14.1));
		expect(run.status).toBe(1);
		expect(run.stdout).toContain("::error title=Landing quiet::");
		expect(run.stdout).toContain("wsl --list --running");
		expect(run.stdout).toContain("memcheck");
	});

	it("a forced failure fails a fresh landing, raising no stall", () => {
		const run = runStep(pushed(1), "true");
		expect(run.status).toBe(1);
		expect(run.stdout).toContain("::error title=Forced failure::");
		expect(run.stdout).not.toContain("Landing quiet");
	});

	it.each([
		["an API refusal", null],
		["an empty feed", "[]"],
	])("%s fails as a broken check, naming the way out", (_name, body) => {
		const run = runStep(body);
		expect(run.status).toBe(1);
		expect(run.stdout).toContain("::error title=Check broken, not a stall::");
		expect(run.stdout).toContain(
			"https://api.github.test/repos/owner/repo/activity",
		);
		expect(run.stdout).toContain("git log origin/main");
		expect(run.stdout).not.toContain("Landing quiet");
	});
});
