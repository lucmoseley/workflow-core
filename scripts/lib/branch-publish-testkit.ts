import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { dataOrThrow, readText } from "./file-read.js";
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

const SHARED = "shared";

const template = defineTemplate((root) => {
	trioTemplate()(root);
	const repo = path.join(root, SHARED);
	for (const branch of ["feature-x", "spike/x"])
		execFileSync("git", ["branch", branch], { cwd: repo });
	execFileSync("git", ["tag", "v1.2.3"], { cwd: repo });
});

export const branchPublishFixture = () => {
	beforeEach(() => {
		dir = mkScratchDir("branch-publish-");
		shared = path.join(dir, SHARED);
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

export const callsPath = () => path.join(dir, "gh-calls");

export const ghAnswering = (verdict: string) =>
	stubGhScript(
		dir,
		`#!/bin/sh\necho "$PWD: $*" >> ${shellQuote(callsPath())}\n${verdict}\n`,
	).env;

export const readCalls = () => dataOrThrow(readText(callsPath())) ?? "";
