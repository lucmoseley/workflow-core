export type Files = Record<string, string>;

export interface RowFixture {
	path?: string;
	fault?: {
		inherited: Files;
		added: Files;
		names?: string[];
		scoped?: true;
	};
	planted?: Files;
}

const DOC_MAP = "docs/doc-map.md";
const CLASSES = "docs/doc-map-classes.json";
const REGION = "guard-registry";

const EMPTY_SIDECARS = [
	"admissions",
	"restatements",
	"retired-vocabulary",
	"superseded",
].map((name) => `docs/doc-map-${name}.json`);

const SHORT_DOC_MAP = [
	"# Doc map",
	"v1.0 · 2026-12-22",
	"## Authority classes",
	"## Section A — document register",
	`### Docs\n\n| Path | Role | Class | Update route | Consumes |\n|---|---|---|---|---|\n| \`${DOC_MAP}\` | The map | \`source-of-truth\` | Direct | — |`,
	"## Section B — load-bearing figure registry",
	"None registered.",
	"## The propagation pass",
	"## Capture and placement — where a settled fact goes",
	"",
].join("\n\n");

const inherited = (n: number) => ["mantahostels", n].join("#");

export const PLANTED_BASE: Files = {
	".claude/workflow-core.json": `${JSON.stringify({ modules: ["roadmap", "site", "comments"] })}\n`,
	"docs/seed.md": `${inherited(5)}\n`,
	[DOC_MAP]: SHORT_DOC_MAP,
	[CLASSES]: `${JSON.stringify({ [DOC_MAP]: { section: "Docs", class: "source-of-truth", classQualifier: null, role: "The map", route: null, consumes: null, reader: "agent" } })}\n`,
	...Object.fromEntries(EMPTY_SIDECARS.map((rel) => [rel, "{}\n"])),
	"docs/doc-map-high-water.json": '{ "highWaterMark": 0 }\n',
};

const RULING = `${JSON.stringify({ id: "R1-1" })}\n`;
const SKILL = ".agents/skills/s/SKILL.md";

const env = (name: string) => ["process", "env", name].join(".");
const envKey = (name: string) => `env[${JSON.stringify(name)}]`;
const envWrite = (name: string) => `${env(name)} = "x";\n`;
const GH = ["g", "h"].join("");

const THRESHOLD = 10_000;
const HOOK_LIMITS = `const HOOK_PERSIST_CHARS = ${THRESHOLD};\nconst RULE_CAP = 500;\n`;
const textModule = (commands: string[]) =>
	[
		`const COMMANDS = ${JSON.stringify(commands)};`,
		`const BODY = "x".repeat(${THRESHOLD});`,
		'module.exports = { COMMANDS, TAKES_READ: [], pricedOptionsWhole: () => "", trackerContext: () => BODY };',
		"",
	].join("\n");

