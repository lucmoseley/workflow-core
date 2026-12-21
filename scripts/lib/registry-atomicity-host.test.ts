// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	add,
	adopter,
	atomicityPerCase,
	buildRow,
	commit,
	edit,
	git,
	hooksFileFor,
	hooksFileOf,
	needles,
	registrations,
	repo,
	run,
} from "./registry-atomicity-testkit.ts";

atomicityPerCase();

describe("a repo judged against its host registries (#1456)", () => {
	it("refuses a new guard missing its host row and needle, naming both host files", () => {
		adopter();
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		const v = run(commit("scripts/guard-new.sh"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain(
			"not registered: .claude/settings.json does not run it",
		);
		expect(v.reason).toContain(
			"not pinned: .claude/registrations.json has no `hooks` row",
		);
		expect(v.reason).toContain(
			"not counted: .claude/guard-fire-needles.json has no entry",
		);
		expect(v.reason).toContain(
			"no sibling test: no scripts/guard-new.{test,spec}.{,c,m}{j,t}s{,x}, scripts/test_guard-new.py, scripts/guard-new_test.py or scripts/guard-new.test.py in this commit or in HEAD",
		);
		expect(v.reason).toContain("check-registrations.js` lists every hook");
		expect(v.reason).not.toContain("hook-registrations.test.ts");
	});

	it.each(["test.js", "spec.ts"])(
		"allows a new guard landing with its registration, host row, host needle and a .%s sibling (#3387)",
		(suffix) => {
			adopter();
			add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
			add(`scripts/guard-new.${suffix}`, "// covered\n");
			edit(
				".claude/settings.json",
				hooksFileFor(["scripts/guard-existing.sh", "scripts/guard-new.sh"]),
			);
			edit(
				".claude/registrations.json",
				registrations({
					hooks: [buildRow("guard-existing.sh"), buildRow("guard-new.sh")],
				}),
			);
			edit(
				".claude/guard-fire-needles.json",
				needles({
					"guard-existing.sh": { needles: [] },
					"guard-new.sh": { needles: [] },
				}),
			);
			expect(
				run(
					commit(
						`scripts/guard-new.sh scripts/guard-new.${suffix} .claude/settings.json .claude/registrations.json .claude/guard-fire-needles.json`,
					),
				).denied,
			).toBe(false);
		},
	);

	it("takes a registeredElsewhere key as the escape, naming the host key in the refusal", () => {
		adopter();
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		const bare = run(commit("scripts/guard-new.sh"));
		expect(bare.reason).toContain(
			"add a `registeredElsewhere` entry to .claude/registrations.json",
		);
		edit(
			".claude/registrations.json",
			registrations({
				hooks: [buildRow("guard-existing.sh")],
				registeredElsewhere: { "guard-new.sh": "run by caller.sh (#1)" },
			}),
		);
		const v = run(commit("scripts/guard-new.sh .claude/registrations.json"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("no sibling test");
		expect(v.reason).not.toContain("not registered");
	});

	it("refuses a new checker naming the calledElsewhere escape, and allows it with that key and a .test.py", () => {
		adopter();
		add("scripts/check-new.js", "// new\n");
		const v = run(commit("scripts/check-new.js"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("no caller");
		expect(v.reason).toContain(
			"add a `calledElsewhere` entry to .claude/registrations.json",
		);
		add("scripts/check-new.test.py", "// covered\n");
		edit(
			".claude/registrations.json",
			registrations({
				hooks: [buildRow("guard-existing.sh")],
				calledElsewhere: { "check-new.js": "hand-only (#1)" },
			}),
		);
		expect(
			run(
				commit(
					"scripts/check-new.js scripts/check-new.test.py .claude/registrations.json",
				),
			).denied,
		).toBe(false);
	});

	it("takes a .spec.js as a new host checker's sibling test (#3170)", () => {
		adopter();
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.spec.js", "// covered\n");
		edit(
			".claude/registrations.json",
			registrations({
				hooks: [buildRow("guard-existing.sh")],
				calledElsewhere: { "check-new.js": "hand-only (#1)" },
			}),
		);
		const v = run(
			commit(
				"scripts/check-new.js scripts/check-new.spec.js .claude/registrations.json",
			),
		);
		expect(v.reason ?? "").not.toContain("no sibling test");
		expect(v.denied).toBe(false);
	});

	it("never reads a check-<name>.test.js or .spec.js as a new checker, nor a guard-<name>.spec.js as a guard (#3012)", () => {
		adopter();
		add("scripts/check-existing.test.js", "// a second test\n");
		expect(run(commit("scripts/check-existing.test.js")).denied).toBe(false);
		add("scripts/check-existing.spec.js", "// a third test\n");
		expect(run(commit("scripts/check-existing.spec.js")).denied).toBe(false);
		add("scripts/guard-existing.spec.js", "// a test\n");
		expect(run(commit("scripts/guard-existing.spec.js")).denied).toBe(false);
	});

	it("refuses a newly run hook missing from both host files, and allows it once both move", () => {
		adopter();
		edit(
			".claude/settings.json",
			hooksFileFor(["scripts/guard-existing.sh", "scripts/caller.sh"]),
		);
		const v = run(commit(".claude/settings.json"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain(
			"no .claude/guard-fire-needles.json entry or no `hooks` row in .claude/registrations.json",
		);
		expect(v.reason).toContain("scripts/caller.sh");
		edit(
			".claude/registrations.json",
			registrations({
				hooks: [buildRow("guard-existing.sh"), buildRow("caller.sh")],
			}),
		);
		edit(
			".claude/guard-fire-needles.json",
			needles({
				"guard-existing.sh": { needles: [] },
				"caller.sh": { needles: [] },
			}),
		);
		expect(
			run(
				commit(
					".claude/settings.json .claude/registrations.json .claude/guard-fire-needles.json",
				),
			).denied,
		).toBe(false);
	});

	it("reads a moved hook's new event and matcher in the host file's JSON spelling", () => {
		adopter();
		edit(
			".claude/registrations.json",
			registrations({ hooks: [buildRow("guard-existing.sh", "Stop", "Read")] }),
		);
		git(repo, "commit", "-qm", "row first", "--", ".claude/registrations.json");
		edit(
			".claude/settings.json",
			hooksFileOf([
				{ event: "Stop", matcher: "Read", script: "scripts/guard-existing.sh" },
			]),
		);
		expect(run(commit(".claude/settings.json")).denied).toBe(false);
	});

	it("takes the plugin's own needle for a core guard a host registers", () => {
		adopter();
		edit(
			".claude/settings.json",
			hooksFileFor([
				"scripts/guard-existing.sh",
				"scripts/guard-uncommitted-work.js",
			]),
		);
		edit(
			".claude/registrations.json",
			registrations({
				hooks: [
					buildRow("guard-existing.sh"),
					buildRow("guard-uncommitted-work.js"),
				],
			}),
		);
		expect(
			run(commit(".claude/settings.json .claude/registrations.json")).denied,
		).toBe(false);
	});

	it("refuses a deleted checker whose calledElsewhere key stays behind", () => {
		adopter();
		edit(
			".claude/registrations.json",
			registrations({
				hooks: [buildRow("guard-existing.sh")],
				calledElsewhere: { "check-existing.js": "hand-only (#1)" },
			}),
		);
		git(repo, "commit", "-qam", "host allowlist");
		fs.rmSync(path.join(repo, "scripts", "check-existing.js"));
		const v = run(commit("scripts/check-existing.js"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("its `calledElsewhere` entry stays behind");
		expect(v.reason).toContain(".claude/registrations.json still names");
	});

	it("allows a deleted checker where the host registrations it lands cannot be parsed", () => {
		adopter();
		edit(
			".claude/registrations.json",
			registrations({
				hooks: [buildRow("guard-existing.sh")],
				calledElsewhere: { "check-existing.js": "hand-only (#1)" },
			}),
		);
		git(repo, "commit", "-qam", "host allowlist");
		fs.rmSync(path.join(repo, "scripts", "check-existing.js"));
		edit(".claude/registrations.json", "{ not json");
		expect(
			run(commit("scripts/check-existing.js .claude/registrations.json"))
				.denied,
		).toBe(false);
	});

	describe("an adopter not yet seeded (the #1162 incident)", () => {
		it("allows a commit landing no member, so its first commit after the upgrade is not stranded", () => {
			adopter({ seeded: false });
			add("README.md", "# an adopter\n");
			expect(run(commit("README.md")).denied).toBe(false);
		});

		it("refuses a new guard naming the host files to create and the command that seeds them", () => {
			adopter({ seeded: false });
			add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
			const v = run(commit("scripts/guard-new.sh"));
			expect(v.denied).toBe(true);
			expect(v.reason).toContain(
				"Not in this repo yet: .claude/registrations.json .claude/guard-fire-needles.json.",
			);
			expect(v.reason).toContain("upgrade.js` seeds each empty");
		});

		it("judges host files that land in the same commit", () => {
			adopter({ seeded: false });
			add("scripts/check-new.js", "// new\n");
			add(".claude/registrations.json", registrations());
			const v = run(commit("scripts/check-new.js .claude/registrations.json"));
			expect(v.denied).toBe(true);
			expect(v.reason).toContain("no caller");
			expect(v.reason).not.toContain(
				"Not in this repo yet: .claude/registrations.json ",
			);
		});
	});

	it("judges a commit deleting the core's registry against the host file instead", () => {
		fs.rmSync(path.join(repo, "scripts", "checker-registrations.test.ts"));
		add("scripts/check-new.js", "// new\n");
		const v = run(
			commit("scripts/check-new.js scripts/checker-registrations.test.ts"),
		);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain(".claude/registrations.json");
	});

	it("judges a commit deleting the self-plugin file against it, not against settings.json (#2444)", () => {
		fs.rmSync(path.join(repo, "self-plugin", "hooks", "hooks.json"));
		add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
		add(
			".claude/settings.json",
			hooksFileFor(["scripts/guard-existing.sh", "scripts/guard-new.sh"]),
		);
		const v = run(
			commit(
				"scripts/guard-new.sh self-plugin/hooks/hooks.json .claude/settings.json",
			),
		);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain(
			"not registered: self-plugin/hooks/hooks.json does not run it",
		);
	});
});
