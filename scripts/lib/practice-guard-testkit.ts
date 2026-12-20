import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { guardOutput, spawnGuard } from "./pretool-guard-testkit.ts";

export const SCRIPT = path.resolve(__dirname, "..", "practice-guard.sh");
const CONFIG_DIR_LIB = path.resolve(__dirname, "config-dir.sh");
const CRAFTS = path.resolve(
	__dirname,
	"..",
	"..",
	"docs",
	"practice-crafts.md",
);
const SESSION = "s1";
export const NO_LIST =
	/^practice-guard: no craft list at .*, so nothing is judged\n$/;
export const RANKING =
	"A project's docs, open-source or company-run, earn the top tier only for how that project's own product behaves or is configured";

export let dir: string;
export let hook: string;
export let machineHook: string;
export let home: string;
export let repo: string;
export let list: string;
export let crafts: string;
export let tmp: string;

export const install = (at: string) => {
	fs.mkdirSync(path.join(path.dirname(at), "lib"), { recursive: true });
	fs.copyFileSync(SCRIPT, at);
	fs.copyFileSync(
		CONFIG_DIR_LIB,
		path.join(path.dirname(at), "lib", "config-dir.sh"),
	);
	fs.chmodSync(at, 0o755);
	return at;
};

const MACHINE_LIST =
	"- machine-only-craft: a craft only the machine list holds.";

beforeAll(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "practice-guard-")),
	);
	const plugin = path.join(dir, "plugin");
	hook = install(path.join(plugin, "scripts", "practice-guard.sh"));
	fs.mkdirSync(path.join(plugin, "docs"), { recursive: true });
	fs.copyFileSync(CRAFTS, path.join(plugin, "docs", "practice-crafts.md"));
	list = fs.readFileSync(CRAFTS, "utf8").trimEnd();
	crafts = `The crafts: ${[...list.matchAll(/^- ([^:]+): /gm)].map((m) => m[1]).join(", ")}.`;
	home = path.join(dir, "home");
	machineHook = install(
		path.join(home, ".claude", "hooks", "practice-guard.sh"),
	);
	fs.writeFileSync(
		path.join(home, ".claude", "practice-crafts.md"),
		`${MACHINE_LIST}\n`,
	);
	repo = path.join(dir, "repo");
	execFileSync("git", ["init", "-q", repo]);
	fs.mkdirSync(path.join(repo, "docs"));
	fs.mkdirSync(path.join(dir, "loose"));
});

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(dir, "tmp-"));
});

