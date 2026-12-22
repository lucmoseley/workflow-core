import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { installHuskyShim } from "./husky-testkit.ts";
import { registerTempCleanup } from "./precommit-gate-harness.js";
import { ROOT } from "./precommit-gate-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

export const HOOK_REL = ".husky/pre-applypatch";
export const PRINTER_REL = "scripts/pre-applypatch-refusal.js";

export const temps = registerTempCleanup();

const LOG = "fired.log";

interface Probe {
	root: string;
	git: (...args: string[]) => Buffer;
	fired: () => string[];
	reset: () => void;
	gitDir: () => string;
	base: string;
}

const buildTemplate = (root: string) => {
	const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
	git("init", "-q", ".");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");

	const husky = path.join(root, ".husky");
	installHuskyShim(root);
	fs.copyFileSync(
		path.join(ROOT, HOOK_REL),
		path.join(husky, "pre-applypatch"),
	);
	fs.mkdirSync(path.join(root, "scripts"));
	fs.copyFileSync(path.join(ROOT, PRINTER_REL), path.join(root, PRINTER_REL));
	fs.symlinkSync(
		path.join(ROOT, "scripts", "lib"),
		path.join(root, "scripts", "lib"),
	);

	const log = path.join(root, LOG);
	for (const f of ["pre-commit", "prepare-commit-msg"])
		fs.writeFileSync(
			path.join(husky, f),
			`echo ${shellQuote(f)} >> ${shellQuote(log)}\nexit 0\n`,
		);

	fs.writeFileSync(path.join(root, "base.txt"), "base\n");
	git("add", "--", "base.txt");
	git("commit", "-qm", "base");
};

const template = defineTemplate(buildTemplate);

export function buildProbe(): Probe {
	const root = mkScratchDir("pre-applypatch-gate-");
	temps.push(root);
	template.instantiate(root, {
		extraPaths: [
			path.join(".husky", "pre-commit"),
			path.join(".husky", "prepare-commit-msg"),
		],
	});
	const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
	const log = path.join(root, LOG);

	return {
		root,
		git,
		fired: () =>
			fs.existsSync(log)
				? fs.readFileSync(log, "utf8").split("\n").filter(Boolean)
				: [],
		reset: () => fs.rmSync(log, { force: true }),
		gitDir: () =>
			execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
				cwd: root,
				encoding: "utf8",
			}).trim(),
		base: execFileSync("git", ["symbolic-ref", "--short", "HEAD"], {
			cwd: root,
			encoding: "utf8",
		}).trim(),
	};
}

export function run(
	cwd: string,
	args: string[],
	extraEnv: Record<string, string | undefined> = {},
): { code: number; output: string } {
	const env: Record<string, string | undefined> = {
		...process.env,
		GIT_EDITOR: "true",
		...extraEnv,
	};
	for (const [k, v] of Object.entries(extraEnv))
		if (v === undefined) delete env[k];
	const r = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	return {
		code: r.status ?? 1,
		output: `${r.stdout ?? ""}${r.stderr ?? ""}`,
	};
}

export function attempt(
	cwd: string,
	...args: string[]
): { code: number; output: string } {
	return run(cwd, args);
}

export function buildScannerStub(dir: string, code: number): string {
	const bin = path.join(dir, `scanner-exit-${code}`);
	fs.writeFileSync(
		bin,
		`#!/bin/sh\necho "STUB SCANNER RAN" >&2\nexit ${code}\n`,
	);
	fs.chmodSync(bin, 0o755);
	return bin;
}

export function buildSideBranch(p: Probe, files: Record<string, string>): void {
	p.git("checkout", "-q", "-b", "side");
	for (const [rel, body] of Object.entries(files)) {
		fs.writeFileSync(path.join(p.root, rel), body);
		p.git("add", "--", rel);
		p.git("commit", "-qm", rel);
	}
	p.git("checkout", "-q", p.base);
}

export function diverge(p: Probe): void {
	fs.writeFileSync(path.join(p.root, "base.txt"), "moved\n");
	p.git("commit", "-qm", "moved", "--", "base.txt");
}

export function buildSidePatch(p: Probe): string {
	const dir = path.join(p.root, "patches");
	p.git("format-patch", "-1", "side", "-o", dir, "-q");
	const file = fs
		.readdirSync(dir)
		.map((f) => path.join(dir, f))
		.find((f) => f.endsWith(".patch"));
	if (!file) throw new Error("git format-patch wrote no patch");
	return file;
}

export const gitLog = (p: Probe, ...args: string[]) =>
	execFileSync("git", ["log", ...args], { cwd: p.root, encoding: "utf8" });
