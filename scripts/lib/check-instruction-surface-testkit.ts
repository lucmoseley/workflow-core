import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { writeFaultyGit } from "./git-fault-fake.ts";
import {
	defineTemplate,
	identityRepoTemplate,
	type TemplateHandle,
} from "./git-fixture.ts";
import { gitIn, writeIn } from "./repo-tree-testkit.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(
	__dirname,
	"..",
	"check-instruction-surface.js",
);

export let dir = "";

export const write = (p: string, body: string) => writeIn(dir, p, body);

export const settings = (byEvent: Record<string, number>) => {
	const hooks: Record<string, unknown[]> = {};
	for (const [event, n] of Object.entries(byEvent))
		hooks[event] = [
			{
				matcher: "Bash",
				hooks: Array.from({ length: n }, (_, i) => ({
					type: "command",
					command: `scripts/h${i}.sh`,
				})),
			},
		];
	return JSON.stringify({ hooks }, null, "\t");
};

export const skillIn = (at: string, name: string, disabled = false) =>
	writeIn(
		at,
		`.claude/skills/${name}/SKILL.md`,
		`---\nname: ${name}\ndescription: does ${name}\n${disabled ? "disable-model-invocation: true\n" : ""}---\n\nbody\n`,
	);

export const skill = (name: string, disabled = false) =>
	skillIn(dir, name, disabled);

export const buildTreeIn = (at: string) => {
	writeIn(at, "CLAUDE.md", "x".repeat(1000));
	writeIn(at, "AGENTS.md", "y".repeat(500));
	writeIn(at, "docs/working-contract.md", "z".repeat(100));
	writeIn(at, ".claude/output-styles/core-voice.md", "w".repeat(200));
	writeIn(at, ".claude/settings.json", settings({ PreToolUse: 2, Stop: 1 }));
	skillIn(at, "alpha");
	skillIn(at, "beta", true);
	writeIn(at, "scripts/guard-one.sh", "#!/bin/sh\necho rule one\n");
	writeIn(at, "scripts/guard-two.sh", "#!/bin/sh\necho rule two\n");
};
const buildTree = () => buildTreeIn(dir);

export const BASELINE = "scripts/instruction-surface-anchors.json";

export const buildBaseline = (over: Record<string, unknown> = {}) => ({
	measuredAt: { date: "2026-08-28", census: "#1716", standing: "#1771" },
	poolFiles: {
		"CLAUDE.md": 1000,
		"AGENTS.md": 500,
		"docs/working-contract.md": 100,
		".claude/output-styles/core-voice.md": 200,
	},
	poolRules: { total: 123, noRetrieval: 74 },
	hooks: { total: 3, byEvent: { PreToolUse: 2, Stop: 1 } },
	hookCommands: {},
	skills: { distinct: 2, own: 2, vendored: 0, disabled: 1 },
	guards: {
		"scripts/guard-one.sh": {
			digest: "",
			verdict: "at need",
			selfSufficient: "yes",
		},
		"scripts/guard-two.sh": {
			digest: "",
			verdict: "too late",
			selfSufficient: "no",
		},
	},
	...over,
});

export const runIn = (at: string, ...args: string[]) => {
	const r = runInProcess(SCRIPT, ["--root", at, ...args], {
		env: {
			...process.env,
			GITHUB_ACTIONS: "",
			CLAUDE_CONFIG_DIR: path.join(at, "no-such-config"),
		},
	});
	return {
		status: r.status,
		stdout: r.stdout,
		out: `${r.stdout}${r.stderr}`,
		json: () => JSON.parse(r.stdout),
	};
};
export const run = (...args: string[]) => runIn(dir, ...args);

export const writeBaselineIn = (
	at: string,
	over: Record<string, unknown> = {},
) => {
	writeIn(at, BASELINE, JSON.stringify(buildBaseline(over), null, "\t"));
	runIn(at, "--rebaseline", "--no-claim");
	if (Object.keys(over).length > 0) {
		const live = JSON.parse(fs.readFileSync(path.join(at, BASELINE), "utf8"));
		writeIn(at, BASELINE, JSON.stringify({ ...live, ...over }, null, "\t"));
	}
};
export const writeBaseline = (over: Record<string, unknown> = {}) =>
	writeBaselineIn(dir, over);

export const LIB_CORE = "scripts/lib/issue-create-label.js";
export const TAKES_LABEL = "scripts/lib/takes-label.js";

export const LIB_CORE_CODE =
	'const { TRIED_WAY } = require("./takes-label.js");\nconst { parseCommand } = require("./shell-parse.js");\nmodule.exports = { decide: (c) => parseCommand(c) && { deny: TRIED_WAY } };\n';

