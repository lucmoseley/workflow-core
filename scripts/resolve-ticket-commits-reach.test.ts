// @vitest-environment node
// #7986

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll, gitRepo } from "./lib/arbiter-testkit.ts";
import {
	ANCHORS_REL,
	anchored,
	digestAt,
	GUARD_REL,
	readSnapshot,
	run,
	sb,
	setUp,
	untouched,
	writeAnchors,
	writeGuard,
} from "./lib/resolve-ticket-commits-testkit.ts";

describe("census rows the ticket's commits expired (#1876)", () => {
	it("names each row the ticket's commits expired, one through a rule file its core's deeper lib names (#3411)", () => {
		setUp({ parentLabels: null });
		const core = "scripts/lib/four.js";
		const write = (rel: string, body: string) => {
			fs.mkdirSync(path.dirname(path.join(sb.repo, rel)), { recursive: true });
			fs.writeFileSync(path.join(sb.repo, rel), body);
		};
		gitRepo(sb);
		writeGuard("#!/bin/sh\necho rule one\n");
		write(core, "module.exports = { decide: () => null };\n");
		write(
			"scripts/lib/four-host.js",
			'const { refusal } = require("./deeper");\nmodule.exports = { buildHostPorts: () => ({ refusal }) };\n',
		);
		write(
			"scripts/lib/deeper.js",
			'module.exports = { refusal: () => readRuleTextOr("deep") };\n',
		);
		write(
			"scripts/lib/guard-cores.json",
			JSON.stringify({
				PreToolUse: [
					{
						name: "four",
						core: "four.js",
						host: "four-host.js",
						tools: "Bash",
						failure: "open",
					},
				],
			}),
		);
		write("docs/agents/rules/deep.txt", "Deep.\n");
		commitAll(sb, "seed");
		write(
			"scripts/instruction-surface-anchors.json",
			JSON.stringify({
				guards: Object.fromEntries(
					[GUARD_REL, core].map((rel) => [
						rel,
						{
							digest: digestAt(readSnapshot(sb.repo, "HEAD"), rel),
							verdict: "v",
						},
					]),
				),
			}),
		);
		commitAll(sb, "anchor");
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		write("docs/agents/rules/deep.txt", "Deep, reworded.\n");
		commitAll(sb, "Reword the deep rule (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${GUARD_REL}\n`);
		expect(r.stderr).toContain(`  ${core}\n`);
		untouched();
	});

	describe("a reachReads record the ticket's commits drifted (#7726)", () => {
		const jsGuard = "scripts/guard-reads.js";
		const lib = "scripts/lib/reads.js";
		const write = (rel: string, body: string) => {
			fs.mkdirSync(path.dirname(path.join(sb.repo, rel)), { recursive: true });
			fs.writeFileSync(path.join(sb.repo, rel), body);
		};
		const reanchor = (reachReads: string[]) =>
			write(
				"scripts/instruction-surface-anchors.json",
				JSON.stringify({
					guards: {
						[jsGuard]: {
							digest: digestAt(readSnapshot(sb.repo, "HEAD"), jsGuard),
							verdict: "v",
							payloads: [
								{ name: "quiet", argv: ["node", "-e", ""], stdin: "" },
							],
						},
					},
					reachReads,
				}),
			);
		const buildNestedReadRepo = (reachReads: string[]) => {
			gitRepo(sb);
			write(jsGuard, 'require("./lib/reads.js");\n');
			write(lib, "module.exports = {};\n");
			write("docs/data.json", "{}\n");
			commitAll(sb, "seed");
			reanchor([]);
			commitAll(sb, "anchor");
			write(
				lib,
				'const path = require("node:path");\nmodule.exports = { at: (root) => path.join(root, "docs", "data.json") };\n',
			);
			commitAll(sb, "Read a nested file root-relative (#534)");
			reanchor(reachReads);
			const dirty = execFileSync("git", ["status", "--porcelain"], {
				cwd: sb.repo,
				encoding: "utf8",
			});
			if (dirty !== "") commitAll(sb, "Re-anchor the guard (#534)");
		};

		it("refuses a close whose commits left the record stale, naming the drift and --only reachReads", () => {
			setUp({ parentLabels: null });
			buildNestedReadRepo([]);
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("(+docs/data.json)");
			expect(r.stderr).toContain("--rebaseline --only reachReads");
			expect(r.stderr).not.toContain("Re-measure each");
			untouched();
		});

		it("passes where the re-anchor recorded the new read (pair: refuses a close whose commits left the record stale)", () => {
			setUp({ parentLabels: null });
			buildNestedReadRepo(["docs/data.json"]);
			const r = run([]);
			expect(r.status).toBe(0);
		});
	});

	const rewordAndReanchor = () => {
		const stale = fs.readFileSync(path.join(sb.repo, ANCHORS_REL), "utf8");
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		writeAnchors();
		return stale;
	};

	it("passes where HEAD re-anchored the row and a neighbour's dirty copy holds the old digest (#3521)", () => {
		setUp({ parentLabels: null });
		anchored();
		const stale = rewordAndReanchor();
		commitAll(sb, "Re-anchor the guard (#534)");
		fs.writeFileSync(path.join(sb.repo, ANCHORS_REL), stale);
		expect(run([]).status).toBe(0);
	});

	it("refuses where only a neighbour's dirty copy re-anchored the row (#3521)", () => {
		setUp({ parentLabels: null });
		anchored();
		rewordAndReanchor();
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${GUARD_REL}\n`);
		untouched();
	});

	it("passes where the ticket's commit only cut comments", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\n# why it says so\necho rule one\n");
		commitAll(sb, "Explain the guard (#534)");
		expect(run([]).status).toBe(0);
	});

	it("passes where the change came from another tracker's #534", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (gadgets#534)");
		expect(run([]).status).toBe(0);
	});
});
