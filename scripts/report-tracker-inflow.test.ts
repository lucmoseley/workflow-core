// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stubGhScript } from "./lib/gh-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { MARKERS_REL } from "./lib/marker-root.js";

const SCRIPT = path.join(__dirname, "report-tracker-inflow.mts");
const TITLE = "Tracker inflow is far above its rate";
const STAMP = ".tracker-inflow-read";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-10T12:00:00Z");
const iso = (t: number) => new Date(t).toISOString();

let home: string;
let repo: string;
let markers: string;

const pluginRepo = defineTemplate((dir) => {
	fs.mkdirSync(path.join(dir, ".claude-plugin"), { recursive: true });
	execFileSync("git", ["init", "-q", dir]);
	fs.writeFileSync(
		path.join(dir, ".claude-plugin", "plugin.json"),
		JSON.stringify({ name: "workflow-core" }),
	);
	fs.mkdirSync(path.join(dir, "scripts"));
	fs.writeFileSync(path.join(dir, "scripts", "foo.js"), "");
	execFileSync("git", ["add", "scripts/foo.js"], { cwd: dir });
});

beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-inflow-"));
	repo = pluginRepo.instantiate(path.join(home, "repo"));
	markers = path.join(repo, MARKERS_REL);
	fs.mkdirSync(markers, { recursive: true });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

interface Fixture {
	day: number;
	trailing: number;
	created?: { title: string; labels: string[] }[];
	open?: { number: number; title: string }[];
	closed?: { title: string; closedAt: number }[];
	searchFails?: boolean;
}

function stubGh(fx: Fixture) {
	const argv = path.join(home, "gh-argv.log");
	const data = path.join(home, "gh-data.json");
	const dayStart = iso(NOW - DAY).slice(0, 19);
	const tracking = [
		...(fx.open ?? []).map((o) => ({
			...o,
			labels: [{ name: "takes:wayfinder" }],
			closedAt: null,
		})),
		...(fx.closed ?? []).map((c, i) => ({
			number: 100 - i,
			title: c.title,
			labels: [],
			closedAt: iso(c.closedAt),
		})),
	];
	fs.writeFileSync(
		data,
		JSON.stringify({
			...fx,
			dayStart,
			tracking,
			openRows: tracking.filter((t) => t.closedAt === null),
			created: (fx.created ?? []).map((c) => ({
				title: c.title,
				labels: c.labels.map((name) => ({ name })),
			})),
		}),
	);
	const script = `#!/usr/bin/env node
const fs = require("node:fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argv)}, a.join(" ") + "\\n");
const d = JSON.parse(fs.readFileSync(${JSON.stringify(data)}, "utf8"));
const out = (v) => process.stdout.write(typeof v === "string" ? v : JSON.stringify(v));
if (a[0] === "repo" && a[1] === "view") out({ nameWithOwner: "o/r" });
else if (a[0] === "api" && a.includes("search/issues")) {
	if (d.searchFails) { process.stderr.write("HTTP 502: Bad Gateway\\n"); process.exit(1); }
	const q = a.find((x) => x.startsWith("q=")) ?? "";
	out({ total_count: q.includes("created:" + d.dayStart) ? d.day : d.trailing, incomplete_results: false, items: [] });
} else if (a[0] === "issue" && a[1] === "list") {
	if (a.includes("--search")) out(d.created);
	else if (a.includes("all")) out(d.tracking);
	else out(d.openRows);
} else if (a[0] === "issue" && a[1] === "view") out("an older body");
else if (a[0] === "issue" && a[1] === "create") out("https://github.com/o/r/issues/999\\n");
`;
	const bodyLog = path.join(home, "issue-body-argv.log");
	const bodyScript = path.join(home, "issue-body.js");
	fs.writeFileSync(
		bodyScript,
		`require("node:fs").appendFileSync(${JSON.stringify(bodyLog)}, process.argv.slice(2).join(" ") + "\\n");`,
	);
	const read = (f: string) =>
		fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
	return {
		env: { ...stubGhScript(home, script).env, WFC_ISSUE_BODY: bodyScript },
		calls: () => read(argv),
		creates: () =>
			read(argv)
				.split("\n")
				.filter((l) => l.startsWith("issue create")),
		bodyCalls: () => read(bodyLog),
	};
}

const config = () => path.join(home, "config");

const run = (gh: { env: Record<string, string> }, args: string[] = []) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: repo,
		encoding: "utf8",
		env: {
			...process.env,
			...gh.env,
			CLAUDE_PROJECT_DIR: repo,
			CLAUDE_CONFIG_DIR: config(),
			WFC_CLAUDE_CONFIG_A: config(),
			WFC_CLAUDE_CONFIG_B: config(),
			WFC_CLAUDE_CONFIG_C: config(),
			WFC_NOW: iso(NOW),
		},
	});

