import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { denyOf } from "./decision-testkit.ts";
import { defineTemplate, initGitRepo, mkScratchDir } from "./git-fixture.ts";
import { treeClassifier } from "./git-tree.js";
import { fakeKitContext } from "./kit-context-fake.ts";
import type { Repo } from "./registry-atomicity.js";
import { decide } from "./registry-atomicity.js";
import { buildHostPorts } from "./registry-atomicity-host.js";

export function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" });
}

export const hooksFileFor = (scripts: string[]) =>
	`${JSON.stringify(
		{
			hooks: {
				PreToolUse: scripts.map((s) => ({
					matcher: "Bash",
					hooks: [
						{ type: "command", command: `bash "$CLAUDE_PROJECT_DIR"/${s}` },
					],
				})),
			},
		},
		null,
		2,
	)}\n`;

export const hooksFileOf = (
	regs: { event?: string; matcher?: string | null; script: string }[],
) => {
	const hooks: Record<string, unknown[]> = {};
	for (const r of regs) {
		const event = r.event ?? "PreToolUse";
		hooks[event] ??= [];
		hooks[event].push({
			...(r.matcher === null ? {} : { matcher: r.matcher ?? "Bash" }),
			hooks: [
				{ type: "command", command: `bash "$CLAUDE_PROJECT_DIR"/${r.script}` },
			],
		});
	}
	return `${JSON.stringify({ hooks }, null, 2)}\n`;
};

const template = defineTemplate((root) => {
	const hooks = path.join(root, "no-hooks");
	fs.mkdirSync(hooks);
	const repo = path.join(root, "repo");
	initGitRepo(repo, hooks);
	const write = (rel: string, body: string) => {
		fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
		fs.writeFileSync(path.join(repo, rel), body);
	};
	write(
		"self-plugin/hooks/hooks.json",
		hooksFileFor(["scripts/guard-existing.sh"]),
	);
	write(
		"scripts/guard-fire-needles.json",
		`${JSON.stringify({ guards: { "guard-existing.sh": { needles: [] } } }, null, 2)}\n`,
	);
	write(
		"scripts/hook-registrations.test.ts",
		'const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-existing.sh",\n',
	);
	write(
		"scripts/checker-registrations.test.ts",
		"const CALLED_ELSEWHERE = {};\n",
	);
	write("scripts/guard-existing.sh", "#!/usr/bin/env bash\n");
	write("scripts/guard-existing.test.ts", "// covered\n");
	write("scripts/check-existing.js", "// a wired checker\n");
	write("scripts/check-existing.test.ts", "// covered\n");
	write(
		"scripts/caller.sh",
		"#!/usr/bin/env bash\nnode scripts/check-existing.js\n",
	);
	write(".husky/pre-commit", "#!/usr/bin/env bash\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-qm", "wiring");
});

export let dir: string;
export let repo: string;

export function atomicityPerCase(): void {
	beforeEach(() => {
		dir = mkScratchDir("registry-atomicity-");
		template.instantiate(dir);
		repo = path.join(dir, "repo");
	});

	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
}

export function add(rel: string, body: string): void {
	fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
	fs.writeFileSync(path.join(repo, rel), body);
	git(repo, "add", "-N", "--", rel);
}

export function withUnlistableCallers(body: () => void): void {
	const at = path.join(repo, ".github", "workflows");
	fs.mkdirSync(at, { recursive: true });
	fs.chmodSync(at, 0o000);
	try {
		body();
	} finally {
		fs.chmodSync(at, 0o755);
	}
}

export function edit(rel: string, body: string): void {
	fs.writeFileSync(path.join(repo, rel), body);
}

export const CORE_HOOK_FILES =
	"self-plugin/hooks/hooks.json scripts/hook-registrations.test.ts scripts/guard-fire-needles.json";

