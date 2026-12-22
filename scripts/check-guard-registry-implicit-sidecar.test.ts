// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { build } from "./lib/guard-registry-implicit-testkit.ts";
import {
	ACTING_ROW,
	ANCHORS,
	buildImplicitRows,
	IMPLICIT_MANIFEST,
	region,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("implicit behaviours share the guards' anchor sidecar (mantahostels#1261)", () => {
	const rules = region("- A rule. **Unenforceable**: nothing can check it.");
	const script = "#!/bin/sh\nexit 0\n";
	const rows = buildImplicitRows({
		"scripts/act.sh": {
			...ACTING_ROW,
			IMPLICIT: "does a thing to a session that never asked.",
		},
	});

	function postToolUseRepo(): string {
		return build({
			claude: rules,
			files: {
				"scripts/act.sh": script,
				...rows,
				[SELF_PLUGIN_HOOKS]: JSON.stringify({
					hooks: {
						PostToolUse: [
							{
								matcher: "Bash",
								hooks: [
									{
										type: "command",
										command: '"$CLAUDE_PROJECT_DIR"/scripts/act.sh',
									},
								],
							},
						],
					},
				}),
			},
		});
	}

	it("warns that nobody has read a wired script's row against it, as UNANCHORED, naming the IMPLICIT / JUSTIFIED / DEFEAT row", () => {
		const r = run(postToolUseRepo());
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => w.kind)).toEqual(["UNANCHORED"]);
		expect(r.json.warnings[0].detail).toContain(
			"IMPLICIT / JUSTIFIED / DEFEAT",
		);
	});

	it("--review clears it, and prints what the re-anchor is asserting", () => {
		const root = postToolUseRepo();
		const out = reviewIn(root);
		expect(out).toContain("anchored scripts/act.sh");
		expect(out).toContain("[PostToolUse]");
		expect(out).toContain("does a thing to a session that never asked");
		expect(run(root).json.warnings).toEqual([]);
	});

	it("warns again once the script moves under its row, as STALE-PROSE, naming the IMPLICIT / JUSTIFIED / DEFEAT row", () => {
		const root = postToolUseRepo();
		reviewIn(root);
		fs.appendFileSync(path.join(root, "scripts", "act.sh"), "echo drift\n");
		const w = run(root).json.warnings;
		expect(w.map((x) => x.kind)).toEqual(["STALE-PROSE"]);
		expect(w[0].detail).toContain("IMPLICIT / JUSTIFIED / DEFEAT");
	});

	it("is not an orphan anchor — the wiring reaching it is what keeps it", () => {
		const root = postToolUseRepo();
		reviewIn(root);
		expect(run(root).json.warnings.map((w) => w.kind)).not.toContain(
			"ORPHAN-ANCHOR",
		);
	});

	it("still orphans an anchor nothing reaches at all", () => {
		const root = postToolUseRepo();
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ANCHORS),
			JSON.stringify({ "scripts/retired.sh": "deadbeefdeadbeef" }),
		);
		const w = run(root).json.warnings;
		expect(w.map((x) => x.kind)).toContain("ORPHAN-ANCHOR");
		expect(w.find((x) => x.kind === "ORPHAN-ANCHOR")?.guard).toBe(
			"scripts/retired.sh",
		);
	});

	it("says both things where a rule names a script the wiring also reaches", () => {
		const root = build({
			claude: region(
				"- Claims are taken for you. **Enforced** (#113): `scripts/act.sh` records the write.",
			),
			files: {
				"scripts/act.sh": script,
				...rows,
				[SELF_PLUGIN_HOOKS]: JSON.stringify({
					hooks: {
						PostToolUse: [
							{
								matcher: "Bash",
								hooks: [
									{
										type: "command",
										command: '"$CLAUDE_PROJECT_DIR"/scripts/act.sh',
									},
								],
							},
						],
					},
				}),
			},
		});
		const w = run(root).json.warnings;
		expect(w[0].kind).toBe("UNANCHORED");
		expect(w[0].detail).toContain("the rule(s) at CLAUDE.md:");
		expect(w[0].detail).toContain("IMPLICIT / JUSTIFIED / DEFEAT");
	});
});

describe("the roster names what the wiring reached (mantahostels#1261)", () => {
	const rules = region("- A rule. **Unenforceable**: nothing can check it.");

	function prose(root: string, extra: string[] = []): string {
		const r = runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			extra,
			{ env: { ...process.env, CLAUDE_PROJECT_DIR: root } },
		);
		return `${r.stdout}${r.stderr}`;
	}

	function sessionStartRepo(annotated: boolean): string {
		return build({
			claude: rules,
			files: {
				"scripts/act.sh": "#!/bin/sh\nexit 0\n",
				...(annotated
					? buildImplicitRows({
							"scripts/act.sh": {
								IMPLICIT: "sweeps every session's expired markers.",
								JUSTIFIED: "fail-safe — an unswept store grows without bound.",
								DEFEAT: "none",
								TREE: "host — reads the host root's stores.",
							},
						})
					: {}),
				[SELF_PLUGIN_HOOKS]: JSON.stringify({
					hooks: {
						SessionStart: [
							{
								hooks: [
									{
										type: "command",
										command: '"$CLAUDE_PROJECT_DIR"/scripts/act.sh',
									},
								],
							},
						],
					},
				}),
			},
		});
	}

	it("names every wired script on every run, with no flag to find first", () => {
		const out = prose(sessionStartRepo(true));
		expect(out).toContain("1 implicit behaviour(s) — 1 fail-safe");
		expect(out).toContain("scripts/act.sh  [SessionStart]  fail-safe");
	});

	it("holds the DETAIL back until asked, so a clean run stays short", () => {
		expect(prose(sessionStartRepo(true))).not.toContain(
			"sweeps every session's expired markers",
		);
		expect(prose(sessionStartRepo(true), ["--roster"])).toContain(
			"sweeps every session's expired markers",
		);
	});

	it("prints the detail unasked when something in the set is unannotated", () => {
		const out = prose(sessionStartRepo(false));
		expect(out).toContain("scripts/act.sh  [SessionStart]  unannotated");
		expect(out).toContain(
			`(no IMPLICIT / JUSTIFIED / DEFEAT row in ${IMPLICIT_MANIFEST})`,
		);
	});
});
