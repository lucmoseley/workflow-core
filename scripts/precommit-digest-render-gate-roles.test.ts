// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	CHECKER,
	DIGEST,
	fixture,
	GEN,
	ROADMAP,
	runGate,
	STUB_MARKER,
	TRIPLE,
	temps,
	write,
} from "./lib/digest-render-gate-testkit.ts";
import {
	armingPattern,
	cutGateScript,
	gateHead,
	linkedWorktree,
	type TempRepo,
} from "./lib/precommit-gate-harness.js";

function pluginTree(checkerFrom: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "digest-render-plugin-"));
	temps.push(dir);
	write(dir, GEN, "PLUGIN-GENERATOR\n");
	write(dir, CHECKER, fs.readFileSync(path.join(checkerFrom, CHECKER), "utf8"));
	return dir;
}

function coreWorktree(repo: TempRepo): string {
	const wt = linkedWorktree(repo, temps);
	write(wt, DIGEST, "x\n");
	execFileSync("git", ["add", "--", DIGEST], { cwd: wt });
	execFileSync("git", ["rm", "-q", "--", GEN], { cwd: wt });
	return wt;
}

describe("the digest-render gate in an adopter", () => {
	it("passes a commit deleting the host's generator copy", () => {
		const { root } = fixture({
			checkerExit: 0,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
			deleted: [GEN],
		});

		const { code, output } = runGate(root, undefined, pluginTree(root));
		expect(output).not.toContain("DELETES");
		expect(code).toBe(0);
	});

	it("renders that commit's digest through the plugin's generator", () => {
		const { root } = fixture({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
			deleted: [GEN],
		});

		const { code, output } = runGate(root, undefined, pluginTree(root));
		expect(code).toBe(1);
		expect(output).toContain(STUB_MARKER);
		expect(output).toContain("ARG PLUGIN-GENERATOR");
	});

	it("ignores a host copy of the generator", () => {
		const { root } = fixture({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
		});

		const { code, output } = runGate(root, undefined, pluginTree(root));
		expect(code).toBe(1);
		expect(output).toContain("ARG PLUGIN-GENERATOR");
		expect(output).not.toContain("ARG generator committed");
	});

	it("names the plugin's generator, quoted, in the regeneration command", () => {
		const { root } = fixture({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
		});
		const plugin = pluginTree(root);

		expect(runGate(root, undefined, plugin).output).toContain(
			`node "${plugin}/${GEN}" docs/reference-roadmap.html --out`,
		);
	});

	it("passes the deletion through the hook as an adopter runs it, to the plugin's checker", () => {
		const { root } = fixture({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
			deleted: [GEN],
		});
		const plugin = pluginTree(root);
		fs.rmSync(path.join(root, CHECKER));

		const { code, output } = runGate(root, undefined, plugin);
		expect(code).toBe(1);
		expect(output).not.toContain("DELETES");
		expect(output).toContain("ARG PLUGIN-GENERATOR");
	});
});

describe("the digest-render gate in the core", () => {
	it("still refuses a commit deleting the generator, naming the check that reads it", () => {
		const { root } = fixture({
			checkerExit: 0,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
			deleted: [GEN],
		});

		const { code, output } = runGate(root);
		expect(code).toBe(1);
		expect(output).toContain(`the digest-render check reads ${GEN}`);
		expect(output).toContain("this commit DELETES it");
	});

	it("still refuses it with WFC_PLUGIN_ROOT set to the repo itself", () => {
		const { root } = fixture({
			checkerExit: 0,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
			deleted: [GEN],
		});

		const { code, output } = runGate(root, undefined, root);
		expect(code).toBe(1);
		expect(output).toContain("this commit DELETES it");
	});

	it("still refuses it from a worktree, WFC_PLUGIN_ROOT naming the checkout", () => {
		const repo = fixture({ checkerExit: 0, committed: TRIPLE });
		const { root } = repo;
		const wt = coreWorktree(repo);

		const { code, output } = runGate(wt, undefined, root);
		expect(code).toBe(1);
		expect(output).toContain("this commit DELETES it");
	});
});

describe("mutations of the gate are caught by its cases", () => {
	const mutate = (find: string | RegExp, replace: string): string => {
		const original = cutGateScript(CHECKER);
		const mutant = original.replace(find, replace);
		expect(mutant, `mutation '${find}' did not apply`).not.toBe(original);
		return mutant;
	};

	it("stops failing the commit when the refusal is dropped", () => {
		const { root } = fixture({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
		});

		expect(
			runGate(root, mutate(/gate_refuse "\$sg_(status|exit)"/g, ":")).code,
		).toBe(0);
	});

	it("runs out of scope when its path filter is dropped", () => {
		const { root } = fixture({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { "app/page.tsx": "x\n" },
		});

		const { code, output } = runGate(
			root,
			mutate(gateHead(CHECKER), "if true; then\n"),
		);
		expect(code).not.toBe(0);
		expect(output).toContain(STUB_MARKER);
	});

	it("fires on a look-alike when the pattern loses its leading anchor", () => {
		const { root } = fixture({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [`vendor/${ROADMAP}`]: "x\n" },
		});

		const { code, output } = runGate(
			root,
			mutate(armingPattern(CHECKER), armingPattern(CHECKER).replace(/^\^/, "")),
		);
		expect(code).not.toBe(0);
		expect(output).toContain(STUB_MARKER);
	});

	it("reads the working tree's generator when it is dropped from the stage-out", () => {
		const { root } = fixture({
			checkerExit: 1,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
			dirty: { [GEN]: "NEIGHBOUR-HALF-WRITTEN\n" },
		});

		const mutant = mutate(
			'dr_paths="$dr_paths $dr_gen_rel"',
			'dr_gen="$dr_gen_rel"',
		);
		expect(runGate(root, mutant).output).toContain("NEIGHBOUR");
	});

	it("refuses the adopter's deletion when the plugin branch is dropped", () => {
		const { root } = fixture({
			checkerExit: 0,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
			deleted: [GEN],
		});

		const mutant = mutate(/\[ -n "\$\{WFC_PLUGIN_ROOT:-\}" \]/, "false");
		const { code, output } = runGate(root, mutant, pluginTree(root));
		expect(code).toBe(1);
		expect(output).toContain("this commit DELETES it");
	});

	it("treats the core as an adopter when the own-top test is dropped", () => {
		const { root } = fixture({
			checkerExit: 0,
			committed: TRIPLE,
			staged: { [DIGEST]: "x\n" },
			deleted: [GEN],
		});

		const mutant = mutate(
			'[ "$dr_plugin" != "$(pwd -P)" ] && [ "$dr_plugin" != "$dr_canon" ]',
			"true",
		);
		expect(runGate(root, mutant, root).code).toBe(0);
	});

	it("treats a core worktree as an adopter when the checkout test is dropped", () => {
		const repo = fixture({ checkerExit: 0, committed: TRIPLE });
		const { root } = repo;
		const wt = coreWorktree(repo);

		const mutant = mutate(' && [ "$dr_plugin" != "$dr_canon" ]', "");
		expect(runGate(wt, mutant, root).code).toBe(0);
	});
});
