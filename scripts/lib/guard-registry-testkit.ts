import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readProgramLibs } from "../lib-closure-fixture.ts";
import {
	defineTemplate,
	identityRepoTemplate,
	scratchPerCase,
} from "./git-fixture.ts";
import { coreCall } from "./precommit-gate-testkit.ts";
import { GATES } from "./precommit-gates.js";
import {
	ACCESSOR_LIBS,
	citedRuleIds,
	emittedRuleIds,
} from "./rule-emission-calls.js";
import { CORE_RULES, RULES_DIR } from "./rule-text.js";
import { runInProcess } from "./run-in-process.js";

export const REAL_SCRIPT = path.join(
	__dirname,
	"..",
	"check-guard-registry.js",
);
export const SELF_PLUGIN_HOOKS = "self-plugin/hooks/hooks.json";

export interface Fixture {
	claude?: string;
	files?: Record<string, string>;
}

const FIXTURE_LIBS = new Set([
	...readProgramLibs("check-guard-registry.js"),
	...readProgramLibs("landing-registry-gate.js"),
	"rule-text.sh",
]);

const RULE_INCLUDE = /\{rule:([a-z0-9]+(?:-[a-z0-9]+)*)\}/g;

const CLOSURE_WIRING = ".github/workflows/guard-registry.yml";

const namedRuleIds = (text: string): string[] =>
	[...emittedRuleIds(text), ...citedRuleIds(text)].map(({ id }) => id);

let closureNames: Map<string, string[]> | undefined;

function readClosureNames(): Map<string, string[]> {
	closureNames ??= new Map(
		[...FIXTURE_LIBS]
			.filter((lib) => !ACCESSOR_LIBS.includes(lib))
			.map((lib) => [
				`scripts/lib/${lib}`,
				namedRuleIds(fs.readFileSync(path.join(__dirname, lib), "utf8")),
			]),
	);
	return closureNames;
}

function seatFragments(store: string, ids: Set<string>): void {
	fs.mkdirSync(store, { recursive: true });
	const seat = (id: string): string => {
		const src = path.join(CORE_RULES, `${id}.txt`);
		const dest = path.join(store, `${id}.txt`);
		if (!fs.existsSync(src)) return "";
		fs.copyFileSync(src, dest);
		return fs.readFileSync(src, "utf8");
	};
	for (const id of ids)
		for (const m of seat(id).matchAll(RULE_INCLUDE)) if (m[1]) seat(m[1]);
}

// #7201
function seatClosureRules(root: string, files: Record<string, string>): void {
	const ids = new Set<string>();
	const printing: string[] = [];
	for (const [rel, real] of readClosureNames()) {
		const named = rel in files ? namedRuleIds(files[rel] ?? "") : real;
		if (named.length > 0) printing.push(rel);
		for (const id of named) ids.add(id);
	}
	if (printing.length === 0) return;
	seatFragments(path.join(root, RULES_DIR), ids);
	const wiring = path.join(root, CLOSURE_WIRING);
	fs.mkdirSync(path.dirname(wiring), { recursive: true });
	fs.appendFileSync(
		wiring,
		`\njobs:\n  closure:\n    steps:\n${printing.map((rel) => `      - run: node ${rel}\n`).join("")}`,
	);
}

export const ANCHORS = ".claude/guard-registry-anchors.json";

export const IMPLICIT_MANIFEST = ".claude/implicit-behaviours.json";

export const ACTING_ROW = {
	IMPLICIT: "rewrites the file the session just wrote.",
	JUSTIFIED: "fail-safe — an unformatted file is read as a clobber later.",
	DEFEAT: "none — every failure path exits 0.",
	TREE: "host — reads the host root's stores.",
};

export function buildImplicitRows(
	rows: Record<string, Record<string, string | string[]>>,
): Record<string, string> {
	return { [IMPLICIT_MANIFEST]: JSON.stringify(rows) };
}

export function readAnchors(root: string): Record<string, string> {
	return JSON.parse(fs.readFileSync(path.join(root, ANCHORS), "utf8"));
}

export function dropOwnDigests(root: string): void {
	const rows = readAnchors(root);
	for (const g of Object.keys(rows)) rows[g] = rows[g]?.split(":")[0] ?? "";
	fs.writeFileSync(
		path.join(root, ANCHORS),
		`${JSON.stringify(rows, null, "\t")}\n`,
	);
}

// #7517
export function perCaseRoots(prefix: string) {
	const scratch = scratchPerCase(prefix, { outsideRepo: true });
	const mint = (name: string): string =>
		fs.mkdtempSync(path.join(scratch(), name));
	const build = (fx: Fixture): string => {
		const root = mint("root-");
		buildInto(root, fx);
		return root;
	};
	const committedRepo = (
		fx: Fixture,
		prepare?: (root: string) => void,
	): string => {
		const root = mint("root-");
		commitInto(root, fx, prepare);
		return root;
	};
	return { mint, build, committedRepo };
}

