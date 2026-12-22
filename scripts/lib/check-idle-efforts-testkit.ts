import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { coreFile } from "./core-path-testkit.ts";
import { installGhStubServer } from "./gh-stub.ts";
import { spawnLoopHolder } from "./refill-loop-testkit.ts";
import { raiseHold } from "./repo-holds.js";
import { runInProcessAsync } from "./run-in-process.js";

const SCRIPT = path.resolve(__dirname, "..", "check-idle-efforts.js");
export const DAY = 24 * 60 * 60 * 1000;

export let dir: string;
export let home: string;

export const NOW = Date.parse("2026-10-30T12:00:00Z");
export const ago = (ms: number) => new Date(NOW - ms).toISOString();

export function buildCheckout(
	name: string,
	tracker: string,
	ledger: object[] = [],
) {
	const root = path.join(home, name);
	fs.mkdirSync(path.join(root, ".git"), { recursive: true });
	fs.mkdirSync(path.join(root, ".claude", "tmp", "markers", ".pick-next"), {
		recursive: true,
	});
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, tracker }),
	);
	fs.writeFileSync(
		path.join(
			root,
			".claude",
			"tmp",
			"markers",
			".pick-next",
			"dispatched.jsonl",
		),
		ledger.map((r) => `${JSON.stringify(r)}\n`).join(""),
	);
}

export const buildNode = (number: number, labels = ["takes:implement"]) => ({
	number,
	title: `issue ${number}`,
	createdAt: ago(10 * DAY),
	body: "",
	labels: { nodes: labels.map((name) => ({ name })) },
	blockedBy: { totalCount: 0, nodes: [] },
	subIssues: { nodes: [] },
});

const serveGh = installGhStubServer(`const fs = require("node:fs");
const path = require("node:path");
const field = (k) => (argv.find((a) => a.startsWith(k + "=")) || "").slice(k.length + 1);
const repo = field("owner") + "/" + field("name");
fs.appendFileSync(path.join(env.GH_STUB_DIR, "calls.log"), repo + "\\n");
const fx = JSON.parse(fs.readFileSync(path.join(env.GH_STUB_DIR, "fixture.json"), "utf8"));
if (!(repo in fx)) { err("HTTP 404: Could not resolve to a Repository\\n"); exit(1); }
out(JSON.stringify([{ data: { repository: { issues: { pageInfo: { hasNextPage: false }, nodes: fx[repo] } } } }]));
`);

function stubGh(issues: Record<string, ReturnType<typeof buildNode>[]>) {
	fs.writeFileSync(path.join(dir, "fixture.json"), JSON.stringify(issues));
	return serveGh(dir);
}

export async function runProgram(
	issues: Record<string, ReturnType<typeof buildNode>[]>,
	args: string[] = [],
	source = "startup",
) {
	const stub = stubGh(issues);
	const refill = path.join(dir, "refill");
	fs.mkdirSync(refill, { recursive: true });
	const env: NodeJS.ProcessEnv = {
		...process.env,
		...stub.env,
		HOME: home,
		WFC_REFILL_DIR: refill,
		CLAUDE_PROJECT_DIR: dir,
		GITHUB_ACTIONS: "",
		WFC_NOW: new Date(NOW).toISOString(),
	};
	delete env.WFC_DISPATCH_ROOT;
	delete env.WFC_REPO_ROOT;
	return runInProcessAsync(SCRIPT, args, {
		cwd: dir,
		env,
		stdin: JSON.stringify({ hook_event_name: "SessionStart", source }),
	});
}

export async function run(
	issues: Record<string, ReturnType<typeof buildNode>[]>,
	args?: string[],
	source?: string,
) {
	const r = await runProgram(issues, args, source);
	expect(r.status).toBe(0);
	const log = path.join(dir, "calls.log");
	return {
		out: `${r.stdout}${r.stderr}`,
		stdout: r.stdout,
		calls: fs.existsSync(log)
			? fs.readFileSync(log, "utf8").trim().split("\n")
			: [],
	};
}

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-efforts-test-"));
	home = path.join(dir, "home");
	fs.mkdirSync(home);
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export const STOP_LINE = `The refill loop is not running, so it serves no tracker. node ${coreFile("scripts/refill-loop.js")} start restarts it.`;

export const withLiveLoop = async (
	refill: string,
	body: () => Promise<void>,
) => {
	const holder = spawnLoopHolder(refill);
	try {
		await body();
	} finally {
		holder.kill();
	}
};

export const serveCore = () => {
	buildCheckout("core", "o/core");
	const refill = path.join(dir, "refill");
	fs.mkdirSync(refill, { recursive: true });
	fs.writeFileSync(
		path.join(refill, ".refill-loop-control.json"),
		JSON.stringify({
			scope: {
				mode: "normal",
				repos: [path.join(home, "core")],
			},
			runFrom: NOW,
		}),
	);
	return refill;
};

export const raiseCoreHold = (refill: string, kind: "probe" | "park") => {
	vi.stubEnv("WFC_REFILL_DIR", refill);
	raiseHold(path.join(home, "core"), {
		kind,
		act: "repair the checkout",
		issue: 1,
		clearCheck: kind === "probe" ? { probe: true } : { issueClosed: 1 },
		session: null,
		now: NOW,
	});
};

export const tearHoldStore = (refill: string) => {
	raiseCoreHold(refill, "park");
	const [store = ""] = fs.readdirSync(path.join(refill, "repo-holds"));
	fs.writeFileSync(path.join(refill, "repo-holds", store, "torn.json"), "{}");
};

export const DAMAGE: [string, (refill: string) => void, string[]][] = [
	[
		"a hold store",
		tearHoldStore,
		["torn.json: not a hold; lift its id or remove the file"],
	],
	[
		"the control file",
		(refill) =>
			fs.writeFileSync(path.join(refill, ".refill-loop-control.json"), "{"),
		[".refill-loop-control.json is damaged (", "until a start rewrites it"],
	],
	[
		"the state file",
		(refill) =>
			fs.writeFileSync(path.join(refill, ".refill-loop-state.json"), "{"),
		[
			".refill-loop-state.json is damaged (",
			"until its next write replaces it",
		],
	],
];

export const DAMAGE_SUMMARY =
	"WARN: 1 finding(s): a stopped loop, a damaged loop file, or a tracker with idle efforts or unread";
