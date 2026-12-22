// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	COMMENT,
	DECISION,
	resolveTicketSandbox,
} from "./lib/resolve-ticket-testkit.ts";

const {
	put,
	read,
	setUp,
	run,
	readCalls,
	readWrites,

	claimed,

	untouched,
} = resolveTicketSandbox();

describe("the open sub-issues it refuses to strand (#3637)", () => {
	const buildChild = (
		number: number,
		kidState: string,
		repo = "acme/widgets",
	) => ({
		number,
		state: kidState,
		title: `child ${number}`,
		html_url: `https://github.com/${repo}/issues/${number}`,
	});

	it.each([
		["completed", COMMENT, DECISION],
		[
			"not planned",
			"Dropped.\n\n**Bound:** read the ticket.\n",
			[...DECISION, "--reason", "not planned"],
		],
	])(
		"refuses a %s close with an open child, naming it and the remedy",
		(_, comment, args) => {
			setUp();
			put("subs.json", [
				buildChild(535, "closed"),
				buildChild(536, "open"),
				buildChild(9, "open", "acme/other"),
			]);
			const r = run(args, comment);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534 has 2 open sub-issues");
			expect(r.stderr).toContain("#536 (child 536)");
			expect(r.stderr).toContain("acme/other#9 (child 9)");
			expect(r.stderr).not.toContain("#535");
			expect(r.stderr).toContain("takes:children");
			expect(r.stderr).toContain(
				"closing its last child through resolve-ticket.js moves it to takes:triage; a close elsewhere waits for the refill loop's next container sweep",
			);
			untouched();
		},
	);

	it("closes once every child is closed", () => {
		setUp();
		put("subs.json", [buildChild(535, "closed"), buildChild(536, "closed")]);
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	});
});

describe("the takes:children parent its close leaves childless (#6537)", () => {
	const buildKid = (number: number, kidState: string) => ({
		number,
		state: kidState,
		title: `child ${number}`,
		url: `https://api.github.com/repos/acme/widgets/issues/${number}`,
	});
	const readParentLabels = () =>
		(JSON.parse(read("parent.json")).labels as { name: string }[]).map(
			(l) => l.name,
		);

	it.each([
		[["takes:children"], "its last child has closed, so /triage decides"],
		[["takes:children", "kind:spec"], "spec-commits.js 528"],
	])(
		"retags a %j parent takes:triage in the same call, printing why",
		(labels, why) => {
			setUp({ parentLabels: labels });
			put("parent-subs.json", [buildKid(533, "closed"), buildKid(534, "open")]);
			const r = run([]);
			expect(r.status).toBe(0);
			expect(readParentLabels()).toEqual([
				...labels.filter((l) => l !== "takes:children"),
				"takes:triage",
			]);
			expect(r.stdout).toContain("parent #528: takes:children → takes:triage");
			expect(r.stdout).toContain(why);
		},
	);

	it("takes the child it just closed as closed where the sub-issue read still lists it open", () => {
		setUp({ parentLabels: ["takes:children"] });
		put("parent-subs.json", [buildKid(534, "open")]);
		put("parent-subs-stale", "");
		expect(run([]).status).toBe(0);
		expect(readParentLabels()).toEqual(["takes:triage"]);
	});

	it("leaves a parent that still has another open child", () => {
		setUp({ parentLabels: ["takes:children"] });
		put("parent-subs.json", [buildKid(533, "open"), buildKid(534, "open")]);
		const r = run([]);
		expect(r.status).toBe(0);
		expect(readParentLabels()).toEqual(["takes:children"]);
		expect(readWrites().filter((c) => c.startsWith("issue edit"))).toEqual([]);
	});

	it("leaves a parent that is no container", () => {
		setUp({ parentLabels: ["takes:triage"] });
		put("parent-subs.json", [buildKid(534, "open")]);
		expect(run([]).status).toBe(0);
		expect(readCalls().some((c) => c.includes("528/sub_issues"))).toBe(false);
	});

	it("exits 1 after the close where the parent's repo cannot be read, saying it was not retagged", () => {
		setUp({ parentLabels: ["takes:children"] });
		const issue = JSON.parse(read("issue.json"));
		put("issue.json", {
			...issue,
			parent_issue_url: "https://api.github.com/acme/528",
		});
		const r = run([]);
		expect(r.status).toBe(1);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
		expect(readParentLabels()).toEqual(["takes:children"]);
		expect(r.stderr).toContain(
			"its repo could not be read, so it was not retagged",
		);
	});

	it("exits 1 after the close where the parent's children cannot be read, printing the retag to run", () => {
		setUp({ parentLabels: ["takes:children"] });
		put("parent-subs-fail", "");
		const r = run([]);
		expect(r.status).toBe(1);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
		expect(readParentLabels()).toEqual(["takes:children"]);
		expect(r.stderr).toContain(
			"gh issue edit 528 --repo acme/widgets --add-label takes:triage --remove-label takes:children",
		);
		expect(claimed()).toBe(false);
	});
});