export function buildInto(root: string, fx: Fixture): void {
	const libs = path.join(root, "scripts", "lib");
	fs.mkdirSync(libs, { recursive: true });
	for (const lib of fs.readdirSync(__dirname))
		if (FIXTURE_LIBS.has(lib))
			fs.copyFileSync(path.join(__dirname, lib), path.join(libs, lib));
	fs.copyFileSync(
		REAL_SCRIPT,
		path.join(root, "scripts", "check-guard-registry.js"),
	);
	if (fx.claude !== undefined)
		fs.writeFileSync(path.join(root, "CLAUDE.md"), fx.claude);
	const files = {
		"package.json": "{}",
		[SELF_PLUGIN_HOOKS]: '{"hooks": {}}',
		...fx.files,
	};
	for (const [rel, body] of Object.entries(files)) {
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, body);
	}
	seatClosureRules(root, files);
}

export interface Result {
	code: number;
	kinds: string[];
	report: string;
	json: {
		regionCount: number;
		ruleCount: number;
		byMarker: Record<string, number>;
		findings: {
			kind: string;
			file: string;
			detail: string;
			line: number;
			message: string;
		}[];
		warnings: {
			kind: string;
			guard: string;
			detail: string;
			rules: { file: string; line: number; gist: string }[];
			spans?: { span: string; coverage: number }[];
		}[];
	};
}

export function reviewEnv(root: string, env: Record<string, string> = {}) {
	const { WFC_RULES_DIR: _drop, ...outer } = process.env;
	return { ...outer, CLAUDE_PROJECT_DIR: root, ...env };
}

export function reviewIn(
	root: string,
	paths: string[] = [],
	env: Record<string, string> = {},
): string {
	const r = runInProcess(
		path.join(root, "scripts", "check-guard-registry.js"),
		["--review", ...paths],
		{ env: reviewEnv(root, env), cwd: root },
	);
	if (r.status !== 0)
		throw new Error(`--review exited ${r.status}\n${r.stdout}${r.stderr}`);
	return r.stdout;
}

export const NEIGHBOUR = "neighbour-session";

export function buildLock(rel: string, { alive = true } = {}) {
	return {
		path: rel,
		sessionId: NEIGHBOUR,
		pid: 4242,
		alive,
		claimedAt: new Date().toISOString(),
	};
}

export function ownLocks(root: string, session: string, except: string[] = []) {
	const args = ["status", "--porcelain=v1", "-uall", "--no-renames", "-z"];
	return execFileSync("git", args, { cwd: root, encoding: "utf8" })
		.split("\0")
		.filter((e) => e.length > 3)
		.map((e) => e.slice(3))
		.filter((rel) => !except.includes(rel))
		.map((rel) => ({ ...buildLock(rel), sessionId: session }));
}

export function buildOwnClaimsEnv(root: string, session = "self-session") {
	return {
		CLAUDE_CODE_SESSION_ID: session,
		WFC_ANCHOR_LOCKS: JSON.stringify(ownLocks(root, session)),
	};
}

export function run(
	root: string,
	extra: string[] = [],
	{ cwd, env = {} }: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Result {
	const {
		status: code,
		stdout,
		stderr,
	} = runInProcess(
		path.join(root, "scripts", "check-guard-registry.js"),
		["--json", ...extra],
		{
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: root,
				WFC_RULES_DIR: "",
				WFC_RULES_FALLBACK_DIR: "",
				WFC_CHECK_SAY_FD: "2",
				...env,
			},
			cwd: cwd ?? root,
		},
	);
	const json = JSON.parse(stdout);
	return {
		code,
		kinds: json.findings
			.filter((f: { severity: string }) => f.severity === "FAIL")
			.map((f: { tag: string }) => f.tag),
		json,
		report: stderr,
	};
}

export function region(...rules: string[]): string {
	return [
		"## Conventions",
		"",
		"<!-- guard-registry:begin -->",
		"",
		...rules,
		"",
		"<!-- guard-registry:end -->",
		"",
	].join("\n");
}

export function hooksWiring(...guards: string[]): string {
	return JSON.stringify({
		hooks: {
			PreToolUse: guards.map((g) => ({
				matcher: "Bash",
				hooks: [{ type: "command", command: `"$CLAUDE_PROJECT_DIR"/${g}` }],
			})),
		},
	});
}

export function buildEventWiring(event: string, ...scripts: string[]): string {
	return JSON.stringify({
		hooks: {
			[event]: [
				{
					matcher: "Bash",
					hooks: scripts.map((s) => ({
						type: "command",
						command: `"$CLAUDE_PROJECT_DIR"/${s}`,
					})),
				},
			],
		},
	});
}

