import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { type StubGh, stubGhScript } from "./gh-stub.ts";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

export const SCRIPT = path.resolve(__dirname, "..", "check-gates.js");

export let dir: string;
export let ghLog: string;

export interface Issue {
	number: number;
	body: string;
	title?: string;
	state?: string;
	labels?: { name: string }[];
	pull_request?: object;
}

export const gatedOn = (
	command: string | null,
	condition = "the thing has happened",
) =>
	`Prose above.\n\n**Gated on:** ${condition}${
		command === null ? "" : ` — check: ${command}`
	} — abandon if: the ticket stops mattering\n`;

const page = (file: string, issues: Issue[], state: string) =>
	fs.writeFileSync(
		file,
		JSON.stringify([
			issues.map((i) => ({
				title: `t${i.number}`,
				html_url: `http://example/${i.number}`,
				state,
				...i,
			})),
		]),
	);

export const WATCH = [{ name: "watch:closed" }];

export const stubGh = (
	issues: Issue[],
	{ failing = false, closed = [] as Issue[] } = {},
) => {
	const open = path.join(dir, "issues.json");
	const shut = path.join(dir, "closed.json");
	page(open, issues, "open");
	page(shut, closed, "closed");
	return stubGhScript(
		dir,
		`#!/bin/sh\nprintf '%s\\n' "$*" >> ${shellQuote(ghLog)}\ncase "$*" in *state=closed*) cat ${shellQuote(shut)};; *) cat ${shellQuote(open)};; esac\n`,
		{ failing },
	);
};

export const run = (
	args: string[],
	stub: StubGh,
	env: NodeJS.ProcessEnv = {},
) => {
	const r = runInProcess(SCRIPT, args, {
		env: { ...process.env, CLAUDE_PROJECT_DIR: dir, ...stub?.env, ...env },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "gates-test-"));
	ghLog = path.join(dir, "gh.log");
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});
