// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildEnvSkippingPypdfProbe,
	initIn,
	initProgramIn,
	repo,
} from "./init-adopter-fixture.ts";
import {
	GH_LOGGED_OUT,
	GH_NOT_FOUND,
	type GhAnswer,
	readGhAnswer,
} from "./lib/gh-fake.ts";
import {
	buildPrintedAnswer,
	buildRefusedAnswer,
	stubGhRoutes,
} from "./lib/gh-stub.ts";

describe("the tracker step on a brand-new tracker (#716)", () => {
	const forbidden = readGhAnswer(
		path.join(__dirname, "lib/fixtures/gh/checks-forbidden.json"),
	);
	const firstLine = (a: GhAnswer) => a.stderr.split("\n")[0];

	interface Tracker {
		issue?: string;
		setDefault?: GhAnswer;
		list?: GhAnswer;
		sub?: GhAnswer;
		deps?: GhAnswer;
	}

	function adoptFrom(origin: string, tracker: Tracker, ...args: string[]) {
		return adoptFromWith(initIn, origin, tracker, ...args);
	}

	function adoptFromWith(
		run: typeof initIn,
		origin: string,
		{ issue = "7", setDefault, list, sub, deps }: Tracker,
		...args: string[]
	) {
		const { dir, git } = repo();
		git("remote", "add", "origin", origin);
		const log = path.join(dir, "gh-calls.log");
		fs.writeFileSync(log, "");
		const stub = stubGhRoutes(
			dir,
			{
				"repo set-default *": setDefault ?? buildPrintedAnswer(),
				"issue list *": list ?? buildPrintedAnswer(issue && `${issue}\n`),
				"*/sub_issues": sub ?? buildPrintedAnswer(),
				"*/dependencies/blocked_by": deps ?? buildPrintedAnswer(),
				"repos/*": buildPrintedAnswer(),
			},
			{ log },
		);
		const r = run(
			{ ...buildEnvSkippingPypdfProbe(), ...stub.env },
			dir,
			"--founder",
			"A Founder",
			...args,
		);
		const calls = fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
		return { r, calls };
	}

	const adopt = (tracker: Tracker, ...args: string[]) =>
		adoptFrom("https://github.com/acme/widget.git", tracker, ...args);

	it("points gh at the origin and probes the newest issue, never a hard-coded #1", () => {
		const { r, calls } = adoptFromWith(
			initProgramIn,
			"https://github.com/acme/widget.git",
			{ issue: "7" },
		);
		expect(r.status).toBe(0);
		expect(calls).toContain("repo set-default acme/widget");
		expect(r.stdout).toContain("gh       default repo set to acme/widget");
		expect(r.stdout).toContain(
			"probe    repos/acme/widget/issues/7/sub_issues: reachable",
		);
		expect(r.stdout).toContain(
			"probe    repos/acme/widget/issues/7/dependencies/blocked_by: reachable",
		);
		expect(calls.join("\n")).not.toContain("issues/1/");
	});

	it("prints one not-probed line where the tracker has no issue yet", () => {
		const { r, calls } = adopt({ issue: "" });
		expect(r.status).toBe(0);
		expect(r.stdout.split("\n").filter((l) => /sub.issues/.test(l))).toEqual([
			"probe    sub-issues, dependencies: not probed — the tracker has no issue yet",
		]);
		expect(calls.filter((c) => /sub_issues|blocked_by/.test(c))).toEqual([]);
		expect(r.stdout).toContain(
			"probe    repos/acme/widget/actions/runs?per_page=1: reachable",
		);
	});

	it.each([
		["403", forbidden],
		["410", buildRefusedAnswer("gh: Sub-issues are disabled (HTTP 410)")],
	])(
		"reads a %s as off for this owner, and any other error as gh's own message",
		(_, off) => {
			const { r } = adopt({ issue: "7", sub: off, deps: GH_NOT_FOUND });
			expect(r.stdout).toContain(
				"probe    repos/acme/widget/issues/7/sub_issues: off for this owner",
			);
			expect(r.stdout).toContain(
				`probe    repos/acme/widget/issues/7/dependencies/blocked_by: ${firstLine(GH_NOT_FOUND)}`,
			);
		},
	);

	it.each([
		["--dry-run", "would  gh repo set-default acme/widget"],
		["--no-tracker", "skipped the tracker — --no-tracker"],
	])("calls gh not at all under %s", (flag, line) => {
		const { r, calls } = adopt({ issue: "7" }, flag);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(line);
		expect(calls).toEqual([]);
	});

	it("prints gh's own message where set-default or the issue list fails", () => {
		const { r } = adopt({ setDefault: GH_LOGGED_OUT, list: GH_LOGGED_OUT });
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`FAILED gh repo set-default acme/widget: ${firstLine(GH_LOGGED_OUT)}`,
		);
		expect(r.stdout).toContain(
			`probe    sub-issues, dependencies: ${firstLine(GH_LOGGED_OUT)}`,
		);
	});

	it("skips set-default where no tracker resolves", () => {
		const { r, calls } = adoptFrom("https://gitlab.com/acme/widget.git", {
			issue: "7",
		});
		expect(r.stdout).toContain(
			"skipped gh repo set-default — no tracker resolves",
		);
		expect(calls.filter((c) => c.startsWith("repo "))).toEqual([]);
	});
});
