// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderHookShim } from "./lib/adopter-skeleton.js";
import {
	build,
	buildRowFor,
	GUARD_SCRIPT,
	implicitOf,
	RULES,
} from "./lib/guard-registry-implicit-testkit.ts";
import {
	ACTING_ROW,
	buildEventWiring,
	buildImplicitRows,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("implicit behaviours — the second assertion (mantahostels#1261)", () => {
	it("reaches all four acting events and no others", () => {
		const events = [
			"PostToolUse",
			"UserPromptSubmit",
			"SessionStart",
			"Stop",
			"PreToolUse",
		];
		const files: Record<string, string> = {
			[SELF_PLUGIN_HOOKS]: JSON.stringify({
				hooks: Object.fromEntries(
					events.map((e) => [
						e,
						[
							{
								hooks: [
									{
										type: "command",
										command: `"$CLAUDE_PROJECT_DIR"/scripts/act-${e}.sh`,
									},
								],
							},
						],
					]),
				),
			}),
		};
		for (const e of events)
			files[`scripts/act-${e}.sh`] = "#!/bin/sh\n# Silent.\nexit 0\n";
		const r = run(build({ claude: RULES, files }));
		const named = (
			r.json.findings as unknown as { severity: string; file?: string }[]
		)
			.filter((f) => f.severity === "FAIL")
			.map((f) => f.file);
		expect(named.sort()).toEqual([
			"scripts/act-PostToolUse.sh",
			"scripts/act-SessionStart.sh",
			"scripts/act-Stop.sh",
			"scripts/act-UserPromptSubmit.sh",
		]);
	});

	it("walks the canary the core's settings keep beside the self-plugin's file (#2473)", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/self-plugin-canary.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/self-plugin-canary.sh"),
				".claude/settings.json": buildEventWiring(
					"PreToolUse",
					"scripts/self-plugin-canary.sh",
				),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(implicitOf(r).map((i) => i.file)).toEqual([
			"scripts/self-plugin-canary.sh",
		]);
	});

	it("owes a hook's row the tree it reads, as NO-TREE (#4243)", () => {
		const { TREE: _, ...treeless } = ACTING_ROW;
		const root = build({
			claude: RULES,
			files: {
				"scripts/x.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/x.sh", treeless),
				[SELF_PLUGIN_HOOKS]: buildEventWiring("Stop", "scripts/x.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["NO-TREE"]);
	});

	it("fails a tree outside session, host, both and none, or with no reason, as BAD-TREE (#4243)", () => {
		for (const line of ["sometimes — it depends.", "session"]) {
			const root = build({
				claude: RULES,
				files: {
					"scripts/x.sh": GUARD_SCRIPT,
					...buildRowFor("scripts/x.sh", { ...ACTING_ROW, TREE: line }),
					[SELF_PLUGIN_HOOKS]: buildEventWiring("Stop", "scripts/x.sh"),
				},
			});
			expect(run(root).kinds, line).toEqual(["BAD-TREE"]);
		}
	});

	it("owes no tree from the dispatcher, whose cores carry their own (#4242)", () => {
		const { TREE: _, ...treeless } = ACTING_ROW;
		const root = build({
			claude: RULES,
			files: {
				"scripts/guard-dispatch.js": "#!/usr/bin/env node\n",
				...buildRowFor("scripts/guard-dispatch.js", treeless),
				[SELF_PLUGIN_HOOKS]: buildEventWiring(
					"PreToolUse",
					"scripts/guard-dispatch.js",
				),
			},
		});
		expect(run(root).kinds).not.toContain("NO-TREE");
	});

	it("takes a core hook shim's row from the shim it is, with no manifest row (#1839)", () => {
		const root = build({
			claude: RULES,
			files: {
				".husky/pre-commit": renderHookShim("pre-commit"),
				".husky/post-merge": renderHookShim("post-merge"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(implicitOf(r).map((i) => i.annotation?.JUSTIFIED)).toEqual([
			expect.stringMatching(/^fail-safe — \S/),
			expect.stringMatching(/^fail-safe — \S/),
		]);
	});

	it("reaches every husky hook by existence, including one added later", () => {
		const root = build({
			claude: RULES,
			files: {
				".husky/pre-commit": "# Gates.\nexit 0\n",
				".husky/post-commit": GUARD_SCRIPT,
				".husky/pre-push": GUARD_SCRIPT,
				".husky/post-merge": GUARD_SCRIPT,
				...buildImplicitRows({
					".husky/post-commit": ACTING_ROW,
					".husky/pre-push": ACTING_ROW,
					".husky/post-merge": ACTING_ROW,
				}),
				".husky/_/husky.sh": "# husky's own runner, in a subdirectory.\n",
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNANNOTATED"]);
		expect(r.json.findings[0]).toMatchObject({ file: ".husky/pre-commit" });
		expect(implicitOf(r).map((i) => i.file)).toEqual(
			[
				".husky/post-commit",
				".husky/pre-commit",
				".husky/pre-push",
				".husky/post-merge",
			].sort(),
		);
	});

	it("reaches vitest's globalSetup and custom reporters, and nothing else in the config", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/vitest-tree-watch.ts": GUARD_SCRIPT,
				"scripts/vitest-pass-reporter.ts": GUARD_SCRIPT,
				"scripts/vitest-retired.ts": GUARD_SCRIPT,
				...buildImplicitRows({
					"scripts/vitest-tree-watch.ts": ACTING_ROW,
					"scripts/vitest-pass-reporter.ts": ACTING_ROW,
				}),
				"scripts/vitest-setup.ts": "#!/bin/sh\nexit 0\n",
				"vitest.config.ts": [
					"export default {",
					"  test: {",
					'    setupFiles: ["./scripts/vitest-setup.ts"],',
					'    globalSetup: ["./scripts/vitest-tree-watch.ts"],',
					'    // reporters: ["./scripts/vitest-retired.ts"],',
					'    reporters: ["default", "./scripts/vitest-pass-reporter.ts"],',
					"  },",
					"};",
					"",
				].join("\n"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(implicitOf(r).map((i) => i.file)).toEqual([
			"scripts/vitest-pass-reporter.ts",
			"scripts/vitest-tree-watch.ts",
		]);
	});

	it("is BROKEN, not OK, at a core with no self-plugin file (#2442)", () => {
		const root = build({ claude: RULES });
		fs.rmSync(path.join(root, SELF_PLUGIN_HOOKS));
		const { status } = runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			[],
			{ env: { ...process.env, CLAUDE_PROJECT_DIR: root } },
		);
		expect(status).toBe(2);
	});

	it("is BROKEN, not OK, when the self-plugin file is there and unparseable", () => {
		const root = build({
			claude: RULES,
			files: { [SELF_PLUGIN_HOOKS]: "{ not json" },
		});
		const { status } = runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			[],
			{ env: { ...process.env, CLAUDE_PROJECT_DIR: root } },
		);
		expect(status).toBe(2);
	});

	it("treats a registration carrying no hooks as an answer, not a failure", () => {
		const root = build({ claude: RULES });
		const r = run(root);
		expect(r.code).toBe(0);
		expect(implicitOf(r)).toEqual([]);
	});

	it("skips a wired path that does not exist rather than reporting it", () => {
		const root = build({
			claude: RULES,
			files: {
				[SELF_PLUGIN_HOOKS]: buildEventWiring("Stop", "scripts/gone.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(implicitOf(r)).toEqual([]);
	});

	it("collects every event a script is wired at", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/both.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/both.sh"),
				[SELF_PLUGIN_HOOKS]: JSON.stringify({
					hooks: {
						SessionStart: [
							{
								hooks: [
									{
										type: "command",
										command: `"$CLAUDE_PROJECT_DIR"/scripts/both.sh start`,
									},
								],
							},
						],
						Stop: [
							{
								hooks: [
									{
										type: "command",
										command: `"$CLAUDE_PROJECT_DIR"/scripts/both.sh stop`,
									},
								],
							},
						],
					},
				}),
			},
		});
		expect(implicitOf(run(root))[0].triggers).toEqual(["SessionStart", "Stop"]);
	});

	it("reads the `cd && node scripts/x.js` command spelling too", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/x.js": "#!/usr/bin/env node\n// Nothing.\n",
				[SELF_PLUGIN_HOOKS]: JSON.stringify({
					hooks: {
						SessionStart: [
							{
								hooks: [
									{
										type: "command",
										command:
											'command -v node >/dev/null 2>&1 && cd "$CLAUDE_PROJECT_DIR" && node scripts/x.js --notify || true',
									},
								],
							},
						],
					},
				}),
			},
		});
		expect(run(root).kinds).toEqual(["UNANNOTATED"]);
	});
});