export const ROW_FIXTURES: Record<string, RowFixture> = {
	"main-checkout-commit": { path: "README.md" },
	"guard-registry": {
		fault: {
			inherited: {
				"CLAUDE.md":
					"<!-- guard-registry:begin -->\n- First rule.\n<!-- guard-registry:end -->\n",
			},
			added: {
				"AGENTS.md":
					"<!-- guard-registry:begin -->\n- Second rule.\n<!-- guard-registry:end -->\n",
			},
		},
	},
	"comment-policy": {
		fault: {
			inherited: { "scripts/a.js": "const a = 1;\n// first note\n" },
			added: { "scripts/b.js": "const b = 1;\n// second note\n" },
			scoped: true,
		},
	},
	"review-hold": { path: "README.md" },
	"jsdoc-any": {
		fault: {
			inherited: {
				"tsconfig.json": '{ "include": ["scripts/**/*.js"] }\n',
				"scripts/a.js":
					"/** @param {any} a */\nconst a = (a) => a;\nmodule.exports = { a };\n",
			},
			added: {
				"scripts/b.js":
					"/** @param {any} b */\nconst b = (b) => b;\nmodule.exports = { b };\n",
			},
			scoped: true,
		},
	},
	"ts-module-loads": {
		fault: {
			inherited: { "scripts/x.ts": 'const x = require("./x.js");\n' },
			added: { "scripts/b.ts": 'const b = require("./b.js");\n' },
			scoped: true,
		},
	},
	"roadmap-pair": {
		path: "docs/reference-roadmap.html",
		planted: {
			"docs/reference-roadmap.html":
				'<!doctype html>\n<script>\nconst AREAS = { core: "Core" };\nconst ITEMS = [\n{ "id": "a" }\n];\n</script>\n',
		},
	},
	"roadmap-valid": { path: "docs/reference-roadmap.html" },
	"citation-tracker": {
		path: "README.md",
		planted: {
			"docs/seed.md": `${inherited(5)}\n${inherited(7)}\n`,
		},
	},
	"gate-switches": { path: "README.md" },
	"lockfile-sync": {
		path: "package.json",
		planted: {
			"package.json": '{ "dependencies": { "left": "1.0.0" } }\n',
		},
	},
	"ruling-ids": {
		path: ".claude/rulings/delegated.jsonl",
		planted: {
			".claude/rulings/register.jsonl": RULING + RULING,
		},
	},
	"research-added": {
		path: "docs/research/notes.md",
		planted: {
			"docs/research/notes.md": "# notes\n",
		},
	},
	"vendored-skills": {
		path: ".agents/skills/s/SKILL.md",
		planted: {
			[SKILL]: "---\nname: s\ndescription: d\n---\n",
			".agents/vendored-skill-edits.json": `${JSON.stringify({ vendoredAt: "2026-01-01", vendored: { [SKILL]: "0" }, edits: {} })}\n`,
			"skills-lock.json":
				'{ "skills": { "s": { "source": "a/b", "computedHash": "0" } } }\n',
		},
	},
	"hook-liveness": {
		path: "scripts/guard-x.sh",
		planted: {
			"self-plugin/hooks/hooks.json": `${JSON.stringify({
				hooks: {
					Stop: [
						{
							hooks: [
								{
									type: "command",
									command: `node "\${CLAUDE_PLUGIN_ROOT}/scripts/gone.js"`,
								},
							],
						},
					],
				},
			})}\n`,
		},
	},
	"plugin-hooks": {
		path: "scripts/guard-x.sh",
		planted: {
			"scripts/guard-x.sh": "#!/bin/sh\n",
		},
	},
	"guard-test-isolation": {
		fault: {
			inherited: {
				"scripts/lib/guard-log.sh": "gl_log() { :; }\n",
				"scripts/guard-g.sh": 'source "$here/lib/guard-log.sh"\n',
				"scripts/b.test.ts": 'spawnSync("guard-g.sh", []);\n',
			},
			added: { "scripts/c.test.ts": 'spawnSync("guard-g.sh", []);\n' },
		},
	},
	"host-root-test-isolation": {
		fault: {
			inherited: {
				"scripts/thing.js": 'require("./lib/host-root.js");\n',
				"scripts/b.test.ts": 'spawnSync("node", ["thing.js"]);\n',
			},
			added: { "scripts/c.test.ts": 'spawnSync("node", ["thing.js"]);\n' },
		},
	},
	"git-fixture-identity": {
		fault: {
			inherited: {
				"scripts/b.test.ts": 'git("init", "-q");\ngit("commit", "-qm", "x");\n',
			},
			added: {
				"scripts/c.test.ts": 'git("init", "-q");\ngit("commit", "-qm", "x");\n',
			},
		},
	},
	"test-env-writes": {
		fault: {
			inherited: { "scripts/b.test.ts": envWrite("FOO") },
			added: { "scripts/c.test.ts": envWrite("BAR") },
		},
	},
	"host-root": {
		fault: {
			inherited: {
				".claude-plugin/plugin.json": '{ "name": "fixture" }\n',
				"scripts/b.js": 'const ROOT = path.resolve(__dirname, "..");\n',
			},
			added: {
				"scripts/c.js": 'const ROOT = path.resolve(__dirname, "..");\n',
			},
		},
	},
	"website-copy": {
		fault: {
			inherited: {
				".claude/workflow-core.json": '{ "modules": ["site"] }\n',
				"app/a.tsx": 'export const c = "A surf paradise.";\n',
			},
			added: { "app/b.tsx": 'export const c = "Busy — and cheap.";\n' },
		},
	},
	"skill-frontmatter": {
		fault: {
			inherited: {
				".claude/skills/a/SKILL.md":
					"---\nname: a\ndescription: Turn it on: Sonnet.\n---\n",
			},
			added: {
				".claude/skills/b/SKILL.md":
					"---\nname: b\ndescription: Turn it off: Opus.\n---\n",
			},
		},
	},
	"hand-callers": {
		fault: {
			inherited: { "scripts/b.js": "// Callers: scripts/c.js\n" },
			added: { "scripts/d.js": "/*\n * Caller: scripts/e.js\n */\n" },
		},
	},
	registrations: {
		fault: {
			inherited: {
				".claude/registrations.json":
					'{ "hooks": [], "registeredElsewhere": {}, "calledElsewhere": {} }\n',
				"scripts/check-b.js": "\n",
				"scripts/check-b.test.js": "\n",
			},
			added: { "scripts/check-c.js": "\n", "scripts/check-c.test.js": "\n" },
		},
	},
	"cli-args": {
		fault: {
			inherited: { "scripts/b.js": "const flag = process.argv[2];\n" },
			added: { "scripts/c.js": "const flag = process.argv[2];\n" },
		},
	},
	"test-spawn": {
		fault: {
			inherited: { "scripts/b.test.ts": 'spawnSync("node", [S]);\n' },
			added: { "scripts/c.test.ts": "execFileSync(process.execPath, [S]);\n" },
		},
	},
	"jsonl-reads": {
		fault: {
			inherited: {
				"scripts/b.js": 'text.split("\\n").map((l) => JSON.parse(l));\n',
			},
			added: {
				"scripts/c.js": "raw.split(/\\r?\\n/).map((l) => JSON.parse(l));\n",
			},
		},
	},
	"gh-route": {
		fault: {
			inherited: { "scripts/b.js": `spawnSync("${GH}", ["issue", "list"]);\n` },
			added: { "scripts/c.js": `const gh = ${env("WFC_GH")};\n` },
		},
	},
	"arbiter-commands": {
		fault: {
			inherited: { "scripts/b.js": 'scriptPath("session-arbiter.js");\n' },
			added: {
				"scripts/c.js":
					'const c = "node scripts/session-arbiter.js release";\n',
			},
		},
	},
	"clock-copies": {
		fault: {
			inherited: { "scripts/b.js": "const at = process.env.WFC_NOW;\n" },
			added: { "scripts/c.js": 'const at = env["WFC_NOW"];\n' },
		},
	},
	"desktop-launches": {
		fault: {
			inherited: {
				"scripts/b.js": 'spawn("/mnt/c/Windows/notepad.exe", []);\n',
			},
			added: { "scripts/c.js": 'spawnSync("chrome.exe", ["--new-window"]);\n' },
		},
	},
	"session-id-reads": {
		fault: {
			inherited: {
				"scripts/b.js": `const sid = ${env("CLAUDE_CODE_SESSION_ID")};\n`,
			},
			added: {
				".claude/skills/s/scripts/c.js": `const sid = ${envKey("CLAUDE_CODE_SESSION_ID")};\n`,
			},
		},
	},
	"report-programs": {
		fault: {
			inherited: { "scripts/report-b.js": 'gh(["issue", "create"]);\n' },
			added: { "scripts/report-c.js": 'execSync("gh issue create");\n' },
		},
	},
	"family-contracts": {
		fault: {
			inherited: { "scripts/b.js": "runCheck(SPEC);\n" },
			added: { "scripts/c.js": "createIssue({});\n" },
		},
	},
	"program-output": {
		fault: {
			inherited: { "scripts/b.js": 'console.log("x");\nprocess.exit(0);\n' },
			added: {
				"scripts/c.js": 'process.stdout.write("x");\nprocess.exit(1);\n',
			},
		},
	},
	"precommit-exit": {
		fault: {
			inherited: {
				".husky/pre-commit.local": "node scripts/check-a.js || exit 1\n",
			},
			added: {
				".husky/pre-commit.local":
					"node scripts/check-a.js || exit 1\nnode scripts/check-b.js || exit 1\n",
			},
		},
	},
	"rule-fragments": {
		path: "docs/agents/dependabot.md",
		planted: {
			"docs/agents/dependabot.md": "<!-- rule:one:begin -->\ntext\n",
		},
	},
	"effort-guide-routing": {
		path: "docs/effort-guide.md",
		planted: {
			"docs/effort-guide.md":
				"<!-- routing:begin -->\nold\n<!-- routing:end -->\n",
		},
	},
	"core-docs": {
		path: "GLOSSARY.md",
		planted: {
			"GLOSSARY.md": "# Glossary\n",
		},
	},
	primitives: {
		path: "README.md",
		planted: {
			"docs/code-standards.md":
				"## Primitives\n\n| Job | Primitive | Exemplar | Rule | Enforcing check |\n|---|---|---|---|---|\n| A job | `x` | `lib/gone.ts` | §LX1 | Standards axis criterion |\n",
		},
	},
	"skill-body-size": {
		path: ".claude/skills/s/SKILL.md",
		planted: {
			".claude/skills/long/SKILL.md":
				"---\nname: long\ndescription: d\n---\nTakes $1 here.\n",
		},
	},
	"adopter-boundary": {
		path: "README.md",
		planted: {
			"docs/adopter-boundary.md": "## Ships\n\n- `scripts/nowhere.js`\n",
		},
	},
	"workflow-permissions": {
		path: ".github/workflows/x.yml",
		planted: {
			".github/workflows/x.yml":
				"on: push\npermissions: write-all\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n",
		},
	},
	"doc-map": {
		path: "docs/notes.md",
		planted: {
			"docs/notes.md": "a note no register names\n",
		},
	},
	"context-budget": {
		path: "CLAUDE.md",
		planted: {
			"CLAUDE.md": `<!-- ${REGION}:begin -->\n- First rule.\n<!-- ${REGION}:end -->\n${"x".repeat(30_000)}\n`,
		},
		fault: {
			inherited: { "docs/working-contract.md": `${"x".repeat(40_000)}\n` },
			added: { "docs/working-contract.md": `${"x".repeat(40_100)}\n` },
		},
	},
	"injector-margin": {
		path: "docs/agents/rules/review-dispatch-shape.txt",
		fault: {
			inherited: {
				"scripts/lib/hook-limits.js": HOOK_LIMITS,
				"scripts/lib/tracker-inject-text.js": textModule(["alpha"]),
			},
			added: {
				"scripts/lib/tracker-inject-text.js": textModule(["alpha", "beta"]),
			},
			names: ["FAIL: 2 payload(s)"],
		},
	},
};
