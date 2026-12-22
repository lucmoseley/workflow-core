// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { digestAt, readSnapshot } from "./census-digest.js";
import { denyOf } from "./decision-testkit.ts";
import {
	buildNewest,
	decideOn,
	faults,
	host,
	readDenyReason,
	run,
	setUpIssueClose,
	shared,
	verdict,
} from "./issue-close-testkit.ts";

setUpIssueClose();

describe("the census rows it reads", () => {
	const guardRel = "scripts/guard-one.sh";
	const lined = buildNewest("Done.\n**Outstanding:** none.");

	const git = (...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.email=t@t", "-c", "user.name=t", ...args],
			{ cwd: shared },
		);
	const commit = (body: string, message: string) => {
		fs.writeFileSync(path.join(shared, guardRel), body);
		git("add", "-A");
		git("commit", "-qm", message);
		git("update-ref", "refs/remotes/origin/main", "HEAD");
	};
	const reword = () =>
		commit("#!/bin/sh\necho rule one, reworded\n", "Reword the guard (#12)");

	beforeEach(() => {
		fs.mkdirSync(path.join(shared, "scripts"));
		commit("#!/bin/sh\necho rule one\n", "seed");
		fs.writeFileSync(
			path.join(shared, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[guardRel]: {
						digest: digestAt(readSnapshot(shared, "HEAD"), guardRel),
					},
				},
			}),
		);
		git("add", "-A");
		git("commit", "-qm", "anchor");
	});

	it("denies a close whose commit expired an un-re-anchored row, naming it and its re-anchor", () => {
		reword();
		const reason = readDenyReason("gh issue close 12", lined);
		expect(reason).toContain(
			"The census check refuses this close: gh issue close 12\n\n#12's commits changed",
		);
		expect(reason).toContain(`  ${guardRel}\n`);
		expect(reason).toContain(`--rebaseline --only ${guardRel}`);
		expect(reason).toContain('--reason "not planned"');
		expect(faults).toEqual([]);
	});

	it("denies a close over an expired row where its --comment cannot be read, and allows one over none (#8301)", () => {
		const close = 'gh issue close 12 --comment "$(cat close.md)"';
		expect(verdict(close)).toBe("allow");
		reword();
		expect(readDenyReason(close)).toContain(
			"The census check refuses this close: gh issue close 12",
		);
	});

	it('keeps the rows of "denies a close whose commit expired an un-re-anchored row" project paths where the core runs from another tree (#6310)', () => {
		reword();
		const reason = denyOf(
			run("gh issue close 12", lined, {
				corePaths: (text: string) =>
					text.replaceAll("scripts/", "/core/scripts/"),
			}),
		);
		expect(reason).toContain(`\n  ${guardRel}\n`);
		expect(reason).toContain(`--rebaseline --only ${guardRel} `);
		expect(reason).not.toContain(`/core/${guardRel}`);
	});

	it("denies a close whose commit changed only the core a measured wrapper composes (#3129)", () => {
		const wrapper = "scripts/guard-three.js";
		const core = path.join(shared, "scripts/lib/three.js");
		fs.mkdirSync(path.dirname(core));
		fs.writeFileSync(
			path.join(shared, wrapper),
			'const { decide } = require("./lib/three.js");\n',
		);
		fs.writeFileSync(core, "module.exports = { decide: () => null };\n");
		fs.writeFileSync(
			path.join(shared, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[wrapper]: {
						digest: digestAt(readSnapshot(shared, "HEAD"), wrapper),
					},
				},
			}),
		);
		git("add", "-A");
		git("commit", "-qm", "anchor the wrapper");
		fs.writeFileSync(
			core,
			'module.exports = { decide: () => ({ deny: "no" }) };\n',
		);
		git("commit", "-qam", "Deny in the core (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(readDenyReason("gh issue close 12", lined)).toContain(
			`  ${wrapper}\n`,
		);
	});

	const core = "scripts/lib/four.js";
	const lib = (name: string) => path.join(shared, "scripts/lib", name);
	const anchorCoreReachingDeeper = () => {
		fs.mkdirSync(lib(""));
		fs.writeFileSync(
			lib("four.js"),
			"module.exports = { decide: () => null };\n",
		);
		fs.writeFileSync(
			lib("four-host.js"),
			'const { refusal } = require("./deeper.js");\nmodule.exports = { buildHostPorts: () => ({ refusal }) };\n',
		);
		fs.writeFileSync(
			lib("deeper.js"),
			'module.exports = { refusal: () => readRuleTextOr("deep", "x") };\n',
		);
		fs.writeFileSync(
			lib("guard-cores.json"),
			JSON.stringify({
				PreToolUse: [
					{
						name: "four",
						core: "four.js",
						tools: "Bash",
						failure: "open",
						host: "four-host.js",
					},
				],
			}),
		);
		fs.mkdirSync(path.join(shared, "docs/agents/rules"), { recursive: true });
		fs.writeFileSync(
			path.join(shared, "docs/agents/rules/deep.txt"),
			"Deep.\n",
		);
		fs.writeFileSync(
			path.join(shared, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[core]: { digest: digestAt(readSnapshot(shared, "HEAD"), core) },
				},
			}),
		);
		git("add", "-A");
		git("commit", "-qm", "anchor the core");
	};

	it("denies a close whose commit reworded only a rule a measured core's host reaches through a deeper lib (#3167)", () => {
		anchorCoreReachingDeeper();
		fs.writeFileSync(
			path.join(shared, "docs/agents/rules/deep.txt"),
			"Deeper.\n",
		);
		git("commit", "-qam", "Reword the deep rule (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(readDenyReason("gh issue close 12", lined)).toContain(`  ${core}\n`);
	});

	it("denies a close whose commit changed only a module deep in a measured core's closure (#5943)", () => {
		anchorCoreReachingDeeper();
		fs.writeFileSync(
			path.join(shared, "docs/agents/rules/deeper.txt"),
			"Deeper.\n",
		);
		git("add", "-A");
		git("commit", "-qm", "Add the deeper rule");
		fs.writeFileSync(
			lib("deeper.js"),
			'module.exports = { refusal: () => readRuleTextOr("deeper", "x") };\n',
		);
		git("commit", "-qam", "Print the deeper rule (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(readDenyReason("gh issue close 12", lined)).toContain(`  ${core}\n`);
	});

	it("denies a close whose commit changed only the core manifest a measured core's host comes from (#5943)", () => {
		anchorCoreReachingDeeper();
		fs.writeFileSync(
			lib("guard-cores.json"),
			JSON.stringify({
				PreToolUse: [
					{ name: "four", core: "four.js", tools: "Bash", failure: "open" },
				],
			}),
		);
		git("commit", "-qam", "Drop the host (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(readDenyReason("gh issue close 12", lined)).toContain(`  ${core}\n`);
	});

	it("allows a close whose commit added a module no measured row reaches (#5943)", () => {
		anchorCoreReachingDeeper();
		fs.writeFileSync(lib("unrelated.js"), "module.exports = {};\n");
		git("add", "-A");
		git("commit", "-qm", "Add an unrelated module (#12)");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(verdict("gh issue close 12", lined)).toBe("allow");
		expect(faults).toEqual([]);
	});

	it("allows a close whose commit only cut comments, or cited another tracker", () => {
		commit("#!/bin/sh\n# why\necho rule one\n", "Explain the guard (#12)");
		commit("#!/bin/sh\necho rule two\n", "Reword the guard (gadgets#12)");
		expect(verdict("gh issue close 12", lined)).toBe("allow");
		expect(faults).toEqual([]);
	});

	it("walks only the commits since the issue was created, missing one dated before it (#5947)", () => {
		reword();
		expect(
			verdict(
				"gh issue close 12",
				buildNewest("Done.\n**Outstanding:** none.", {
					issue: { createdAt: "2050-01-01T00:00:00Z" },
				}),
			),
		).toBe("allow");
		expect(faults).toEqual([]);
	});

	it("misses a commit dated after the issue but reached only through one dated before it (#5947)", () => {
		fs.writeFileSync(path.join(shared, guardRel), "#!/bin/sh\necho reworded\n");
		git("add", "-A");
		execFileSync(
			"git",
			[
				"-c",
				"user.email=t@t",
				"-c",
				"user.name=t",
				"commit",
				"-qm",
				"Reword the guard (#12)",
			],
			{
				cwd: shared,
				env: { ...process.env, GIT_COMMITTER_DATE: "2060-01-01T00:00:00Z" },
			},
		);
		execFileSync(
			"git",
			[
				"-c",
				"user.email=t@t",
				"-c",
				"user.name=t",
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"skewed",
			],
			{
				cwd: shared,
				env: { ...process.env, GIT_COMMITTER_DATE: "2001-01-01T00:00:00Z" },
			},
		);
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(
			verdict(
				"gh issue close 12",
				buildNewest("Done.\n**Outstanding:** none.", {
					issue: { createdAt: "2050-01-01T00:00:00Z" },
				}),
			),
		).toBe("allow");
		expect(faults).toEqual([]);
	});

	it("fails open, recorded, where the issue gives no creation time to bound the walk (#5947)", () => {
		reword();
		expect(
			verdict(
				"gh issue close 12",
				buildNewest("Done.\n**Outstanding:** none.", {
					issue: { createdAt: "" },
				}),
			),
		).toBe("allow");
		expect(faults).toEqual([
			"the census reader gave no verdict on #12 — census rows unchecked: #12 gives no creation time to bound its commit walk (none)",
		]);
	});

	it("allows a close naming another repo, whose #12 these commits do not cite", () => {
		reword();
		expect(verdict("gh issue close 12 --repo other/repo", lined)).toBe("allow");
	});

	it("allows a not-planned close over an expired row", () => {
		reword();
		expect(verdict('gh issue close 12 --reason "not planned"')).toBe("allow");
	});

	it("returns the census's pass step, unrun, only where the whole close passes (#8253)", () => {
		const passed: number[] = [];
		const buildCensus = (n: number) => ({
			refusal: "",
			onPass: () => passed.push(n),
		});
		const decideWith = (landing: string) =>
			decideOn("gh issue close 12", lined, {
				census: buildCensus,
				landing: () => ({ refusal: landing }),
			});
		const refused = decideWith("#12's commit is not on origin/main.");
		expect(Object.keys(refused ?? {})).toEqual(["deny"]);
		const allowed = decideWith("");
		expect(passed).toEqual([]);
		if (!allowed || !("passSteps" in allowed)) throw new Error("no pass steps");
		for (const step of allowed.passSteps) step();
		expect(passed).toEqual([12]);
	});

	it("fails open, recorded, where the census read runs out of the budget", () => {
		reword();
		expect(
			verdict("gh issue close 12", lined, {
				census: (n: number, since: string) =>
					host().census(n, since, 0, shared),
			}),
		).toBe("allow");
		expect(faults).toEqual([
			"the census reader ran out of the guard's time budget on #12 — census rows unchecked",
		]);
	});

	it("denies on HEAD's anchors where only a neighbour's dirty copy is broken (#3521)", () => {
		reword();
		fs.writeFileSync(
			path.join(shared, "scripts/instruction-surface-anchors.json"),
			"{ not json",
		);
		expect(readDenyReason("gh issue close 12", lined)).toContain(
			`  ${guardRel}\n`,
		);
		expect(faults).toEqual([]);
	});

	const malform = (anchors: string) => {
		reword();
		fs.writeFileSync(
			path.join(shared, "scripts/instruction-surface-anchors.json"),
			anchors,
		);
		git("commit", "-qam", "Malform the anchors");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
	};

	it.each([
		[
			"{ not json",
			/scripts\/instruction-surface-anchors\.json will not parse: .*JSON/,
		],
		["[]", "scripts/instruction-surface-anchors.json is not a JSON object"],
		[
			'{"guards": []}',
			"scripts/instruction-surface-anchors.json's guards is not a JSON object",
		],
		[
			'{"guards": {"scripts/lib/x.js": {}}}',
			"scripts/instruction-surface-anchors.json gives scripts/lib/x.js no digest",
		],
		[
			'{"reachReads": 1}',
			"scripts/instruction-surface-anchors.json's reachReads is not a list of paths",
		],
	])(
		"denies a close over the committed anchors %s, naming the fault (#7998)",
		(anchors, why) => {
			malform(anchors);
			const reason = readDenyReason("gh issue close 12", lined);
			expect(reason).toContain(
				"The census check refuses this close: gh issue close 12\n\n#12's census check cannot run",
			);
			if (typeof why === "string") expect(reason).toContain(why);
			else expect(reason).toMatch(why);
			expect(faults).toEqual([]);
		},
	);

	it("fails open, recorded, where the issue is unread", () => {
		reword();
		expect(
			verdict('gh issue close 12 --comment "**Outstanding:** none."', {
				fail: true,
			}),
		).toBe("allow");
		expect(faults).toEqual([
			"could not read #12's issue — census rows unchecked",
			"could not read #12 — acceptance criteria unchecked",
		]);
	});
});
