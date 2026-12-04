import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { stubGhScript } from "./gh-stub.ts";
import { defineTemplate, mkScratchDir, trioTemplate } from "./git-fixture.ts";
import { runCore } from "./guard-core-testkit.ts";
import { buildBashPayload } from "./pretool-guard-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

export let dir: string;
export let shared: string;
export let worktree: string;
export let elsewhere: string;
export let logs: string[];

const template = defineTemplate((root) => {
	trioTemplate()(root);
	const repo = path.join(root, "shared");
	for (const branch of ["feature-x", "spike/x"])
		execFileSync("git", ["branch", branch], { cwd: repo });
	execFileSync("git", ["tag", "v1.2.3"], { cwd: repo });
});

export const branchPublishFixture = () => {
	beforeEach(() => {
		dir = mkScratchDir("branch-publish-");
		shared = path.join(dir, "shared");
		worktree = path.join(dir, "wt");
		elsewhere = path.join(dir, "elsewhere");
		template.instantiate(dir);
		logs = [];
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
};

export function denial(
	command: string,
	cwd = shared,
	env: Record<string, string> = {},
	payload: Record<string, unknown> = buildBashPayload(command, "test"),
): string | null {
	if (env.WFC_GH) vi.stubEnv("WFC_GH", env.WFC_GH);
	const r = runCore("guard-branch-publish", payload, {
		root: shared,
		cwd,
		env,
	});
	logs.push(...r.logs);
	if (!r.output) return null;
	expect(r.output.permissionDecision).toBe("deny");
	return r.output.permissionDecisionReason as string;
}

export const ghAnswering = (verdict: string) =>
	stubGhScript(
		dir,
		`#!/bin/sh\necho "$PWD: $*" >> ${shellQuote(dir)}/gh-calls\n${verdict}\n`,
	).env;

export const readCalls = () =>
	fs.existsSync(`${dir}/gh-calls`)
		? fs.readFileSync(`${dir}/gh-calls`, "utf8")
		: "";