const FLOOD = {
	day: 300,
	trailing: 14 * 50,
	created: [
		{ title: "`foo.js` drops a line", labels: ["origin:found-in-passing"] },
		{ title: "foo.js misreads a stamp", labels: ["origin:found-in-passing"] },
		{ title: "Lander dropped a commit", labels: ["origin:lander"] },
	],
};

describe("--dry-run", () => {
	it("prints the two counts, the multiple and the verdict from the two windows' searches, and files nothing", () => {
		const gh = stubGh({ day: 60, trailing: 14 * 40 });
		const r = run(gh, ["--dry-run"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"60 issue(s) created in o/r in the 24 h to 2026-12-10 12:00 UTC; 560 in the 14 days before, a mean of 40.0 a day; 1.5 ×. Not tripped",
		);
		expect(r.stdout).toContain("Dry run; nothing filed.");
		expect(gh.creates()).toEqual([]);
		expect(gh.calls()).toContain(
			"q=repo:o/r is:issue created:2026-12-09T12:00:00Z..2026-12-10T12:00:00Z",
		);
		expect(gh.calls()).toContain(
			"q=repo:o/r is:issue created:2026-11-25T12:00:00Z..2026-12-09T11:59:59Z",
		);
	});
});

describe("filing", () => {
	it("files one takes:wayfinder issue on a trip with none open, breaking the 24 h down by origin label and title area", () => {
		const gh = stubGh(FLOOD);
		const r = run(gh);
		expect(r.stdout).toContain("6.0 ×. Tripped");
		expect(r.stdout).toContain("Filed https://github.com/o/r/issues/999");
		expect(gh.creates()).toHaveLength(1);
		expect(gh.creates()[0]).toContain(`--title ${TITLE}`);
		expect(gh.creates()[0]).toContain("--label takes:wayfinder");
		const create = gh.calls().split("issue create --title")[1] ?? "";
		expect(create).toContain("| `origin:found-in-passing` | 2 |");
		expect(create).toContain("| `origin:lander` | 1 |");
		expect(create).toContain("| `foo` | 2 |");
		expect(create).toContain("| (no area) | 1 |");
	});

	it("refreshes the open issue and files nothing new", () => {
		const gh = stubGh({ ...FLOOD, open: [{ number: 42, title: TITLE }] });
		const r = run(gh);
		expect(r.stdout).toContain("Refreshed #42.");
		expect(gh.creates()).toEqual([]);
		expect(gh.bodyCalls()).toContain("replace 42");
	});

	it("reads the last close from the tracker, filing nothing inside its window", () => {
		const gh = stubGh({
			...FLOOD,
			closed: [{ title: TITLE, closedAt: NOW - 2 * HOUR }],
		});
		const r = run(gh);
		expect(r.stdout).toContain("was closed at 2026-12-10 10:00 UTC");
		expect(gh.creates()).toEqual([]);
	});
});

describe("at most hourly", () => {
	it("reads nothing with a stamp younger than an hour", () => {
		fs.writeFileSync(path.join(markers, STAMP), iso(NOW - HOUR / 2));
		const gh = stubGh(FLOOD);
		const r = run(gh);
		expect(r.stdout).toContain("under an hour ago; nothing read.");
		expect(gh.calls()).toBe("");
	});

	it("reads again once the stamp is an hour old, and stamps the reading", () => {
		fs.writeFileSync(path.join(markers, STAMP), iso(NOW - HOUR));
		const gh = stubGh({ day: 1, trailing: 14 });
		run(gh);
		expect(gh.calls()).toContain("search/issues");
		expect(fs.readFileSync(path.join(markers, STAMP), "utf8")).toBe(iso(NOW));
	});
});

describe("fails open, recorded", () => {
	it("files nothing and logs the error when a search call fails", () => {
		const gh = stubGh({ ...FLOOD, searchFails: true });
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("FAILED OPEN:");
		expect(gh.creates()).toEqual([]);
		expect(readGuardErrorsLog(config())).toContain("report-tracker-inflow");
	});
});

describe("the command line", () => {
	it("refuses an unknown flag with its usage, reading nothing", () => {
		const gh = stubGh(FLOOD);
		const r = run(gh, ["--bogus"]);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("usage: node");
		expect(gh.calls()).toBe("");
	});
});

describe("in an adopter", () => {
	it("files in the host's tracker, every core citation qualified", () => {
		fs.writeFileSync(
			path.join(repo, ".claude-plugin", "plugin.json"),
			JSON.stringify({ name: "mantahostels" }),
		);
		const gh = stubGh(FLOOD);
		run(gh);
		const body = gh.calls().split("issue create --title")[1] ?? "";
		expect(body).toContain("(workflow-core#7298)");
		expect(body).not.toMatch(/(?<![\w$&{#])#\d+/);
	});
});
