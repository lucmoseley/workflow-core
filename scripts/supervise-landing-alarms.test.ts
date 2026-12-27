// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { REFILL_STATE_FILE } from "./lib/refill-dir.js";
import {
	commit,
	installLandingSandbox,
	MIN,
	markers,
	readIssues,
	runs,
	store,
	supervise,
	tmp,
	work,
} from "./lib/supervise-landing-testkit.ts";

installLandingSandbox();

it("files one urgent alarm ticket for two failed Landing quiet 14h runs at main's sha, and closes it, filing none, once main moves (#4772)", () => {
	const main = commit("seed", 15 * 60 * MIN, "main");
	const workflows = path.join(work, ".github", "workflows");
	fs.mkdirSync(workflows, { recursive: true });
	fs.writeFileSync(path.join(workflows, "landing-quiet.yml"), "");
	const buildFailed = (id: number, headSha: string) => ({
		databaseId: id,
		headBranch: "main",
		event: "schedule",
		conclusion: "failure",
		createdAt: new Date(Date.now() - (60 - id) * MIN).toISOString(),
		headSha,
	});
	fs.writeFileSync(runs, JSON.stringify([buildFailed(1, main)]));
	const first = supervise();
	fs.writeFileSync(
		runs,
		JSON.stringify([buildFailed(2, main), buildFailed(1, main)]),
	);
	const second = supervise();

	expect(first.status, first.stderr).toBe(0);
	expect(first.stdout).toContain("Filed #100");
	expect(second.status, second.stderr).toBe(0);
	const [ticket, ...more] = readIssues();
	expect(more).toEqual([]);
	expect(ticket.title).toBe(
		"Landing alarm red: an off-machine queue alarm failed since main last moved",
	);
	expect(ticket.labels.map((l: { name: string }) => l.name)).toContain(
		"urgent",
	);
	expect(ticket.body).toContain("- `Landing quiet 14h`: run 2, created ");
	expect(ticket.body).toContain("2 failed runs at this sha");

	const moved = commit("next", 0, "main");
	const after = supervise();

	expect(after.status, after.stderr).toBe(0);
	expect(after.stdout).toBe("alarm ticket: closed #100.\n");
	expect(readIssues()).toHaveLength(1);
	expect(readIssues()[0].closeComment).toBe(
		`\`main\` moved from \`${main}\` to \`${moved}\`.`,
	);
});

it.each([
	["landing-quiet.yml", 0],
	["queue-wait.yml", 1],
])(
	"with the refill loop paused, a red %s run files %i ticket(s) (#8287)",
	(file, filed) => {
		const main = commit("seed", 40 * 60 * MIN, "main");
		const workflows = path.join(work, ".github", "workflows");
		fs.mkdirSync(workflows, { recursive: true });
		fs.writeFileSync(path.join(workflows, file), "");
		fs.writeFileSync(
			runs,
			JSON.stringify([
				{
					databaseId: 1,
					headBranch: "main",
					event: "schedule",
					conclusion: "failure",
					createdAt: new Date(Date.now() - MIN).toISOString(),
					headSha: main,
				},
			]),
		);
		fs.writeFileSync(
			path.join(tmp, ".refill-loop-control.json"),
			JSON.stringify({ paused: { by: "founder", at: 5 } }),
		);

		const r = supervise();

		expect(r.status, r.stderr).toBe(0);
		expect(readIssues()).toHaveLength(filed);
	},
);

it("files no ticket for a red landing-quiet.yml run while the refill loop's state shows a launch in its 14 hours (#8609)", () => {
	const main = commit("seed", 15 * 60 * MIN, "main");
	const workflows = path.join(work, ".github", "workflows");
	fs.mkdirSync(workflows, { recursive: true });
	fs.writeFileSync(path.join(workflows, "landing-quiet.yml"), "");
	fs.writeFileSync(
		runs,
		JSON.stringify([
			{
				databaseId: 1,
				headBranch: "main",
				event: "schedule",
				conclusion: "failure",
				createdAt: new Date(Date.now() - MIN).toISOString(),
				headSha: main,
			},
		]),
	);
	fs.writeFileSync(
		path.join(tmp, REFILL_STATE_FILE),
		JSON.stringify({
			launches: [
				{
					root: "/elsewhere",
					issues: [1],
					prompt: "/implement 1",
					seat: "/seat",
					launchedAt: Date.now() - 60 * MIN,
					finishedAt: null,
					jobId: null,
				},
			],
		}),
	);

	const r = supervise();

	expect(r.status, r.stderr).toBe(0);
	expect(readIssues()).toEqual([]);
});

it("names an alarm read that fails and fails the pass, the queue's acts still made (#4772)", () => {
	commit("seed", 0, "main");
	const workflows = path.join(work, ".github", "workflows");
	fs.mkdirSync(workflows, { recursive: true });
	fs.writeFileSync(path.join(workflows, "queue-wait.yml"), "");
	fs.writeFileSync(runs, "not json");

	const r = supervise();

	expect(r.status).toBe(1);
	expect(r.stdout).toMatch(/^queue alarms: not read: /);
	expect(readIssues()).toEqual([]);
});

it("drops a torn alarm record, saying so, and closes the open alarm ticket where no alarm fires (#4772)", () => {
	commit("seed", 0, "main");
	const workflows = path.join(work, ".github", "workflows");
	fs.mkdirSync(workflows, { recursive: true });
	fs.writeFileSync(path.join(workflows, "landing-quiet.yml"), "");
	fs.writeFileSync(
		store,
		JSON.stringify([
			{
				number: 100,
				title:
					"Landing alarm red: an off-machine queue alarm failed since main last moved",
				state: "OPEN",
				labels: [],
				body: "",
			},
		]),
	);
	fs.mkdirSync(markers(), { recursive: true });
	fs.writeFileSync(path.join(markers(), ".landing-alarm-ticket.json"), "{");

	const r = supervise();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toMatch(
		/would not parse and is dropped\.\nalarm ticket: closed #100\.\n$/,
	);
	expect(readIssues()[0].closeComment).toBe(
		"No queue alarm fires; its record had torn.",
	);
	expect(
		fs.existsSync(path.join(markers(), ".landing-alarm-ticket.json")),
	).toBe(false);
});
