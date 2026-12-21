// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildToolCall, runCore } from "./guard-core-testkit.ts";
import {
	add,
	atomicityPerCase,
	commit,
	edit,
	git,
	hooksFileFor,
	hooksFileOf,
	looseObject,
	readFaultReasons,
	repo,
	run,
	type Verdict,
	withUnlistableCallers,
} from "./registry-atomicity-testkit.ts";

atomicityPerCase();

describe("what the review of mantahostels#2671 found", () => {
	it("still demands a needle for a new checker wired as a hook", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileFor(["scripts/guard-existing.sh", "scripts/check-new.js"]),
		);
		edit(
			"scripts/hook-registrations.test.ts",
			'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-existing.sh",\nid: "scripts/check-new.js",\n',
		);
		const v = run(
			commit(
				"scripts/check-new.js scripts/check-new.test.ts self-plugin/hooks/hooks.json scripts/hook-registrations.test.ts",
			),
		);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("Newly run");
		expect(v.reason).toContain("scripts/check-new.js");
	});

	it("allows when the object store is unreadable", () => {
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		add("scripts/guard-new.test.ts", "// covered\n");
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileFor(["scripts/guard-existing.sh", "scripts/guard-new.sh"]),
		);
		edit(
			"scripts/hook-registrations.test.ts",
			'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-new.sh",\n',
		);
		edit(
			"scripts/guard-fire-needles.json",
			`${JSON.stringify({ guards: { "guard-new.sh": { needles: [] } } }, null, 2)}\n`,
		);
		fs.chmodSync(path.join(repo, ".git", "objects"), 0o000);
		try {
			let verdict: Verdict | undefined;
			try {
				verdict = run(
					commit(
						"scripts/guard-new.sh scripts/guard-new.test.ts self-plugin/hooks/hooks.json scripts/hook-registrations.test.ts scripts/guard-fire-needles.json",
					),
				);
			} catch (e) {
				expect(String(e)).toMatch(/could not resolve a git dir/);
			}
			if (verdict) expect(verdict.denied).toBe(false);
		} finally {
			fs.chmodSync(path.join(repo, ".git", "objects"), 0o755);
		}
	});
});

describe("its row fails closed (#4128)", () => {
	const judged = (command: string) =>
		runCore(
			"guard-registry-atomicity",
			buildToolCall("Bash", { command }, { cwd: repo }),
			{ root: repo },
		);

	it("refuses a commit the core throws on, naming the fault", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		withUnlistableCallers(() => {
			const { output, logs } = judged(
				commit("scripts/check-new.js scripts/check-new.test.ts"),
			);
			expect(output?.permissionDecision).toBe("deny");
			expect(output?.permissionDecisionReason).toMatch(
				/^guard-registry-atomicity could not judge this call, and it fails closed: .*EACCES/,
			);
			expect(logs).toEqual([expect.stringMatching(/^core threw — refused: /)]);
		});
	});

	it("still allows a call it has no opinion on, beside that same unlistable directory", () => {
		withUnlistableCallers(() => {
			expect(judged("git status").output).toBeNull();
		});
	});
});

describe("what the review of mantahostels#2671 left open (mantahostels#2685)", () => {
	it("refuses a registration whose matcher moves with the pin table left behind", () => {
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileOf([
				{ matcher: "Bash|Read", script: "scripts/guard-existing.sh" },
			]),
		);
		const v = run(commit("self-plugin/hooks/hooks.json"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("Moved to another event or matcher");
		expect(v.reason).toContain("scripts/guard-existing.sh");
	});

	it("allows that move once the pin table lands with it", () => {
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileOf([
				{ matcher: "Bash|Read", script: "scripts/guard-existing.sh" },
			]),
		);
		edit(
			"scripts/hook-registrations.test.ts",
			'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-existing.sh",\nmatcher: "Bash|Read",\n',
		);
		expect(
			run(
				commit(
					"self-plugin/hooks/hooks.json scripts/hook-registrations.test.ts",
				),
			).denied,
		).toBe(false);
	});

	it("refuses a registration whose event moves with the pin table left behind", () => {
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileOf([
				{ event: "PostToolUse", script: "scripts/guard-existing.sh" },
			]),
		);
		const v = run(commit("self-plugin/hooks/hooks.json"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("Moved to another event or matcher");
		expect(v.reason).toContain("PostToolUse");
	});

	it("refuses a second registration told apart only by its arguments, naming it as newly run", () => {
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileOf([
				{ script: "scripts/guard-existing.sh" },
				{ script: "scripts/guard-existing.sh start" },
			]),
		);
		const v = run(commit("self-plugin/hooks/hooks.json"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("Newly run");
		expect(v.reason).toContain("scripts/guard-existing.sh start");
	});

	it("allows it once both registries carry the argument-keyed entry", () => {
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileOf([
				{ script: "scripts/guard-existing.sh" },
				{ script: "scripts/guard-existing.sh start" },
			]),
		);
		edit(
			"scripts/guard-fire-needles.json",
			`${JSON.stringify(
				{
					guards: {
						"guard-existing.sh": { needles: [] },
						"guard-existing.sh start": { needles: [] },
					},
				},
				null,
				2,
			)}\n`,
		);
		edit(
			"scripts/hook-registrations.test.ts",
			'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-existing.sh",\nid: "scripts/guard-existing.sh start",\n',
		);
		expect(
			run(
				commit(
					"self-plugin/hooks/hooks.json scripts/guard-fire-needles.json scripts/hook-registrations.test.ts",
				),
			).denied,
		).toBe(false);
	});

	it("allows a matcher move whose new value the pin table already spells", () => {
		fs.writeFileSync(
			path.join(repo, "scripts", "hook-registrations.test.ts"),
			'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-existing.sh",\nevent: "PreToolUse",\nmatcher: "Bash|Read",\n',
		);
		git(
			repo,
			"commit",
			"-qm",
			"repin first",
			"--",
			"scripts/hook-registrations.test.ts",
		);
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileOf([
				{ matcher: "Bash|Read", script: "scripts/guard-existing.sh" },
			]),
		);
		expect(run(commit("self-plugin/hooks/hooks.json")).denied).toBe(false);
	});

	it("takes a pin row naming the script alone for an argument-keyed registration", () => {
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileOf([
				{ script: "scripts/guard-existing.sh" },
				{ script: "scripts/guard-existing.sh start" },
			]),
		);
		edit(
			"scripts/guard-fire-needles.json",
			`${JSON.stringify(
				{
					guards: {
						"guard-existing.sh": { needles: [] },
						"guard-existing.sh start": { needles: [] },
					},
				},
				null,
				2,
			)}\n`,
		);
		expect(
			run(
				commit("self-plugin/hooks/hooks.json scripts/guard-fire-needles.json"),
			).denied,
		).toBe(false);
	});

	it("allows a hooks.json it cannot parse, rather than reading it as empty", () => {
		edit("self-plugin/hooks/hooks.json", "{ not json\n");
		expect(run(commit("self-plugin/hooks/hooks.json")).denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			"could not read the hook registrations out of the self-plugin/hooks/hooks.json this commit lands — its hook-list change was allowed unchecked",
		]);
	});

	it("refuses a newly run hook script wearing neither .sh nor .js, naming the script", () => {
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileOf([
				{ script: "scripts/guard-existing.sh" },
				{ script: "scripts/hook-plain" },
			]),
		);
		const v = run(commit("self-plugin/hooks/hooks.json"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("Newly run");
		expect(v.reason).toContain("scripts/hook-plain");
	});
});

