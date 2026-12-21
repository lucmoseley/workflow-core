// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeFaultyGit } from "./git-fault-fake.ts";
import {
	add,
	atomicityPerCase,
	commit,
	dir,
	edit,
	faults,
	git,
	headUnknown,
	hooksFileFor,
	looseObject,
	readFaultReasons,
	repo,
	run,
} from "./registry-atomicity-testkit.ts";

atomicityPerCase();

describe("what a broken HEAD does (mantahostels#2702)", () => {
	function unwiredAtHead(rel: string, body: string): void {
		fs.writeFileSync(path.join(repo, rel), body);
		git(repo, "add", "--", rel);
		git(repo, "commit", "-qm", "unwired");
	}

	it("allows a member whose HEAD blob is gone, rather than judging it new", () => {
		unwiredAtHead("scripts/check-orphan.js", "// no caller, no sibling\n");
		fs.rmSync(looseObject("HEAD:scripts/check-orphan.js"));
		edit("scripts/check-orphan.js", "// touched\n");
		expect(run(commit("scripts/check-orphan.js")).denied).toBe(false);
		expect(
			readFaultReasons().filter((r) => !r.includes("needle-drift")),
		).toEqual([]);
	});

	it("allows a new checker whose sibling test is in HEAD with its blob gone", () => {
		unwiredAtHead("scripts/check-fresh.test.ts", "// covered\n");
		fs.rmSync(looseObject("HEAD:scripts/check-fresh.test.ts"));
		add("scripts/check-fresh.js", "// new\n");
		edit(
			"scripts/caller.sh",
			"#!/usr/bin/env bash\nnode scripts/check-fresh.js\n",
		);
		expect(run(commit("scripts/check-fresh.js scripts/caller.sh")).denied).toBe(
			false,
		);
		expect(faults).toEqual([]);
	});

	it("leaves a member unjudged when HEAD's tree cannot be read at all", () => {
		unwiredAtHead("scripts/check-orphan.js", "// no caller, no sibling\n");
		fs.writeFileSync(looseObject("HEAD:scripts"), "not a git object");
		edit("scripts/check-orphan.js", "// touched\n");
		expect(run(commit("scripts/check-orphan.js")).denied).toBe(false);
		expect(readFaultReasons()).toContain(
			`git could not read HEAD's tree for scripts/check-orphan.js in ${repo} — that path was left unjudged and the commit allowed unchecked`,
		);
	});

	it("treats a wiring file it cannot read at HEAD as present", () => {
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		add("scripts/guard-new.test.ts", "// covered\n");
		add(
			"scripts/hook-registrations.test.ts",
			'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-new.sh",\n',
		);
		add(
			"scripts/guard-fire-needles.json",
			`${JSON.stringify({ guards: { "guard-new.sh": { needles: [] } } }, null, 2)}\n`,
		);
		expect(
			run(
				commit(
					"scripts/guard-new.sh scripts/guard-new.test.ts scripts/hook-registrations.test.ts scripts/guard-fire-needles.json",
				),
				repo,
				{},
				headUnknown("self-plugin/hooks/hooks.json"),
			).denied,
		).toBe(false);
		expect(readFaultReasons()).toEqual([
			`git could not read HEAD's tree for self-plugin/hooks/hooks.json in ${repo} — that wiring requirement was treated as met and the commit allowed unchecked`,
		]);
	});

	it("reads HEAD the same way from a subdirectory", () => {
		edit("scripts/check-existing.js", "// touched\n");
		expect(
			run(commit("check-existing.js"), path.join(repo, "scripts")).denied,
		).toBe(false);
	});

	it("records no fault when a registry is simply absent from HEAD", () => {
		git(repo, "rm", "-q", "--", "scripts/checker-registrations.test.ts");
		git(repo, "commit", "-qm", "drop the allowlist");
		fs.rmSync(path.join(repo, "scripts", "check-existing.js"));
		expect(run(commit("scripts/check-existing.js")).denied).toBe(false);
		expect(faults).toEqual([]);
	});
});

describe("judgeHookList's HEAD-side fail-opens (mantahostels#2702)", () => {
	const dropWithNeedleLeftBehind = () => {
		edit("self-plugin/hooks/hooks.json", hooksFileFor([]));
		return commit("self-plugin/hooks/hooks.json");
	};

	it("allows, saying so, when HEAD's hooks.json cannot be shown", () => {
		fs.writeFileSync(
			looseObject("HEAD:self-plugin/hooks/hooks.json"),
			"not a git object",
		);
		const v = run(dropWithNeedleLeftBehind());
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			`could not read HEAD's self-plugin/hooks/hooks.json in ${repo} — its hook-list change was allowed unchecked`,
		]);
	});

	it("allows, saying so, when HEAD's hooks.json registers no hook", () => {
		fs.writeFileSync(
			path.join(repo, "self-plugin", "hooks", "hooks.json"),
			`${JSON.stringify({ hooks: {} }, null, 2)}\n`,
		);
		git(repo, "add", "--", "self-plugin/hooks/hooks.json");
		git(repo, "commit", "-qm", "no hooks at HEAD");
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileFor(["scripts/guard-existing.sh", "scripts/guard-other.sh"]),
		);
		const v = run(commit("self-plugin/hooks/hooks.json"));
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			`HEAD's self-plugin/hooks/hooks.json in ${repo} registers no hook at all — its hook-list change was allowed unchecked`,
		]);
	});
});