export const anchorLibCoreIn = (at: string) => {
	writeIn(at, LIB_CORE, LIB_CORE_CODE);
	writeIn(
		at,
		TAKES_LABEL,
		'module.exports = { TRIED_WAY: "List what you tried." };\n',
	);
	writeIn(
		at,
		"scripts/lib/shell-parse.js",
		"module.exports = { parseCommand: (c) => c };\n",
	);
	writeIn(
		at,
		BASELINE,
		JSON.stringify(
			buildBaseline({
				guards: {
					...buildBaseline().guards,
					[LIB_CORE]: {
						digest: "",
						verdict: "at need",
						selfSufficient: "yes",
					},
				},
			}),
			null,
			"\t",
		),
	);
	runIn(at, "--rebaseline", "--no-claim");
};

export const MTS_LIB = "scripts/lib/mts-sibling.mts";

export const anchorMtsLibCoreIn = (at: string) => {
	writeIn(
		at,
		MTS_LIB,
		'import { noted } from "./mts-deep.js";\nexport const trim = (s: string): string => noted(s.trim());\n',
	);
	writeIn(
		at,
		"scripts/lib/mts-deep.js",
		'module.exports = { noted: (s) => readRuleText("mts-deep") + s };\n',
	);
	writeIn(at, "docs/agents/rules/mts-deep.txt", "Deep through an import.\n");
	anchorLibCoreIn(at);
	writeIn(
		at,
		LIB_CORE,
		'const { TRIED_WAY } = require("./takes-label.js");\nconst { trim } = require("./mts-sibling.mts");\nmodule.exports = { decide: (c) => trim(c) && { deny: TRIED_WAY } };\n',
	);
	runIn(at, "--rebaseline", "--no-claim");
};

export const startFrom = (template: TemplateHandle) => {
	fs.rmSync(dir, { recursive: true, force: true });
	template.instantiate(dir);
};

export const treeWith = (build: (at: string) => void) =>
	defineTemplate(
		(at) => {
			buildTreeIn(at);
			build(at);
		},
		{ outsideRepo: true },
	);

export const baselinedTree = treeWith((at) => writeBaselineIn(at));

export const surfaceDirFixture = () => {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "instr-surface-"));
		buildTree();
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
};

export const git = (...args: string[]) => gitIn(dir, ...args);

export const commitIn = (at: string, msg: string) => {
	gitIn(at, "add", "-A");
	gitIn(at, "commit", "-q", "-m", msg);
};
export const commit = (msg: string) => commitIn(dir, msg);

const rewordIn = (at: string, wording: string) =>
	writeIn(at, "scripts/guard-two.sh", `#!/bin/sh\necho ${wording}\n`);
const commitGuardIn = (at: string, msg: string) =>
	gitIn(at, "commit", "-q", "-m", msg, "--", "scripts/guard-two.sh");
export const reword = (wording: string) => rewordIn(dir, wording);
export const commitGuard = (msg: string) => commitGuardIn(dir, msg);

export const expectRefused = (inProgress: string, finish: string) => {
	const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
	for (const args of [[], ["--only", "scripts/guard-two.sh"]]) {
		const r = run("--rebaseline", "--no-claim", ...args);
		expect(r.status).toBe(2);
		expect(r.out).toContain(`${inProgress}, and the commit it makes`);
		expect(r.out).toContain(
			`Make that commit first (${finish}), then re-anchor`,
		);
		expect(r.out).not.toMatch(/re-anchored/);
	}
	expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
};

export const TWO_ONLY = ["--only", "scripts/guard-two.sh"];
export const expectUncommittedRefused = (args: string[], files: string) => {
	const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
	const r = run("--rebaseline", "--no-claim", ...args);
	expect(r.status).toBe(2);
	expect(r.out).not.toMatch(/in progress/);
	expect(r.out).toContain(
		`differ from HEAD, uncommitted, staged or untracked: ${files}.`,
	);
	expect(r.out).toContain(
		`Commit it first, leaving ${BASELINE} out, then re-anchor and commit ${BASELINE}`,
	);
	expect(r.out).toContain("pass --at HEAD");
	expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
};

export const expectReanchors = () => {
	const r = run("--rebaseline", "--no-claim");
	expect(r.status).toBe(0);
	expect(r.out).toMatch(/re-anchored/);
	expect(run().out).not.toMatch(/GUARD-CHANGED/);
};

export const resolveGuard = () => {
	reword("merged wording");
	git("add", "scripts/guard-two.sh");
};

