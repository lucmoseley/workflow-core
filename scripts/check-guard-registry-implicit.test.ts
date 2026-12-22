// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
	IMPLICIT_MANIFEST,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("implicit behaviours — the second assertion (mantahostels#1261)", () => {
	it("fails a PostToolUse script the manifest holds no row for", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/post-write.sh": "#!/bin/sh\n# Formats things.\nexit 0\n",
				[SELF_PLUGIN_HOOKS]: buildEventWiring(
					"PostToolUse",
					"scripts/post-write.sh",
				),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNANNOTATED"]);
		expect(r.json.findings[0].detail).toContain("PostToolUse");
	});

	it("fails a script whose row is empty, as UNANNOTATED", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/post-write.sh": GUARD_SCRIPT,
				...buildImplicitRows({ "scripts/post-write.sh": {} }),
				[SELF_PLUGIN_HOOKS]: buildEventWiring(
					"PostToolUse",
					"scripts/post-write.sh",
				),
			},
		});
		expect(run(root).kinds).toEqual(["UNANNOTATED"]);
	});

	it.each(["js", "mts"])(
		"reads a node-run .%s hook the way it reads a shell one: no row is UNANNOTATED, an annotated row with no anchor UNANCHORED (#6227)",
		(ext) => {
			const rel = `scripts/post-write.${ext}`;
			const wired = JSON.stringify({
				hooks: {
					PostToolUse: [
						{
							matcher: "Bash",
							hooks: [
								{
									type: "command",
									command: `node "$CLAUDE_PROJECT_DIR"/${rel}`,
								},
							],
						},
					],
				},
			});
			const files = {
				[rel]: "#!/usr/bin/env node\n",
				[SELF_PLUGIN_HOOKS]: wired,
			};
			expect(run(build({ claude: RULES, files })).kinds).toEqual([
				"UNANNOTATED",
			]);
			const r = run(
				build({ claude: RULES, files: { ...files, ...buildRowFor(rel) } }),
			);
			expect(r.code).toBe(0);
			expect(r.json.warnings.map((w) => w.kind)).toEqual(["UNANCHORED"]);
		},
	);

	it("tells a row whose script is not on disk to restore it, not to wire it", () => {
		const root = build({
			claude: RULES,
			files: {
				...buildRowFor("scripts/gone.sh"),
				[SELF_PLUGIN_HOOKS]: buildEventWiring("PostToolUse", "scripts/gone.sh"),
			},
		});
		const r = run(root);
		expect(r.kinds).toEqual(["UNWIRED-ROW"]);
		expect(r.json.findings[0].detail).toContain("not on disk");
	});

	it("passes the same script once its row is complete", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/post-write.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/post-write.sh"),
				[SELF_PLUGIN_HOOKS]: buildEventWiring(
					"PostToolUse",
					"scripts/post-write.sh",
				),
			},
		});
		expect(run(root).code).toBe(0);
	});

	it("passes it still when a lib of the checker's own closure prints and cites a rule id (#7201)", () => {
		const lib = "scripts/lib/script-path.js";
		const printing = `${fs.readFileSync(path.join(__dirname, "lib", "script-path.js"), "utf8")}
// Refused: see \`rule:founder-acts\`.
const printFounderActs = () => readRuleText("founder-acts");
`;
		const root = build({
			claude: RULES,
			files: {
				[lib]: printing,
				"scripts/post-write.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/post-write.sh"),
				[SELF_PLUGIN_HOOKS]: buildEventWiring(
					"PostToolUse",
					"scripts/post-write.sh",
				),
			},
		});
		const r = run(root);
		expect(r.kinds).toEqual([]);
		expect(r.code).toBe(0);
	});

	it("fails a row for a script no wiring runs, as UNWIRED-ROW", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/retired.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/retired.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNWIRED-ROW"]);
		expect(r.json.findings[0]).toMatchObject({ file: IMPLICIT_MANIFEST });
		expect(r.json.findings[0].detail).toContain("scripts/retired.sh");
	});

	it("is BROKEN, not OK, when the manifest is not an object of string rows", () => {
		for (const [body, fault] of [
			["{ not json", "is not JSON"],
			['{"scripts/x.sh": ["a"]}', "is not a JSON object of rows"],
		]) {
			const root = build({
				claude: RULES,
				files: { [IMPLICIT_MANIFEST]: body },
			});
			const { status, stdout, stderr } = runInProcess(
				path.join(root, "scripts", "check-guard-registry.js"),
				[],
				{ env: { ...process.env, CLAUDE_PROJECT_DIR: root } },
			);
			expect(status, body).toBe(2);
			expect(`${stdout}${stderr}`).toContain(`${IMPLICIT_MANIFEST} ${fault}`);
		}
	});

	it("takes a PreToolUse guard that ALSO acts, on its own row", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/guard-file-claim.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/guard-file-claim.sh"),
				[SELF_PLUGIN_HOOKS]: buildEventWiring(
					"PreToolUse",
					"scripts/guard-file-claim.sh",
				),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(implicitOf(r).map((i) => i.file)).toEqual([
			"scripts/guard-file-claim.sh",
		]);
		expect(implicitOf(r)[0].triggers).toEqual(["PreToolUse (declared)"]);
	});

	it("names each missing key rather than the row as a whole", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/x.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/x.sh", {
					IMPLICIT: ACTING_ROW.IMPLICIT,
					TREE: ACTING_ROW.TREE,
				}),
				[SELF_PLUGIN_HOOKS]: buildEventWiring("Stop", "scripts/x.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["INCOMPLETE-ANNOTATION", "INCOMPLETE-ANNOTATION"]);
		const details = r.json.findings.map((f) => f.detail).join("\n");
		expect(details).toContain("`JUSTIFIED`");
		expect(details).toContain("`DEFEAT`");
	});

	it("fails a key that is present and empty", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/x.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/x.sh", { ...ACTING_ROW, DEFEAT: "" }),
				[SELF_PLUGIN_HOOKS]: buildEventWiring("Stop", "scripts/x.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["EMPTY-ANNOTATION"]);
	});

	it("accepts convenience as a verdict, and `none` as a defeat", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/name-session.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/name-session.sh", {
					IMPLICIT: "renames the session after its issue.",
					JUSTIFIED: "convenience — nothing degrades but legibility.",
					DEFEAT: "none",
					TREE: ACTING_ROW.TREE,
				}),
				[SELF_PLUGIN_HOOKS]: buildEventWiring(
					"UserPromptSubmit",
					"scripts/name-session.sh",
				),
			},
		});
		expect(run(root).code).toBe(0);
	});

	it("fails a verdict that is neither fail-safe nor convenience, as BAD-JUSTIFICATION", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/x.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/x.sh", {
					...ACTING_ROW,
					JUSTIFIED: "necessary — obviously.",
				}),
				[SELF_PLUGIN_HOOKS]: buildEventWiring("Stop", "scripts/x.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["BAD-JUSTIFICATION"]);
	});

	it("fails a verdict asserted with no reason behind it, as BAD-JUSTIFICATION", () => {
		const root = build({
			claude: RULES,
			files: {
				"scripts/x.sh": GUARD_SCRIPT,
				...buildRowFor("scripts/x.sh", {
					...ACTING_ROW,
					JUSTIFIED: "fail-safe",
				}),
				[SELF_PLUGIN_HOOKS]: buildEventWiring("Stop", "scripts/x.sh"),
			},
		});
		expect(run(root).kinds).toEqual(["BAD-JUSTIFICATION"]);
	});
});