describe("fail-opens no broken object reaches (mantahostels#2686)", () => {
	function gitShim(subcommand: string, want = ""): Record<string, string> {
		const shim = writeFaultyGit(
			{ every: want ? [subcommand, want] : [subcommand] },
			{ exit: 128 },
			{ under: dir },
		);
		return { WFC_GIT: shim.git };
	}

	it("treats a landing wiring file it cannot read as holding the wiring", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"scripts/checker-registrations.test.ts",
			'const CALLED_ELSEWHERE = { "check-new.js": "hand-only (#1)" };\n',
		);
		const at = path.join(repo, "scripts", "checker-registrations.test.ts");
		fs.chmodSync(at, 0o000);
		try {
			const v = run(
				commit(
					"scripts/check-new.js scripts/check-new.test.ts scripts/checker-registrations.test.ts",
				),
			);
			expect(v.denied).toBe(false);
			expect(readFaultReasons()).toEqual([
				`could not read the copy of scripts/checker-registrations.test.ts this commit lands in ${repo} — that wiring requirement was treated as met and the commit allowed unchecked`,
			]);
		} finally {
			fs.chmodSync(at, 0o644);
		}
	});

	it("treats a wiring file HEAD names but cannot show as holding the wiring", () => {
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		add("scripts/guard-new.test.ts", "// covered\n");
		add(
			"scripts/hook-registrations.test.ts",
			'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-new.sh",\n',
		);
		add(
			"scripts/guard-fire-needles.json",
			`${JSON.stringify({ guards: { "guard-new.sh": { needles: [] } } }, null, 2)}\n`,
		);
		fs.writeFileSync(
			looseObject("HEAD:self-plugin/hooks/hooks.json"),
			"not a git object",
		);
		const v = run(
			commit(
				"scripts/guard-new.sh scripts/guard-new.test.ts scripts/hook-registrations.test.ts scripts/guard-fire-needles.json",
			),
		);
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			`git could not show HEAD:self-plugin/hooks/hooks.json in ${repo} — that wiring requirement was treated as met and the commit allowed unchecked`,
		]);
	});

	it("treats a sibling test it cannot look up at HEAD as present", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/wire.sh", "#!/usr/bin/env bash\nnode scripts/check-new.js\n");
		const v = run(
			commit("scripts/check-new.js scripts/wire.sh"),
			repo,
			{},
			headUnknown("scripts/check-new.test.ts"),
		);
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			`git could not read HEAD's tree for scripts/check-new.test.ts in ${repo} — that sibling test was treated as present and the commit allowed unchecked`,
		]);
	});

	it("reads an allowlist it cannot look up at HEAD as no longer naming the member", () => {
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
		fs.rmSync(path.join(repo, "scripts", "check-existing.js"));
		const v = run(
			commit("scripts/check-existing.js"),
			repo,
			{},
			headUnknown("scripts/checker-registrations.test.ts"),
		);
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			`git could not read HEAD's tree for scripts/checker-registrations.test.ts in ${repo} — that registry was read as no longer naming the member, and the commit allowed unchecked`,
		]);
	});

	it("leaves a pathspec word unjudged when git cannot list what it names", () => {
		add("scripts/check-new.js", "// new\n");
		const v = run(commit("scripts/check-new.js"), repo, gitShim("ls-files"));
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			`git could not list tracked files under ${repo}/scripts/check-new.js in ${repo} — that pathspec word was left unjudged for mantahostels#2671`,
		]);
	});

	it("records the staged deletions it could not read, and judges the rest", () => {
		add("scripts/check-new.js", "// new\n");
		const v = run(
			commit("scripts/check-new.js"),
			repo,
			gitShim("diff", "--diff-filter=D"),
		);
		expect(v.denied).toBe(true);
		expect(readFaultReasons()).toEqual([
			`git could not read the staged deletions under ${repo}/scripts/check-new.js in ${repo} — a member this commit removes may have gone unjudged`,
		]);
	});

	it("allows a bare commit whose staged path list cannot be read", () => {
		fs.writeFileSync(path.join(repo, "scripts", "check-new.js"), "// new\n");
		git(repo, "add", "--", "scripts/check-new.js");
		const v = run('git commit -m "x"', repo, gitShim("diff"));
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			`git could not read the staged path list in ${repo} — that commit was allowed unchecked`,
		]);
	});

	it("allows a commit whose repository top level cannot be resolved", () => {
		add("scripts/check-new.js", "// new\n");
		const v = run(
			commit("scripts/check-new.js"),
			repo,
			gitShim("rev-parse", "--show-toplevel"),
		);
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			`could not resolve the top level of ${repo} — that commit was allowed unchecked`,
		]);
	});

	it("treats a wiring file it cannot look up in the index as holding the wiring", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"scripts/checker-registrations.test.ts",
			'const CALLED_ELSEWHERE = { "check-new.js": "hand-only (#1)" };\n',
		);
		git(
			repo,
			"add",
			"--",
			"scripts/check-new.js",
			"scripts/check-new.test.ts",
			"scripts/checker-registrations.test.ts",
		);
		const v = run('git commit -m "x"', repo, gitShim("ls-files", "--cached"));
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toContain(
			`could not read the copy of scripts/checker-registrations.test.ts this commit lands in ${repo} — that wiring requirement was treated as met and the commit allowed unchecked`,
		);
	});

	it("allows a hook-list change whose HEAD hooks.json cannot be parsed", () => {
		fs.writeFileSync(
			path.join(repo, "self-plugin", "hooks", "hooks.json"),
			"{ not json\n",
		);
		git(repo, "add", "--", "self-plugin/hooks/hooks.json");
		git(repo, "commit", "-qm", "unparseable settings at HEAD");
		edit("self-plugin/hooks/hooks.json", hooksFileFor([]));
		const v = run(commit("self-plugin/hooks/hooks.json"));
		expect(v.denied).toBe(false);
		expect(readFaultReasons()).toEqual([
			`could not read the hook registrations out of HEAD's self-plugin/hooks/hooks.json in ${repo} — its hook-list change was allowed unchecked`,
		]);
	});
});