export const gitRepoFixture = () => {
	surfaceDirFixture();
	const committedTree = defineTemplate((at) => {
		const gitAt = (...args: string[]) => gitIn(at, ...args);
		buildTreeIn(at);
		identityRepoTemplate(at);
		gitAt("add", "-A");
		gitAt("commit", "-q", "-m", "fixture");
	});
	const repoWith = (build: (at: string) => void) =>
		defineTemplate((at) => {
			committedTree.instantiate(at);
			build(at);
		});
	const anchoredWith = (build: (at: string) => void) =>
		repoWith((at) => {
			build(at);
			commitIn(at, "anchor");
		});
	const baselinedRepo = repoWith((at) => writeBaselineIn(at));
	const anchoredRepo = anchoredWith((at) => writeBaselineIn(at));
	const libCoreRepo = repoWith(anchorLibCoreIn);
	const anchoredLibCoreRepo = anchoredWith(anchorLibCoreIn);
	const anchoredMtsLibCoreRepo = anchoredWith(anchorMtsLibCoreIn);
	const buildPayloadsRepo = (payloads: unknown) =>
		repoWith((at) => {
			anchorLibCoreIn(at);
			anchorPayloadsIn(at, payloads);
		});

	beforeEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
		committedTree.instantiate(dir);
	});

	const DivergedBase = "base";
	const divergedRepo = defineTemplate((at) => {
		const gitAt = (...args: string[]) => gitIn(at, ...args);
		baselinedRepo.instantiate(at);
		gitAt("branch", "-m", DivergedBase);
		gitAt("checkout", "-q", "-b", "side");
		rewordIn(at, "side wording");
		commitGuardIn(at, "side");
		gitAt("checkout", "-q", DivergedBase);
		rewordIn(at, "base wording");
		commitGuardIn(at, "base");
		gitAt("checkout", "-q", "side");
	});
	const divergeOnGuard = () => {
		startFrom(divergedRepo);
		return DivergedBase;
	};
	return {
		committedTree,
		repoWith,
		anchoredWith,
		baselinedRepo,
		anchoredRepo,
		libCoreRepo,
		anchoredLibCoreRepo,
		anchoredMtsLibCoreRepo,
		buildPayloadsRepo,
		divergeOnGuard,
	};
};

export const WORDS = "scripts/lib/words.json";
export const buildPrinting = (expr: string) => ({
	argv: ["node", "-e", `process.stdout.write(String(${expr}))`],
	stdin: "",
});
export const NAMES_IF_MANIFEST =
	'const fs = require("node:fs");\nconst path = require("node:path");\nconst root = process.cwd();\nmodule.exports = { parseCommand: (c) => c, name: () => (fs.existsSync(path.join(root, ".claude-plugin", "plugin.json")) ? "named" : "none") };\n';

export const anchorPayloadsIn = (at: string, payloads: unknown) => {
	writeIn(
		at,
		TAKES_LABEL,
		'const { word } = require("./words.json");\nmodule.exports = { TRIED_WAY: "List what you tried, " + word };\n',
	);
	writeIn(at, WORDS, '{ "word": "one" }\n');
	commitIn(at, "feed the row");
	expect(runIn(at, "--rebaseline", "--no-claim").status).toBe(0);
	editAnchorsIn(at, (live) => {
		live.guards[LIB_CORE] = { ...live.guards[LIB_CORE], payloads };
	});
	commitIn(at, "anchor");
};
export const anchorPayloads = (payloads: unknown) =>
	anchorPayloadsIn(dir, payloads);

interface Anchors {
	guards: Record<string, Record<string, unknown>>;
	reachReads: string[];
}

const readAnchorsIn = (at: string): Anchors =>
	JSON.parse(fs.readFileSync(path.join(at, BASELINE), "utf8"));
export const readAnchors = () => readAnchorsIn(dir);

const editAnchorsIn = (at: string, edit: (live: Anchors) => void) => {
	const live = readAnchorsIn(at);
	edit(live);
	writeIn(at, BASELINE, JSON.stringify(live, null, "\t"));
};
export const editAnchors = (edit: (live: Anchors) => void) =>
	editAnchorsIn(dir, edit);

export const readLibCoreRow = () => readAnchors().guards[LIB_CORE];
export const TRIED_PAYLOADS = [
	{
		name: "tried",
		...buildPrinting(`require("./${TAKES_LABEL}").TRIED_WAY`),
	},
];
export const labelTakes = (expr: string) =>
	write(
		TAKES_LABEL,
		`const { word } = require("./words.json");\nmodule.exports = { TRIED_WAY: ${expr} };\n`,
	);
export const SAME_TRIED_OUTPUT = '["List what you tried, ", word].join("")';
export const NEW_TRIED_OUTPUT = '"Say what you tried, " + word';
export const SILENT_TRIED_OUTPUT = '""';

export const readHead = () => git("rev-parse", "HEAD").trim();

// guess, #8184
const HANG_S = 30;
// guess, #8184
const CEILING_MS = 1500;

export const runHung = (words: string[]) => {
	const hung = writeFaultyGit({ words }, { sleep: HANG_S });
	try {
		const r = runInProcess(SCRIPT, ["--root", dir, "--touched-by", "HEAD"], {
			env: {
				...process.env,
				GITHUB_ACTIONS: "",
				WFC_GIT: hung.git,
				WFC_TOUCHED_BY_CEILING_MS: String(CEILING_MS),
				WFC_STEP_MS: "1",
			},
		});
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	} finally {
		fs.rmSync(hung.dir, { recursive: true, force: true });
	}
};