export function wireCoreHook(script: string): void {
	edit(
		"self-plugin/hooks/hooks.json",
		hooksFileFor(["scripts/guard-existing.sh", `scripts/${script}`]),
	);
	edit(
		"scripts/hook-registrations.test.ts",
		`const REGISTERED_ELSEWHERE = {};\nid: "scripts/guard-existing.sh",\nid: "scripts/${script}",\n`,
	);
	edit(
		"scripts/guard-fire-needles.json",
		`${JSON.stringify(
			{
				guards: {
					"guard-existing.sh": { needles: [] },
					[script]: { needles: [] },
				},
			},
			null,
			2,
		)}\n`,
	);
}

export const buildNoCallerLine = (surface: string) =>
	`no caller: nothing in .husky/, .github/workflows/, ${surface} or another scripts/ file names it`;

export const HOST_NO_CALLER_LINE =
	"no caller: nothing in .husky/, .github/workflows/, .claude/settings.json, another scripts/ file or a `statusChecks` row in .claude/workflow-core.json names it";

export interface Verdict {
	denied: boolean;
	reason: string;
}

export let faults: string[] = [];

export function run(
	command: string,
	cwd = repo,
	env: Record<string, string> = {},
	wrap: (r: Repo) => Repo = (r) => r,
): Verdict {
	faults = [];
	const host = buildHostPorts();
	for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
	let classify:
		| ((dir: string) => import("./git-tree.js").TreeClass)
		| undefined;
	const vars: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env))
		if (v !== undefined) vars[k] = v;
	const d = decide(
		command,
		fakeKitContext({
			fallbackCwd: cwd,
			vars,
			isDir: (p: string) =>
				fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
			moduleOn: () => true,
			treeClass: (tree: string) => {
				classify ??= treeClassifier(repo);
				return classify(tree);
			},
			log: (what: string, detail?: string) =>
				faults.push(detail ? `${what}\t${detail}` : what),
			...host,
			repo: (tree: string, root: string) => wrap(host.repo(tree, root)),
		}),
	);
	const reason = denyOf(d);
	return { denied: Boolean(reason), reason: reason ?? "" };
}

export const readFaultReasons = () => faults.map((f) => f.split("\t")[0]);

export const headUnknown = (rel: string) => (r: Repo) => ({
	...r,
	headNames: (p: string) => (p === rel ? null : r.headNames(p)),
});

export function looseObject(rev: string): string {
	const sha = git(repo, "rev-parse", rev).trim();
	const at = path.join(repo, ".git", "objects", sha.slice(0, 2), sha.slice(2));
	fs.chmodSync(at, 0o644);
	return at;
}

export const commit = (paths: string) => `git commit -m "x" -- ${paths}`;

const CORE_REGISTRIES = [
	"scripts/guard-fire-needles.json",
	"scripts/hook-registrations.test.ts",
	"scripts/checker-registrations.test.ts",
];
export const registrations = (over: Record<string, unknown> = {}) =>
	`${JSON.stringify(
		{ hooks: [], registeredElsewhere: {}, calledElsewhere: {}, ...over },
		null,
		"\t",
	)}\n`;
export const needles = (guards: Record<string, unknown> = {}) =>
	`${JSON.stringify({ guards }, null, "\t")}\n`;
export const buildRow = (
	script: string,
	event = "PreToolUse",
	matcher = "Bash",
) => ({
	event,
	id: `scripts/${script}`,
	matcher,
});

export function adopter({ seeded = true } = {}): void {
	git(
		repo,
		"rm",
		"-q",
		"--",
		...CORE_REGISTRIES,
		"self-plugin/hooks/hooks.json",
	);
	add(".claude/settings.json", hooksFileFor(["scripts/guard-existing.sh"]));
	git(repo, "add", "--", ".claude/settings.json");
	if (seeded) {
		add(
			".claude/registrations.json",
			registrations({ hooks: [buildRow("guard-existing.sh")] }),
		);
		add(
			".claude/guard-fire-needles.json",
			needles({ "guard-existing.sh": { needles: [] } }),
		);
		git(repo, "add", "--", ".claude");
	}
	git(repo, "commit", "-qm", "an adopter's repo");
}