describe("a checker this commit deletes (mantahostels#2685)", () => {
	function allowlistAtHead(): void {
		fs.writeFileSync(
			path.join(repo, "scripts", "checker-registrations.test.ts"),
			'const CALLED_ELSEWHERE = { "check-existing.js": "hand-only (#1)" };\n',
		);
		git(
			repo,
			"commit",
			"-qm",
			"allowlist",
			"--",
			"scripts/checker-registrations.test.ts",
		);
	}

	it("is refused while its CALLED_ELSEWHERE entry stays behind, naming the checker", () => {
		allowlistAtHead();
		fs.rmSync(path.join(repo, "scripts", "check-existing.js"));
		const v = run(commit("scripts/check-existing.js"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("CALLED_ELSEWHERE entry stays behind");
		expect(v.reason).toContain("scripts/check-existing.js");
	});

	it("is refused on the git rm route too", () => {
		allowlistAtHead();
		git(repo, "rm", "-q", "--", "scripts/check-existing.js");
		expect(run(commit("scripts/check-existing.js")).denied).toBe(true);
	});

	it("is allowed when the entry goes in the same commit", () => {
		allowlistAtHead();
		fs.rmSync(path.join(repo, "scripts", "check-existing.js"));
		edit(
			"scripts/checker-registrations.test.ts",
			"const CALLED_ELSEWHERE = {};\n",
		);
		expect(
			run(
				commit(
					"scripts/check-existing.js scripts/checker-registrations.test.ts",
				),
			).denied,
		).toBe(false);
	});

	it("demands the sibling test when a re-added checker's test goes in the same commit", () => {
		git(repo, "rm", "-q", "--", "scripts/check-existing.js");
		git(repo, "commit", "-qm", "drop it", "--", "scripts/check-existing.js");
		add("scripts/check-existing.js", "// back\n");
		fs.rmSync(path.join(repo, "scripts", "check-existing.test.ts"));
		const v = run(
			commit("scripts/check-existing.js scripts/check-existing.test.ts"),
		);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("no sibling test");
	});

	it("is refused when a rename carries it away from its allowlist entry", () => {
		allowlistAtHead();
		git(repo, "mv", "scripts/check-existing.js", "scripts/check-renamed.js");
		const v = run('git commit -m "x"');
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("CALLED_ELSEWHERE entry stays behind");
	});

	it("allows the deletion when the allowlist blob is corrupt", () => {
		allowlistAtHead();
		fs.writeFileSync(
			looseObject("HEAD:scripts/checker-registrations.test.ts"),
			"not a git object",
		);
		fs.rmSync(path.join(repo, "scripts", "check-existing.js"));
		expect(run(commit("scripts/check-existing.js")).denied).toBe(false);
	});

	it("never reads a deleted test file as a checker, whatever the allowlist says", () => {
		fs.writeFileSync(
			path.join(repo, "scripts", "check-existing.test.js"),
			"// covered\n",
		);
		fs.writeFileSync(
			path.join(repo, "scripts", "checker-registrations.test.ts"),
			'const CALLED_ELSEWHERE = { "check-existing.test.js": "hand-only (#1)" };\n',
		);
		git(repo, "add", "-A");
		git(repo, "commit", "-qm", "a test file the allowlist names");
		fs.rmSync(path.join(repo, "scripts", "check-existing.test.js"));
		expect(run(commit("scripts/check-existing.test.js")).denied).toBe(false);
	});

	it("is allowed when no allowlist entry ever named it", () => {
		fs.rmSync(path.join(repo, "scripts", "check-existing.js"));
		expect(run(commit("scripts/check-existing.js")).denied).toBe(false);
	});
});
