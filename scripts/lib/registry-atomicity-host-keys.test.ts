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
	needles,
	readFaultReasons,
	registrations,
	repo,
	run,
} from "./registry-atomicity-testkit.ts";

atomicityPerCase();

describe("a repo judged against its host registries (#1456)", () => {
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
