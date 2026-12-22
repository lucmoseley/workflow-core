// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { heartbeatWriter } from "./lib/lander-files.js";
import {
	beat,
	commit,
	installLandingSandbox,
	landedAgo,
	MIN,
	markers,
	readIssues,
	stallTickets,
	supervise,
	tmp,
} from "./lib/supervise-landing-testkit.ts";

installLandingSandbox();

it("files one urgent bug stall ticket for a running lander whose main has stood 2 h with a queue ref waiting, and finds it current on the next pass", () => {
	commit("seed", 8 * 60 * MIN, "main");
	const tip = commit("work", 121 * MIN, "refs/heads/queue/work");
	beat({ batch: tip });

	const first = supervise();
	const second = supervise();

	expect(first.status, first.stderr).toBe(0);
	expect(first.stdout).toContain("Filed #100");
	expect(second.status, second.stderr).toBe(0);
	expect(second.stdout).toContain("stall ticket: #100 is open and current.\n");
	const [ticket, ...more] = stallTickets();
	expect(more).toEqual([]);
	expect(ticket.number).toBe(100);
	expect(ticket.labels.map((l: { name: string }) => l.name)).toEqual([
		"urgent",
		"bug",
		"takes:implement",
		"kind:ticket",
		"origin:lander-script",
	]);
	expect(ticket.body).toContain(`with \`queue/work at ${tip}\` waiting`);
	expect(ticket.body).toContain(`Batch under test: \`${tip}\``);
	expect(ticket.body).toContain("Standalone:");
});

it("leaves the stall ticket's body unchanged across passes while the lander's verdict keepalives beat between them (#5360)", () => {
	commit("seed", 8 * 60 * MIN, "main");
	const tip = commit("work", 121 * MIN, "refs/heads/queue/work");
	const beatAs = heartbeatWriter(
		path.join(markers(), ".queue-lander-heartbeat.json"),
	);
	fs.mkdirSync(markers(), { recursive: true });
	beatAs(tip);

	const first = supervise();
	const [filed] = stallTickets();
	beatAs();
	const second = supervise();

	expect(first.status, first.stderr).toBe(0);
	expect(first.stdout).toContain("Filed #100");
	expect(second.status, second.stderr).toBe(0);
	expect(second.stdout).toContain("stall ticket: #100 is open and current.\n");
	expect(stallTickets()[0].body).toBe(filed.body);
});

it("starts the queue lander and files the stall ticket too where main has stood 2 h with no lander running", () => {
	commit("seed", 8 * 60 * MIN, "main");
	commit("work", 121 * MIN, "refs/heads/queue/work");
	const tester = path.join(tmp, "tester.sh");
	fs.writeFileSync(tester, "#!/bin/sh\nexit 2\n");
	fs.chmodSync(tester, 0o755);

	const r = supervise(["--tester", tester]);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain("started the queue lander");
	expect(stallTickets()).toHaveLength(1);
});

it("files nothing on a push onto a main idle for hours (#3303)", () => {
	commit("seed", 8 * 60 * MIN, "main");
	commit("work", MIN, "refs/heads/queue/work");
	beat();

	const r = supervise();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe("");
	expect(readIssues()).toEqual([]);
});

it("files no stall ticket where the queue log has main landed within 2 h, though its tip is older", () => {
	commit("seed", 5 * 60 * MIN, "main");
	commit("work", 3 * 60 * MIN, "refs/heads/queue/work");
	beat();
	landedAgo(30 * MIN);

	const r = supervise();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).not.toContain("stall ticket");
	expect(stallTickets()).toEqual([]);
});