afterAll(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export const buildSpawnOptions = (
	homeDir: string,
	env: Record<string, string> = {},
) => ({
	project: repo,
	config: path.join(homeDir, ".claude"),
	env: { HOME: homeDir, XDG_RUNTIME_DIR: tmp, ...env },
});

export const run = (
	toolName: string,
	toolInput: Record<string, string>,
	{
		session = SESSION,
		agent,
		homeDir = home,
		stderr,
		script = hook,
	}: {
		session?: string;
		agent?: string;
		homeDir?: string;
		stderr?: RegExp;
		script?: string;
	} = {},
) =>
	guardOutput(
		script,
		{
			session_id: session,
			...(agent ? { agent_id: agent } : {}),
			tool_name: toolName,
			tool_input: toolInput,
		},
		{ ...buildSpawnOptions(homeDir), stderr },
	);

export const note = (slug: string) =>
	path.join(repo, "docs", "practice", `${slug}.md`);

const TODAY = "2026-06-15";
export const FIVE_MONTHS_AGO = "2026-01-15";
export const SIX_MONTHS_LESS_A_DAY = "2025-12-16";
export const SIX_MONTHS_AGO = "2025-12-15";
export const SEVEN_MONTHS_AGO = "2025-11-15";

type Block = Record<string, unknown>;
export const buildText = (body: string): Block => ({
	type: "text",
	text: body,
});
export const buildToolUse = (
	name: string,
	input: Record<string, string>,
): Block => ({
	type: "tool_use",
	name,
	input,
});
export const wrote = (filePath: string) =>
	buildToolUse("Write", { file_path: filePath, content: "x" });
export const declared = (line: string) =>
	buildText(`Done.\n\n**Practice:** ${line}`);

export const stop = (
	blocks: (Block | string)[],
	{
		session = SESSION,
		env = {},
		active = false,
		stderr = /^$/,
		script = hook,
		homeDir = home,
		cwd = repo,
	}: {
		session?: string;
		env?: NodeJS.ProcessEnv;
		active?: boolean;
		stderr?: RegExp;
		script?: string;
		homeDir?: string;
		cwd?: string;
	} = {},
) => {
	const transcript = path.join(tmp, "transcript.jsonl");
	fs.writeFileSync(
		transcript,
		blocks
			.map((b) =>
				typeof b === "string"
					? b
					: JSON.stringify({
							type: "assistant",
							isSidechain: false,
							cwd: repo,
							message: { content: [b] },
						}),
			)
			.join("\n"),
	);
	const r = spawnGuard(
		script,
		{
			session_id: session,
			transcript_path: transcript,
			cwd,
			hook_event_name: "Stop",
			stop_hook_active: active,
		},
		{
			project: repo,
			config: path.join(homeDir, ".claude"),
			args: ["stop"],
			env: {
				HOME: homeDir,
				XDG_RUNTIME_DIR: tmp,
				CLAUDE_JOB_DIR: "",
				PRACTICE_GUARD_TODAY: TODAY,
				...env,
			},
		},
	);
	expect(r.status).toBe(0);
	expect(r.stderr).toMatch(stderr);
	const out = r.stdout.trim();
	if (!out) return null;
	const verdict = JSON.parse(out);
	expect(verdict.decision).toBe("block");
	return verdict.reason as string;
};

export const stopLimb = () => {
	const code = () => path.join(repo, "src", "a.js");
	const fresh = "docs/practice/shell-scripting-and-hooks.md";
	const stale = "docs/practice/test-design-and-reliability.md";
	const undated = "docs/practice/code-review-process.md";
	const precedent = "docs/research/logo-precedent.md";
	const bad = "docs/practice/technical-documentation.md";
	const boundary = "docs/practice/web-frontend-development.md";
	const lastDay = "docs/practice/data-schema-and-validation.md";
	const pluginNote = () =>
		path.join(dir, "plugin", "docs", "practice", "llm-evaluation.md");
	const noKind =
		'is no exempt kind: the line opens with a kind\'s whole phrase, its last word singular or plural, and no word before it but "a", "an" or "the", as in "version bump of biome"';
	const clause = (phrase: string) =>
		`adds a second clause to the exempt kind "${phrase}"`;
	const holds = (char: string) =>
		`holds "${char}", off the tail's allowlist: ASCII letters and digits, spaces, "#", "'", "@", and a "-", "." or "/" inside a word`;
	const nbsp = "\u00a0";

	beforeAll(() => {
		fs.writeFileSync(path.join(repo, ".gitignore"), "scratch/\n");
		fs.mkdirSync(path.join(repo, "docs", "practice"), { recursive: true });
		fs.mkdirSync(path.join(repo, "docs", "research"), { recursive: true });
		const dated = (when: string) => `# craft\n\nResearched: ${when}\n`;
		fs.writeFileSync(path.join(repo, fresh), dated(FIVE_MONTHS_AGO));
		fs.writeFileSync(path.join(repo, stale), dated(SEVEN_MONTHS_AGO));
		fs.writeFileSync(path.join(repo, boundary), dated(SIX_MONTHS_AGO));
		fs.writeFileSync(path.join(repo, lastDay), dated(SIX_MONTHS_LESS_A_DAY));
		fs.writeFileSync(path.join(repo, undated), "# craft\n");
		fs.writeFileSync(path.join(repo, bad), dated("2026-13-45"));
		fs.writeFileSync(path.join(repo, precedent), "# logo precedent\n");
		fs.mkdirSync(path.dirname(pluginNote()), { recursive: true });
		fs.writeFileSync(pluginNote(), dated(FIVE_MONTHS_AGO));
		fs.writeFileSync(path.join(dir, "plugin", stale), dated(FIVE_MONTHS_AGO));
	});

	const refusesSkipped = (kind: string, says: string) => {
		const reason = stop([wrote(code()), declared(`skipped — ${kind}`)]);
		const named = kind.replace(/\)$/, "").replaceAll("\u200b", "");
		expect(reason).toContain(`skipped names "${named}", which ${says}`);
		expect(reason).toContain(list);
	};

	return {
		code,
		refusesSkipped,
		fresh,
		stale,
		undated,
		precedent,
		bad,
		boundary,
		lastDay,
		pluginNote,
		noKind,
		clause,
		holds,
		nbsp,
	};
};