export const SOURCES_DENY = '#!/bin/sh\nsource "$(dirname "$0")/lib/deny.sh"\n';

export const TWO_GUARDS: Fixture = {
	claude: region(
		"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies the checkout.",
		"- Never amend. **Enforced** (#111): `scripts/guard-amend.sh` denies it.",
	),
	files: {
		"scripts/guard-branch.sh": `${SOURCES_DENY}exit 2\n`,
		"scripts/guard-amend.sh": "#!/bin/sh\nexit 2\n",
		"scripts/lib/deny.sh": "deny() { exit 2; }\n",
		[SELF_PLUGIN_HOOKS]: hooksWiring(
			"scripts/guard-branch.sh",
			"scripts/guard-amend.sh",
		),
	},
};

const identifiedRepo = defineTemplate(identityRepoTemplate);

export function commitInto(
	root: string,
	fx: Fixture,
	prepare?: (root: string) => void,
): void {
	buildInto(root, fx);
	prepare?.(root);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: root, encoding: "utf8" });
	identifiedRepo.instantiate(root);
	git("add", "-A");
	git("commit", "-qm", "x");
}

export function anchorExpiryKit() {
	const anchored = defineTemplate(
		{
			twoDigest: (r) =>
				commitInto(r, TWO_GUARDS, (at) => reviewIn(at, [], buildClaimsEnv())),
			oneDigest: (r) =>
				commitInto(r, TWO_GUARDS, (at) => {
					reviewIn(at, [], buildClaimsEnv());
					dropOwnDigests(at);
				}),
		},
		{ outsideRepo: true },
	);
	const { mint, committedRepo } = perCaseRoots("guard-registry-expiry-");

	function stagingRepo({ oneDigest = false } = {}) {
		const root = anchored.instantiate(
			mint("repo-"),
			oneDigest ? "oneDigest" : "twoDigest",
		);
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: root, encoding: "utf8" });
		const stage = (files: Record<string, string>, also: string[] = []) => {
			for (const [rel, body] of Object.entries(files))
				fs.writeFileSync(path.join(root, rel), body);
			git("add", "--", ...Object.keys(files), ...also);
		};
		return { root, git, stage };
	}

	function buildClaimsEnv(locks: unknown[] = []) {
		return {
			CLAUDE_CODE_SESSION_ID: "self-session",
			WFC_ANCHOR_LOCKS: JSON.stringify(locks),
		};
	}
	const gate = (root: string, locks: unknown[] = []) =>
		run(root, ["--against", "HEAD"], { env: buildClaimsEnv(locks) });
	const review = (root: string, paths: string[]) =>
		reviewIn(root, paths, buildOwnClaimsEnv(root));
	const readHookLine = () => {
		const row = GATES.find((g) => g.id === "guard-registry");
		if (!row)
			throw new Error("no guard-registry row in lib/precommit-gates.js");
		return `${coreCall("node", row.script)} ${row.args.join(" ")} || exit "$?"`;
	};
	function hookCommitter(root: string, locks: unknown[] = []) {
		const hook = path.join(root, ".git", "hooks", "pre-commit");
		fs.writeFileSync(hook, `#!/bin/sh\n${readHookLine()}\n`, { mode: 0o755 });
		const env = {
			...reviewEnv(root, buildClaimsEnv(locks)),
			WFC_RULES_DIR: "",
			WFC_RULES_FALLBACK_DIR: "",
		};
		return (...paths: string[]) =>
			spawnSync("git", ["commit", "-qm", "x", "--", ...paths], {
				cwd: root,
				encoding: "utf8",
				env,
			});
	}
	const added = (r: Result) =>
		r.json.findings
			.filter((f) => (f as { tag?: string }).tag === "NEW-FAULT")
			.map((f) => f.message);
	function hookedRepo(hookRel: string) {
		const repo = stagingRepo();
		const hook = path.join(repo.root, hookRel);
		fs.mkdirSync(path.dirname(hook), { recursive: true });
		fs.writeFileSync(hook, "#!/bin/sh\nexit 0\n");
		repo.git("add", "--", hookRel);
		review(repo.root, [hookRel]);
		repo.git("add", "--", ANCHORS);
		repo.git("commit", "-qm", "hook");
		return { ...repo, hook };
	}
	const readPrintedReview = (stderr: string) => {
		const line = /^ +node \S+ --review ([^<\n]+)$/m.exec(stderr)?.[1];
		if (!line) throw new Error(`no --review line in\n${stderr}`);
		return line.split(" ");
	};
	return {
		committedRepo,
		mint,
		stagingRepo,
		hookedRepo,
		readPrintedReview,
		buildClaimsEnv,
		gate,
		review,
		readHookLine,
		hookCommitter,
		added,
	};
}
