// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	add,
	atomicityPerCase,
	buildNoCallerLine,
	CORE_HOOK_FILES,
	commit,
	edit,
	git,
	hooksFileFor,
	readFaultReasons,
	repo,
	run,
	wireCoreHook,
	withUnlistableCallers,
} from "./registry-atomicity-testkit.ts";

atomicityPerCase();

describe("a new checker", () => {
	it("is refused when nothing calls it and it has no sibling test, naming the self-plugin file and the test path it expects (#2457)", () => {
		add("scripts/check-new.js", "// new\n");
		const v = run(commit("scripts/check-new.js"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain(
			buildNoCallerLine("self-plugin/hooks/hooks.json"),
		);
		expect(v.reason).not.toContain(".claude/settings.json");
		expect(v.reason).toContain("scripts/check-new.{test,spec}.");
	});

	it("counts a .spec.ts sibling as its test", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.spec.ts", "// covered\n");
		add("scripts/wire.sh", "#!/usr/bin/env bash\nnode scripts/check-new.js\n");
		expect(
			run(
				commit(
					"scripts/check-new.js scripts/check-new.spec.ts scripts/wire.sh",
				),
			).denied,
		).toBe(false);
	});

	it("counts a self-plugin hooks.json registration as its caller (#2457)", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		wireCoreHook("check-new.js");
		const v = run(
			commit(
				`scripts/check-new.js scripts/check-new.test.ts ${CORE_HOOK_FILES}`,
			),
		);
		expect(v.reason).not.toContain("no caller");
		expect(v.denied).toBe(false);
	});

	it("is allowed when its caller and its sibling test land with it", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		add("scripts/wire.sh", "#!/usr/bin/env bash\nnode scripts/check-new.js\n");
		expect(
			run(
				commit(
					"scripts/check-new.js scripts/check-new.test.ts scripts/wire.sh",
				),
			).denied,
		).toBe(false);
	});

	it("is refused when the caller line is written but left out of the pathspec", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"scripts/caller.sh",
			"#!/usr/bin/env bash\nnode scripts/check-existing.js\nnode scripts/check-new.js\n",
		);
		const v = run(commit("scripts/check-new.js scripts/check-new.test.ts"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("no caller");
	});

	it("is allowed once that caller file joins the same pathspec", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"scripts/caller.sh",
			"#!/usr/bin/env bash\nnode scripts/check-existing.js\nnode scripts/check-new.js\n",
		);
		expect(
			run(
				commit(
					"scripts/check-new.js scripts/check-new.test.ts scripts/caller.sh",
				),
			).denied,
		).toBe(false);
	});

	it("takes a CALLED_ELSEWHERE entry landing in the same commit as the escape", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"scripts/checker-registrations.test.ts",
			'const CALLED_ELSEWHERE = { "check-new.js": "hand-only (#1)" };\n',
		);
		expect(
			run(
				commit(
					"scripts/check-new.js scripts/check-new.test.ts scripts/checker-registrations.test.ts",
				),
			).denied,
		).toBe(false);
	});

	it("does not take that entry when it is left out of the pathspec", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"scripts/checker-registrations.test.ts",
			'const CALLED_ELSEWHERE = { "check-new.js": "hand-only (#1)" };\n',
		);
		expect(
			run(commit("scripts/check-new.js scripts/check-new.test.ts")).denied,
		).toBe(true);
	});

	it("is allowed when a caller already committed at HEAD names it", () => {
		edit(
			"scripts/caller.sh",
			"#!/usr/bin/env bash\nnode scripts/check-existing.js\nnode scripts/check-new.js\n",
		);
		git(repo, "commit", "-qm", "caller first", "--", "scripts/caller.sh");
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		expect(
			run(commit("scripts/check-new.js scripts/check-new.test.ts")).denied,
		).toBe(false);
	});

	it("judges a check-*.mts as a checker, and takes a .mts caller committed at HEAD (#6227)", () => {
		add("scripts/check-new.mts", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		const v = run(commit("scripts/check-new.mts scripts/check-new.test.ts"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("no caller");
		edit("scripts/caller.mts", 'spawn("node", ["scripts/check-new.mts"]);\n');
		git(repo, "add", "scripts/caller.mts");
		git(repo, "commit", "-qm", "caller first", "--", "scripts/caller.mts");
		expect(
			run(commit("scripts/check-new.mts scripts/check-new.test.ts")).denied,
		).toBe(false);
	});

	it("allows, saying so, when a caller surface on disk cannot be read", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		const at = path.join(repo, "scripts", "caller.sh");
		fs.chmodSync(at, 0o000);
		try {
			const v = run(commit("scripts/check-new.js scripts/check-new.test.ts"));
			expect(v.denied).toBe(false);
			expect(readFaultReasons()).toContain(
				`could not read scripts/caller.sh in ${repo} — it was treated as a caller and the commit allowed unchecked`,
			);
		} finally {
			fs.chmodSync(at, 0o755);
		}
	});

	it("throws, for its row to refuse, when a caller directory cannot be listed", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		withUnlistableCallers(() => {
			expect(() =>
				run(commit("scripts/check-new.js scripts/check-new.test.ts")),
			).toThrow(/EACCES/);
		});
	});

	it("is refused when the only file naming it is one git does not know and the commit leaves out", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		fs.writeFileSync(
			path.join(repo, "scripts", "wire.sh"),
			"#!/usr/bin/env bash\nnode scripts/check-new.js\n",
		);
		const v = run(commit("scripts/check-new.js scripts/check-new.test.ts"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("no caller");
	});
});

