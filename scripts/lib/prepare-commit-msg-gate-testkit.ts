// isolation-exempt: #5540

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { installHuskyShim } from "./husky-testkit.ts";
import { registerTempCleanup } from "./precommit-gate-harness.js";
import { ROOT } from "./precommit-gate-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

const PRECOMMIT = fs.readFileSync(
	path.join(ROOT, ".husky", "pre-commit"),
	"utf8",
);

export const SCAN = `"\${WFC_GITLEAKS:-gitleaks}" git --staged --redact`;

export const temps = registerTempCleanup();

export const programStub = (exit: number, stderr: string) =>
	`module.exports = { PROGRAM: () => ({ exit: ${exit}, stdout: "", stderr: ${JSON.stringify(stderr)} }) };\n`;

export const HOLD = "scripts/review-hold-gate.js";
export const LOG = "fired.log";

export const SECRET = `AKIA${"2QQ7WZ4KKPFXJ3RN"}`;

export const HAS_GITLEAKS = (() => {
	try {
		execFileSync(process.env.WFC_GITLEAKS || "gitleaks", ["version"], {
			stdio: "ignore",
		});
		return true;
	} catch {
		return false;
	}
})();

function parseStampBlock(): string {
	const lines = PRECOMMIT.split("\n");
	const start = lines.findIndex((l) => l.startsWith("pc_stamp_dir="));
	if (start === -1)
		throw new Error(".husky/pre-commit no longer writes the stand-down stamp");
	const end = lines.findIndex((l, i) => i > start && l === "fi");
	if (end === -1)
		throw new Error("the stamp block in .husky/pre-commit is unclosed");
	return lines.slice(start, end + 1).join("\n");
}

export interface Probe {
	root: string;
	git: (...args: string[]) => Buffer;
	fired: () => string[];
	reset: () => void;
	precommitExits: (code: number) => void;
	precommitBody: (body: string) => void;
	gitDir: (cwd?: string) => string;
}

export function precommitStub(log: string, code: number): string {
	return (
		`echo "pre-commit" >> ${shellQuote(log)}\n` +
		(code === 0
			? `range_set() { false; }\npc_judged="$(git write-tree)"\n${parseStampBlock()}\nexit 0\n`
			: `exit ${code}\n`)
	);
}

const buildTemplate = (root: string) => {
	const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
	git("init", "-q", ".");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");

	const husky = path.join(root, ".husky");
	installHuskyShim(root);
	for (const f of ["prepare-commit-msg", "pre-merge-commit", "commit-msg"])
		fs.copyFileSync(path.join(ROOT, ".husky", f), path.join(husky, f));

	for (const rel of ["scripts/lib/local-hook.sh"]) {
		const dest = path.join(root, rel);
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.copyFileSync(path.join(ROOT, rel), dest);
	}
	for (const rel of [
		"scripts/check-commit-message-closes.js",
		"scripts/commit-msg-dispatch.js",
		"scripts/prepare-commit-msg-dispatch.js",
		"scripts/review-tier-trailer.js",
	])
		fs.symlinkSync(path.join(ROOT, rel), path.join(root, rel));

	const log = path.join(root, LOG);
	fs.writeFileSync(path.join(husky, "pre-commit"), precommitStub(log, 0));
	fs.writeFileSync(path.join(root, HOLD), programStub(0, ""));

	fs.writeFileSync(path.join(root, "base.txt"), "base\n");
	git("add", "--", "base.txt");
	git("commit", "-qm", "base");
};

const template = defineTemplate(buildTemplate);

export function probe(): Probe {
	const root = mkScratchDir("prepare-commit-msg-gate-");
	temps.push(root);
	template.instantiate(root, {
		extraPaths: [path.join(".husky", "pre-commit")],
	});
	const git = (...args: string[]) => execFileSync("git", args, { cwd: root });

	const husky = path.join(root, ".husky");
	const log = path.join(root, LOG);
	const write = (body: string) =>
		fs.writeFileSync(path.join(husky, "pre-commit"), body);
	const exits = (code: number) => write(precommitStub(log, code));

	return {
		root,
		git,
		fired: () =>
			fs.existsSync(log)
				? fs.readFileSync(log, "utf8").split("\n").filter(Boolean)
				: [],
		reset: () => fs.rmSync(log, { force: true }),
		precommitExits: exits,
		precommitBody: write,
		gitDir: (cwd = root) =>
			execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
				cwd,
				encoding: "utf8",
			}).trim(),
	};
}

export function attempt(
	cwd: string,
	...args: string[]
): { code: number; output: string } {
	const r = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, GIT_EDITOR: "true" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	return { code: r.status ?? 1, output: `${r.stdout}${r.stderr}` };
}

export const readBaseBranch = (p: Probe) =>
	execFileSync("git", ["symbolic-ref", "--short", "HEAD"], {
		cwd: p.root,
		encoding: "utf8",
	}).trim();

export function sideBranch(
	p: Probe,
	name: string,
	files: Record<string, string>,
): void {
	const start = readBaseBranch(p);
	p.git("checkout", "-q", "-b", name);
	for (const [rel, body] of Object.entries(files)) {
		fs.writeFileSync(path.join(p.root, rel), body);
		p.git("add", "--", rel);
		p.git("commit", "-qm", rel);
	}
	p.git("checkout", "-q", start);
}

export function diverge(p: Probe): void {
	fs.writeFileSync(path.join(p.root, "base.txt"), "moved\n");
	p.git("commit", "-qm", "moved", "--", "base.txt");
}

export const gitLog = (p: Probe, ...args: string[]) =>
	execFileSync("git", ["log", ...args], { cwd: p.root, encoding: "utf8" });
