import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { decide } from "./commit-form.js";
import { buildHostPorts } from "./commit-form-host.js";
import { denyOf, preludeOf } from "./decision-testkit.ts";
import {
	defineTemplate,
	mkScratchDir,
	scratchBase,
	trioTemplate,
} from "./git-fixture.ts";
import type { Decision } from "./guard-entry.js";
import { hostRoot } from "./host-root.js";
import { kitContext, sharedReaders } from "./kit-context.js";
import { buildBashPayload } from "./pretool-guard-testkit.ts";
import { readRuleText } from "./rule-text.js";

export let dir: string;
export let shared: string;
export let worktree: string;
export let elsewhere: string;
let config: string;
let logs: string[];

export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" });

const template = defineTemplate(trioTemplate());

type Verdict = "deny" | "warn" | "allow";

export const judge = (
	command: string,
	cwd = shared,
	session: string | null = "test",
	env: Record<string, string> = {},
): Decision | null => {
	const saved = Object.keys(env).map((k) => [k, process.env[k]] as const);
	for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
	try {
		const root = hostRoot(cwd);
		const payload = buildBashPayload(command, session);
		const log = (what: string, detail?: string) => {
			logs.push(detail ? `${what}\t${detail}` : what);
		};
		return decide(command, {
			...kitContext({ root, payload, log }, sharedReaders(root, log)),
			fallbackCwd: cwd,
			...buildHostPorts({ root }),
		});
	} finally {
		for (const [k, v] of saved) vi.stubEnv(k, v);
	}
};

export const said = (d: Decision | null) => {
	if (d === null) return "";
	return denyOf(d) ?? preludeOf(d) ?? "";
};

export const run = (
	command: string,
	cwd = shared,
	session: string | null = "test",
	env: Record<string, string> = {},
) => said(judge(command, cwd, session, env));

export const verdictOf = (d: Decision | null): Verdict => {
	if (d === null) return "allow";
	if ("deny" in d) return "deny";
	if (!("injectRules" in d)) return "allow";
	return d.prelude && d.injectRules.length === 0 ? "warn" : "allow";
};

export const verdict = (
	command: string,
	cwd = shared,
	env: Record<string, string> = {},
): Verdict => verdictOf(judge(command, cwd, "test", env));

export const readDenyReason = (
	command: string,
	cwd = shared,
	env: Record<string, string> = {},
) => {
	const d = judge(command, cwd, "test", env);
	if (d === null || !("deny" in d))
		throw new Error(`expected a deny for: ${command}`);
	return d.deny;
};

export const handed = (d: Decision | null) => {
	if (d === null || !("injectRules" in d)) return [];
	const skip = new Set(d.skip ?? []);
	return d.injectRules.filter((id) => !skip.has(id));
};

export const handedText = (d: Decision | null) =>
	handed(d)
		.map((id) => readRuleText(id))
		.join("\n\n");

export const logged = () => logs.join("\n");

export const CLOSES = "This commit message closes an issue server-side";

export const NO_VERIFY =
	"This flag skips none of the pre-commit gates on a plain commit or merge";

export const pushHead = (at = shared, ref = "origin/main") =>
	git(at, "update-ref", `refs/remotes/${ref}`, "HEAD");

const useFixture = (root: string) => {
	dir = root;
	config = path.join(root, "config");
	shared = path.join(root, "shared");
	worktree = path.join(root, "wt");
	elsewhere = path.join(root, "elsewhere");
	vi.stubEnv("CLAUDE_CONFIG_DIR", config);
	vi.stubEnv("CLAUDE_PROJECT_DIR", shared);
};

const chmodTree = (root: string, dirMode: number, fileMode?: number) => {
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		const full = path.join(root, entry.name);
		if (entry.isDirectory()) chmodTree(full, dirMode, fileMode);
		else if (entry.isFile() && fileMode !== undefined)
			fs.chmodSync(full, fileMode);
	}
	fs.chmodSync(root, dirMode);
};

let view: string;
let copy: string | null;
let owned: string[];

const SEEDED = [
	"GLOSSARY.md",
	"app/x.ts",
	"app/y.ts",
	"docs/roadmap-digest.md",
	"docs/x.md",
	"scripts/x.sh",
	"scripts/y.sh",
];

const VIEW_PREFIX = "commit-form-view-";

const reclaimDeadViews = () => {
	const base = scratchBase();
	for (const name of fs.readdirSync(base)) {
		const pid = Number(name.slice(VIEW_PREFIX.length).split("-")[0]);
		if (!name.startsWith(VIEW_PREFIX) || !Number.isInteger(pid)) continue;
		try {
			process.kill(pid, 0);
			continue;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ESRCH") continue;
		}
		chmodTree(path.join(base, name), 0o755);
		fs.rmSync(path.join(base, name), { recursive: true, force: true });
	}
};

beforeAll(() => {
	reclaimDeadViews();
	view = mkScratchDir(`${VIEW_PREFIX}${process.pid}-`);
	template.instantiate(view);
	const seeded = path.join(view, "shared");
	for (const rel of SEEDED) {
		fs.mkdirSync(path.dirname(path.join(seeded, rel)), { recursive: true });
		fs.writeFileSync(path.join(seeded, rel), "x\n");
	}
	git(seeded, "add", ...SEEDED);
	git(seeded, "commit", "-qm", "seed");
	pushHead(seeded);
	chmodTree(view, 0o555, 0o444);
	expect(() => fs.writeFileSync(path.join(seeded, "probe"), "")).toThrow(
		/EACCES/,
	);
});

beforeEach(() => {
	logs = [];
	copy = null;
	owned = [];
	useFixture(view);
});

afterEach(() => {
	for (const d of owned) fs.rmSync(d, { recursive: true, force: true });
});

afterAll(() => {
	chmodTree(view, 0o755);
	fs.rmSync(view, { recursive: true, force: true });
});

export const scratch = () => {
	const d = mkScratchDir("commit-form-");
	owned.push(d);
	return d;
};

export const writes = () => {
	if (copy !== null) throw new Error("writes() already ran in this case");
	copy = scratch();
	template.instantiate(copy);
	useFixture(copy);
};

export const newFile = (rel: string, text = "new\n") => {
	fs.mkdirSync(path.dirname(path.join(shared, rel)), { recursive: true });
	fs.writeFileSync(path.join(shared, rel), text);
};

export const seedUnsavedDoc = (doc: string) => {
	writes();
	newFile(doc, "committed\n");
	git(shared, "add", "-A");
	git(shared, "commit", "-qm", "seed");
	fs.writeFileSync(path.join(shared, doc), "an unsaved edit\n");
};