describe("a new guard", () => {
	it("judges a guard-<name>.test.sh as a guard, JS_TEST_FILE naming no shell test (#3012)", () => {
		add("scripts/guard-new.test.sh", "#!/usr/bin/env bash\n");
		const v = run(commit("scripts/guard-new.test.sh"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("not registered");
	});

	it.each(["guard-new.sh", "guard-new.mts"])(
		"is refused naming every registry it is missing from, as %s (#6227)",
		(name) => {
			add(`scripts/${name}`, "#!/usr/bin/env bash\n");
			const v = run(commit(`scripts/${name}`));
			expect(v.denied).toBe(true);
			expect(v.reason).toContain("not registered");
			expect(v.reason).toContain("not pinned");
			expect(v.reason).toContain("not counted");
			expect(v.reason).toContain("no sibling test");
		},
	);

	it("is allowed when the registration, the pin, the needle and the test all land with it", () => {
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		add("scripts/guard-new.test.ts", "// covered\n");
		wireCoreHook("guard-new.sh");
		expect(
			run(
				commit(
					`scripts/guard-new.sh scripts/guard-new.test.ts ${CORE_HOOK_FILES}`,
				),
			).denied,
		).toBe(false);
	});

	it("is refused when the hooks.json registration is written but left out of the pathspec", () => {
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		add("scripts/guard-new.test.ts", "// covered\n");
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileFor(["scripts/guard-existing.sh", "scripts/guard-new.sh"]),
		);
		const v = run(commit("scripts/guard-new.sh scripts/guard-new.test.ts"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("not registered");
	});

	it("is refused when only .claude/settings.json registers it, naming the self-plugin file (#2444)", () => {
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		add("scripts/guard-new.test.ts", "// covered\n");
		add(
			".claude/settings.json",
			hooksFileFor(["scripts/guard-existing.sh", "scripts/guard-new.sh"]),
		);
		edit(
			"scripts/hook-registrations.test.ts",
			'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-existing.sh",\nid: "scripts/guard-new.sh",\n',
		);
		edit(
			"scripts/guard-fire-needles.json",
			`${JSON.stringify({ guards: { "guard-existing.sh": { needles: [] }, "guard-new.sh": { needles: [] } } }, null, 2)}\n`,
		);
		const v = run(
			commit(
				"scripts/guard-new.sh scripts/guard-new.test.ts .claude/settings.json scripts/hook-registrations.test.ts scripts/guard-fire-needles.json",
			),
		);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain(
			"not registered: self-plugin/hooks/hooks.json does not run it after this commit",
		);
	});

	it("takes a REGISTERED_ELSEWHERE entry landing with it, but still wants the sibling test", () => {
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		edit(
			"scripts/hook-registrations.test.ts",
			'const REGISTERED_ELSEWHERE = { "guard-new.sh": "called by another script (#1)" };\nid: "scripts/guard-existing.sh",\n',
		);
		const v = run(
			commit("scripts/guard-new.sh scripts/hook-registrations.test.ts"),
		);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("no sibling test");
		expect(v.reason).not.toContain("not registered");
	});

	it("is judged the same when it is a Node entry", () => {
		add("scripts/guard-new.js", "#!/usr/bin/env node\n");
		const v = run(commit("scripts/guard-new.js"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("not registered");
		expect(v.reason).toContain("no sibling test");
	});
});

describe("a hooks.json hook list that moves on its own", () => {
	it("is refused when a hook is added with no needle entry, naming the hook as newly run", () => {
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileFor(["scripts/guard-existing.sh", "scripts/caller.sh"]),
		);
		edit(
			"scripts/hook-registrations.test.ts",
			'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-existing.sh",\nid: "scripts/caller.sh",\n',
		);
		const v = run(
			commit("self-plugin/hooks/hooks.json scripts/hook-registrations.test.ts"),
		);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("Newly run");
		expect(v.reason).toContain("scripts/caller.sh");
	});

	it("is refused when a hook is added with its needle entry but no REGISTRATIONS row", () => {
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileFor(["scripts/guard-existing.sh", "scripts/caller.sh"]),
		);
		edit(
			"scripts/guard-fire-needles.json",
			`${JSON.stringify({ guards: { "guard-existing.sh": { needles: [] }, "caller.sh": { needles: [] } } }, null, 2)}\n`,
		);
		const v = run(
			commit("self-plugin/hooks/hooks.json scripts/guard-fire-needles.json"),
		);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("Newly run");
		expect(v.reason).toContain("scripts/caller.sh");
	});

	it("is refused when a hook is dropped and its needle entry stays behind, naming the hook as no longer run", () => {
		edit("self-plugin/hooks/hooks.json", hooksFileFor([]));
		const v = run(commit("self-plugin/hooks/hooks.json"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("No longer run");
		expect(v.reason).toContain("scripts/guard-existing.sh");
	});

	it("is allowed when the hook and both registries move together", () => {
		edit("self-plugin/hooks/hooks.json", hooksFileFor([]));
		edit(
			"scripts/guard-fire-needles.json",
			`${JSON.stringify({ guards: {} }, null, 2)}\n`,
		);
		edit(
			"scripts/hook-registrations.test.ts",
			"const REGISTERED_ELSEWHERE = {};\n",
		);
		expect(
			run(
				commit(
					"self-plugin/hooks/hooks.json scripts/guard-fire-needles.json scripts/hook-registrations.test.ts",
				),
			).denied,
		).toBe(false);
	});
});
