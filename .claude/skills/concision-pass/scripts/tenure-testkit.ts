import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { ignoreFailure } from "../../../../scripts/lib/caught.js";
import { runInProcess } from "../../../../scripts/lib/run-in-process.js";

export const TENURE = path.resolve(__dirname, "tenure.js");

export const SENTENCE =
	"A reward code is single use and expires ninety days after it is issued.";

export let repo: string;

export let ghStub: string;

export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: repo, encoding: "utf8" });

export const write = (rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
	fs.writeFileSync(path.join(repo, rel), body);
};

export const commit = (rel: string, message: string) => {
	git("add", "--", rel);
	git("commit", "-m", message);
};

export const stubGh = (body: string, code = 0) => {
	fs.writeFileSync(
		ghStub,
		`#!/bin/sh\ncat <<'JSON'\n${body}\nJSON\nexit ${code}\n`,
		{ mode: 0o755 },
	);
};

export const runIn = (cwd: string, ...args: string[]) => {
	const r = runInProcess(TENURE, args, {
		cwd,
		env: { ...process.env, WFC_GH: ghStub, TENURE_WORKER: "1" },
	});
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

export const run = (...args: string[]) => runIn(repo, ...args);

export function setUpTenureRepo(): void {
	beforeEach(() => {
		repo = fs.mkdtempSync(path.join(os.tmpdir(), "tenure-"));
		ghStub = path.join(repo, "gh-stub");
		stubGh("[]");
		git("init", "-b", "main");
		git("config", "user.email", "t@example.com");
		git("config", "user.name", "T");
		write("scripts/placeholder.js", "// nothing\n");
		write("docs/doc-map.md", "# doc map\n");
		git("add", "-A");
		git("commit", "-m", "seed");
	});
	afterEach(() => {
		ignoreFailure(() =>
			process.kill(Number(fs.readFileSync(`${ghStub}.pid`, "utf8")), "SIGKILL"),
		);
		fs.rmSync(repo, { recursive: true, force: true });
	});
}
