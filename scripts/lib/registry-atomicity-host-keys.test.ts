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
	HOST_NO_CALLER_LINE,
	hooksFileFor,
	hooksFileOf,
	looseObject,
	needles,
	readFaultReasons,
	registrations,
	repo,
	run,
} from "./registry-atomicity-testkit.ts";

atomicityPerCase();

describe("a repo judged against its host registries (#1456)", () => {
	describe("a host checker a `statusChecks` row runs, as check-registrations.js counts it (#6055)", () => {
		const config = (statusChecks: string[][]) =>
			`${JSON.stringify({ statusChecks }, null, "\t")}\n`;
		const landing =
			"scripts/check-new.js scripts/check-new.test.ts .claude/workflow-core.json";

		it("allows a checker landing with its test and a row naming it, and refuses it without the row, naming the row as a way out", () => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			add(".claude/workflow-core.json", config([]));
			const bare = run(commit(landing));
			expect(bare.denied).toBe(true);
			expect(bare.reason).toContain(HOST_NO_CALLER_LINE);
			expect(bare.reason).toContain(
				"the hook, workflow or script that calls it, or a `statusChecks` row in .claude/workflow-core.json naming it,",
			);
			edit(
				".claude/workflow-core.json",
				config([["new", "./scripts/check-new.js", "--warn"]]),
			);
			expect(run(commit(landing)).denied).toBe(false);
		});

		it("takes the row from the config HEAD carries when the commit leaves it alone", () => {
			adopter();
			add(
				".claude/workflow-core.json",
				config([["new", "scripts/check-new.js"]]),
			);
			git(repo, "add", "--", ".claude/workflow-core.json");
			git(repo, "commit", "-qm", "row first");
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			expect(
				run(commit("scripts/check-new.js scripts/check-new.test.ts")).denied,
			).toBe(false);
		});

		it("does not count a row under a core row's name, which status-report.js drops", () => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			add(
				".claude/workflow-core.json",
				config([["guard-errors", "scripts/check-new.js"]]),
			);
			const v = run(commit(landing));
			expect(v.denied).toBe(true);
			expect(v.reason).toContain("no caller");
		});

		it("does not count a row whose script sits outside scripts/", () => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			add(
				".claude/workflow-core.json",
				config([["new", "tools/check-new.js"]]),
			);
			expect(run(commit(landing)).denied).toBe(true);
		});

		it("allows the commit where the config it leaves cannot be parsed, and records that it did", () => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			add(".claude/workflow-core.json", "{ not json\n");
			expect(run(commit(landing)).denied).toBe(false);
			expect(readFaultReasons()).toEqual([
				expect.stringContaining(
					"could not read the statusChecks rows of the .claude/workflow-core.json this commit leaves",
				),
			]);
		});

		it("allows the commit where HEAD's copy of the config cannot be read, and records that it did", () => {
			adopter();
			add(".claude/workflow-core.json", config([]));
			git(repo, "add", "--", ".claude/workflow-core.json");
			git(repo, "commit", "-qm", "config");
			fs.writeFileSync(
				looseObject("HEAD:.claude/workflow-core.json"),
				"not a git object",
			);
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			expect(
				run(commit("scripts/check-new.js scripts/check-new.test.ts")).denied,
			).toBe(false);
			expect(readFaultReasons()).toContain(
				`could not read the .claude/workflow-core.json this commit leaves in ${repo} — every new checker was treated as run by a \`statusChecks\` row and the commit allowed unchecked`,
			);
		});

		it.each([
			["staged with the row, the worktree without", true],
			["staged without the row, the worktree with", false],
		])("reads the index's config on a bare commit: %s", (_, stagedRow) => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			const row = config([["new", "scripts/check-new.js"]]);
			add(".claude/workflow-core.json", stagedRow ? row : config([]));
			git(repo, "add", "--", "scripts", ".claude/workflow-core.json");
			edit(".claude/workflow-core.json", stagedRow ? config([]) : row);
			expect(run('git commit -m "x"').denied).toBe(!stagedRow);
		});
	});

	describe("each host key read on its own object, as check-registrations.js reads it (#1670)", () => {
		function guardShortOfItsRow(over: Record<string, unknown>): void {
			adopter();
			add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
			add("scripts/guard-new.test.js", "// covered\n");
			edit(
				".claude/settings.json",
				hooksFileFor(["scripts/guard-existing.sh", "scripts/guard-new.sh"]),
			);
			edit(
				".claude/registrations.json",
				registrations({ hooks: [buildRow("guard-existing.sh")], ...over }),
			);
			edit(
				".claude/guard-fire-needles.json",
				needles({
					"guard-existing.sh": { needles: [] },
					"guard-new.sh": { needles: [] },
				}),
			);
		}
		const guardCommit = commit(
			"scripts/guard-new.sh scripts/guard-new.test.js .claude/settings.json .claude/registrations.json .claude/guard-fire-needles.json",
		);

		it("refuses a new guard keyed only in calledElsewhere, as not pinned", () => {
			guardShortOfItsRow({
				calledElsewhere: { "guard-new.sh": "mis-filed (#1)" },
			});
			const v = run(guardCommit);
			expect(v.denied).toBe(true);
			expect(v.reason).toContain("not pinned");
		});

		it("refuses a new guard whose path appears only inside a reason, as not pinned", () => {
			guardShortOfItsRow({
				registeredElsewhere: {
					"guard-other.sh": "superseded by scripts/guard-new.sh (#1)",
				},
			});
			const v = run(guardCommit);
			expect(v.denied).toBe(true);
			expect(v.reason).toContain("not pinned");
		});

		it("takes a row whose id names the script without its directory as a pin", () => {
			guardShortOfItsRow({
				hooks: [
					buildRow("guard-existing.sh"),
					{ event: "PreToolUse", id: "guard-new.sh", matcher: "Bash" },
				],
			});
			expect(run(guardCommit).denied).toBe(false);
		});

		it("takes a row whose id holds the script's arguments but not its directory as a pin", () => {
			guardShortOfItsRow({
				hooks: [
					buildRow("guard-existing.sh"),
					{ event: "PreToolUse", id: "guard-new.sh --mode x", matcher: "Bash" },
				],
			});
			edit(
				".claude/settings.json",
				hooksFileFor([
					"scripts/guard-existing.sh",
					"scripts/guard-new.sh --mode x",
				]),
			);
			expect(run(guardCommit).denied).toBe(false);
		});

		it("refuses a moved hook whose new event and matcher sit only on two different rows", () => {
			adopter();
			edit(
				".claude/registrations.json",
				registrations({
					hooks: [
						buildRow("guard-existing.sh"),
						buildRow("guard-a.sh", "Stop", "Bash"),
						buildRow("guard-b.sh", "PreToolUse", "Read"),
					],
				}),
			);
			git(
				repo,
				"commit",
				"-qm",
				"rows first",
				"--",
				".claude/registrations.json",
			);
			edit(
				".claude/settings.json",
				hooksFileOf([
					{
						event: "Stop",
						matcher: "Read",
						script: "scripts/guard-existing.sh",
					},
				]),
			);
			const v = run(commit(".claude/settings.json"));
			expect(v.denied).toBe(true);
			expect(v.reason).toContain("now on Stop with matcher Read");
		});

		it("refuses a hook no longer run whose row stays, and allows one whose path is left only as a reason", () => {
			adopter();
			edit(".claude/settings.json", hooksFileFor([]));
			edit(".claude/guard-fire-needles.json", needles());
			const stays = run(
				commit(".claude/settings.json .claude/guard-fire-needles.json"),
			);
			expect(stays.denied).toBe(true);
			expect(stays.reason).toContain("No longer run");
			edit(
				".claude/registrations.json",
				registrations({
					registeredElsewhere: {
						"guard-other.sh": "scripts/guard-existing.sh",
					},
				}),
			);
			expect(
				run(
					commit(
						".claude/settings.json .claude/guard-fire-needles.json .claude/registrations.json",
					),
				).denied,
			).toBe(false);
		});

		it("refuses a new checker keyed only in registeredElsewhere, as having no caller", () => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.js", "// covered\n");
			edit(
				".claude/registrations.json",
				registrations({
					hooks: [buildRow("guard-existing.sh")],
					registeredElsewhere: { "check-new.js": "mis-filed (#1)" },
				}),
			);
			const v = run(
				commit(
					"scripts/check-new.js scripts/check-new.test.js .claude/registrations.json",
				),
			);
			expect(v.denied).toBe(true);
			expect(v.reason).toContain(HOST_NO_CALLER_LINE);
		});

		it("allows deleting a checker that only registeredElsewhere keys, which the checker never reads for it", () => {
			adopter();
			edit(
				".claude/registrations.json",
				registrations({
					hooks: [buildRow("guard-existing.sh")],
					registeredElsewhere: { "check-existing.js": "mis-filed (#1)" },
				}),
			);
			git(repo, "commit", "-qam", "host allowlist");
			fs.rmSync(path.join(repo, "scripts", "check-existing.js"));
			expect(run(commit("scripts/check-existing.js")).denied).toBe(false);
		});

		it("allows a commit against a host registry it cannot parse, and records that it did", () => {
			adopter();
			add("scripts/guard-new.sh", "#!/usr/bin/env bash\n");
			add("scripts/guard-new.test.js", "// covered\n");
			edit(".claude/registrations.json", "{ not json\n");
			expect(
				run(
					commit(
						"scripts/guard-new.sh scripts/guard-new.test.js .claude/registrations.json",
					),
				).denied,
			).toBe(false);
			expect(readFaultReasons()).toEqual([
				expect.stringContaining("could not parse"),
			]);
		});
	});
});
