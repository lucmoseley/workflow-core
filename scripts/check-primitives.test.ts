// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPrintedAnswer, stubGhRoutes, stubGhScript } from "./lib/gh-stub";
import { runInProcessAsync } from "./lib/run-in-process.js";
import { ensureProof } from "./lib/verdict-probe.js";

const SCRIPT = path.resolve(__dirname, "check-primitives.js");

const HEADER =
	"| Job | Primitive | Exemplar | Rule | Enforcing check |\n|---|---|---|---|---|\n";

let dir: string;

const CANARY = "canary.test.js";
const TEST_ROW =
	"| A local job | `x` | `lib/x.ts` | §LX1 | `app/x.test.js` |\n";
const RUNNER = `if (process.env.WFC_VERDICT_PROBE) { console.log("FAIL " + process.argv[2]); process.exit(1); }\nprocess.exit(require("node:fs").readFileSync(process.argv[2], "utf8").includes("RED") ? 1 : 0);\n`;

const write = (root: string, rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
	fs.writeFileSync(path.join(root, rel), body);
};

const fakeCheck = (n: number) =>
	`process.stdout.write(JSON.stringify({ outcome: ${n > 0 ? '"FAIL"' : '"OK"'}, findings: [...Array.from({ length: ${n} }, () => ({ severity: "FAIL" })), { severity: "WARN" }] }));\n`;

const answering = (outcome: string) =>
	`process.stdout.write(JSON.stringify({ outcome: "${outcome}", findings: [] }));\n`;

const base = (rows: string) =>
	`# Code standards base\n\n## §0 How to use this\n\n## §N — programs\n\n### §N6 · Output is synchronous — **hard**\n\n## Primitives\n\n${HEADER}${rows}\n## §X — tests\n`;

const local = (rows: string) =>
	`# Local\n\n### §LX1 · A local rule — **judgement**\n\n## Primitives\n\n${HEADER}${rows}`;

const BASE_ROW =
	"| Writing output | `writeFd` | `scripts/lib/write-fd.js` | §N6 | `scripts/check-out.js` |\n";

const plugin = (root: string, rows = BASE_ROW) => {
	write(root, "docs/code-standards-base.md", base(rows));
	write(root, "scripts/lib/write-fd.js", "");
	write(root, "scripts/check-out.js", fakeCheck(2));
};

const sweepGh = (
	comments: { body: string }[] = [
		{ body: "**Filed:** 3 heresies: #8, #9, #10" },
	],
) =>
	stubGhRoutes(path.join(dir, "gh"), {
		"issue list*": buildPrintedAnswer(
			JSON.stringify([
				{
					number: 7,
					title: "Heresy sweep due",
					labels: [],
					closedAt: "2026-10-01T00:00:00Z",
					createdAt: "2026-09-01T00:00:00Z",
				},
			]),
		),
		"issue view 7 --json comments": buildPrintedAnswer(
			JSON.stringify({ comments }),
		),
	});

const run = async (
	pluginRoot: string,
	hostRoot: string,
	args: string[] = [],
	gh = sweepGh(),
) => {
	const r = await runInProcessAsync(SCRIPT, ["--root", hostRoot, ...args], {
		cwd: hostRoot,
		env: {
			...process.env,
			...gh.env,
			GITHUB_ACTIONS: "",
			CLAUDE_PROJECT_DIR: hostRoot,
			WFC_SCRIPT_ROOT: pluginRoot,
		},
	});
	return { status: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "primitives-"));
	fs.mkdirSync(path.join(dir, "gh"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("check-primitives", () => {
	it("OKs a clean pair of tables and prints the count line", async () => {
		const core = path.join(dir, "core");
		plugin(core);
		write(
			core,
			"docs/code-standards.md",
			local(
				"| A local job | `x` | `lib/x.ts` | §LX1, §N6 | Standards axis criterion |\n",
			),
		);
		write(core, "lib/x.ts", "");
		const r = await run(core, core);
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"OK: 2 primitives row(s), every path and § id real. primitives: 1 enforced, 2 open breaches, 3 new heresies since the last sweep.",
		);
	});

	it("prints a sweep that filed none as 0, never unknown", async () => {
		const core = path.join(dir, "core");
		plugin(core);
		const r = await run(
			core,
			core,
			[],
			sweepGh([{ body: "**Filed:** 0 heresies: none" }]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain(", 0 new heresies since the last sweep.");
	});

	it("FAILs a missing exemplar, naming the row and the path", async () => {
		const core = path.join(dir, "core");
		plugin(core);
		fs.rmSync(path.join(core, "scripts/lib/write-fd.js"));
		const r = await run(core, core);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			'docs/code-standards-base.md:13 (row "Writing output"): its exemplar `scripts/lib/write-fd.js` does not exist',
		);
	});

	it("FAILs a missing enforcing check path, naming the row", async () => {
		const core = path.join(dir, "core");
		plugin(core);
		fs.rmSync(path.join(core, "scripts/check-out.js"));
		const r = await run(core, core, ["--paths-only"]);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			'(row "Writing output"): its enforcing check `scripts/check-out.js` does not exist',
		);
	});

	it("FAILs a § id no standards file defines, naming the row", async () => {
		const core = path.join(dir, "core");
		plugin(
			core,
			"| Writing output | `writeFd` | `scripts/lib/write-fd.js` | §N9 | `scripts/check-out.js` |\n",
		);
		const r = await run(core, core, ["--paths-only"]);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			'(row "Writing output"): its Rule cell cites §N9, which no standards file defines — cite the § that states the primitive',
		);
	});

	it("FAILs a base row citing a local § id, which the base cannot see", async () => {
		const core = path.join(dir, "core");
		plugin(
			core,
			"| Writing output | `writeFd` | `scripts/lib/write-fd.js` | §LX1 | `scripts/check-out.js` |\n",
		);
		write(core, "docs/code-standards.md", local(""));
		const r = await run(core, core, ["--paths-only"]);
		expect(r.status).toBe(1);
		expect(r.out).toContain("its Rule cell cites §LX1");
	});

	it("FAILs a local row naming a base row's job", async () => {
		const core = path.join(dir, "core");
		plugin(core);
		write(
			core,
			"docs/code-standards.md",
			local(
				"| writing  output | `mine` | `scripts/lib/write-fd.js` | §N6 | Standards axis criterion |\n",
			),
		);
		const r = await run(core, core, ["--paths-only"]);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			'docs/code-standards.md:9 (row "writing  output"): it names the job of the base row at line 13, whose primitive is `writeFd`',
		);
	});

	it("FAILs a Primitives heading whose table header is misspelt, rather than reading it empty", async () => {
		const core = path.join(dir, "core");
		plugin(core);
		write(
			core,
			"docs/code-standards.md",
			"# Local\n\n## Primitives\n\n| Job | Primitive | Exemplar |\n|---|---|---|\n",
		);
		const r = await run(core, core);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"docs/code-standards.md: its Primitives table's header is not | Job | Primitive | Exemplar | Rule | Enforcing check |",
		);
		expect(r.out).toContain(
			"enforced unknown (the local table is unreadable), open breaches unknown (the local table is unreadable)",
		);
	});

	it("resolves a local row at the host root and a base row at the plugin root, a base fault only warning in an adopter", async () => {
		const pluginRoot = path.join(dir, "plugin");
		const host = path.join(dir, "host");
		plugin(pluginRoot);
		fs.rmSync(path.join(pluginRoot, "scripts/lib/write-fd.js"));
		write(
			host,
			"docs/code-standards.md",
			local(
				"| A local job | `x` | `lib/x.ts` | §LX1 | Standards axis criterion |\n",
			),
		);
		write(host, "lib/x.ts", "");
		const r = await run(pluginRoot, host, ["--paths-only"]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN: 1 primitives table fault(s)");
		expect(r.out).toContain(
			"its exemplar `scripts/lib/write-fd.js` does not exist — point the cell at the file that does the job now, or drop the row — the plugin's to fix",
		);
		expect(r.out).not.toContain("lib/x.ts");
	});

	it("is BROKEN where the base cannot be read", async () => {
		const r = await run(path.join(dir, "nowhere"), dir);
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			`the code standards base is unreadable at the plugin root (${path.join(dir, "nowhere", "docs/code-standards-base.md")}) — nothing was judged`,
		);
	});

	it("prints no count line and calls no gh under --paths-only", async () => {
		const core = path.join(dir, "core");
		plugin(core);
		const gh = stubGhScript(path.join(dir, "gh"), "", { failing: true });
		const r = await run(core, core, ["--paths-only"], gh);
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"OK: 1 primitives row(s), every path and § id real.",
		);
		expect(r.out).not.toContain("primitives: ");
	});

	describe("a check answering SKIP has no breaches to report (#4119)", () => {
		const skipRow =
			"| Host root | `hostRoot` | `scripts/lib/write-fd.js` | §N6 | `scripts/check-skip.js` |\n";
		const pluginWithSkippingCheck = (root: string) => {
			plugin(root, `${BASE_ROW}${skipRow}`);
			write(root, "scripts/check-skip.js", answering("SKIP"));
		};

		it("adds 0, the total being the FAIL findings of the rows that ran", async () => {
			const core = path.join(dir, "core");
			pluginWithSkippingCheck(core);
			const r = await run(core, core);
			expect(r.status).toBe(0);
			expect(r.out).toContain("primitives: 2 enforced, 2 open breaches,");
		});

		it("does not hide a neighbour's BROKEN", async () => {
			const core = path.join(dir, "core");
			pluginWithSkippingCheck(core);
			write(core, "scripts/check-out.js", answering("BROKEN"));
			const r = await run(core, core);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"open breaches unknown (scripts/check-out.js: it answered BROKEN)",
			);
		});
	});

	describe("a test file as a row's enforcing check, run through commands.test (#6008)", () => {
		const host = (testBody: string, commands?: object) => {
			const core = path.join(dir, "core");
			plugin(core, "");
			write(core, "docs/code-standards.md", local(TEST_ROW));
			write(core, "lib/x.ts", "");
			write(core, "app/x.test.js", testBody);
			write(core, "run-test.js", RUNNER);
			write(core, CANARY, "");
			if (commands)
				write(
					core,
					".claude/workflow-core.json",
					JSON.stringify({ contract: 1, commands }),
				);
			return core;
		};
		const declared = { test: "node run-test.js", testCanary: CANARY };
		const prove = (core: string) => {
			const markers = path.join(core, ".claude", "tmp", "markers");
			fs.mkdirSync(markers, { recursive: true });
			expect(
				ensureProof({
					root: core,
					command: declared.test,
					canary: CANARY,
					markers,
				}),
			).toEqual({ state: "fresh" });
		};

		it("counts a green test 0", async () => {
			const core = host("", declared);
			prove(core);
			const r = await run(core, core);
			expect(r.status).toBe(0);
			expect(r.out).toContain("1 enforced, 0 open breaches");
		});

		it("counts a red test unknown, never 1, naming the run", async () => {
			const core = host("RED", declared);
			prove(core);
			const r = await run(core, core);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"open breaches unknown (app/x.test.js: `node run-test.js app/x.test.js` went red (exit 1))",
			);
		});

		it("counts unknown where the verdict probe has not passed, naming why", async () => {
			const core = host("", declared);
			const r = await run(core, core);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"open breaches unknown (app/x.test.js: `commands.test` gives no verdict yet: no fresh verdict proof)",
			);
		});

		it("is BROKEN where the config will not read, never reading it as no commands.test", async () => {
			const core = host("");
			write(core, ".claude/workflow-core.json", "{");
			const r = await run(core, core, ["--paths-only"]);
			expect(r.status).toBe(2);
			expect(r.out).toContain("the config will not read");
		});

		it("judges a table naming no test where the config will not read (#6031)", async () => {
			const core = host("");
			write(core, "docs/code-standards.md", local(""));
			write(core, ".claude/workflow-core.json", "{");
			const r = await run(core, core, ["--paths-only"]);
			expect(r.status).toBe(0);
		});

		it("FAILs a test row where the repo declares no commands.test", async () => {
			const core = host("");
			const r = await run(core, core, ["--paths-only"]);
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				"its enforcing check `app/x.test.js` is a test, and this repo declares no `commands.test` to run it",
			);
		});
	});

	describe("a count it cannot read", () => {
		it("prints open breaches as unknown, never 0, naming a check that printed no envelope and its exit", async () => {
			const core = path.join(dir, "core");
			plugin(core);
			write(core, "scripts/check-out.js", "process.exitCode = 2;\n");
			const r = await run(core, core);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"open breaches unknown (scripts/check-out.js: it printed no --json envelope (exit 2))",
			);
		});

		it("prints open breaches as unknown, naming a check that answered BROKEN", async () => {
			const core = path.join(dir, "core");
			plugin(core);
			write(core, "scripts/check-out.js", answering("BROKEN"));
			const r = await run(core, core);
			expect(r.out).toContain(
				"open breaches unknown (scripts/check-out.js: it answered BROKEN)",
			);
		});

		it("prints new heresies as unknown where gh cannot be reached, saying the tracker did not answer", async () => {
			const core = path.join(dir, "core");
			plugin(core);
			const gh = stubGhScript(path.join(dir, "gh"), "", { failing: true });
			const r = await run(core, core, [], gh);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"2 open breaches, new heresies since the last sweep unknown (the tracker did not answer",
			);
		});

		it("prints new heresies as unknown where the closed sweep carries no Filed line, naming the issue", async () => {
			const core = path.join(dir, "core");
			plugin(core);
			const r = await run(
				core,
				core,
				[],
				sweepGh([{ body: "Closed by hand." }]),
			);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"new heresies since the last sweep unknown (#7 has no **Filed:** comment)",
			);
		});

		it("prints new heresies as unknown where the closed sweep's comments cannot be read, saying the tracker did not answer", async () => {
			const core = path.join(dir, "core");
			plugin(core);
			const gh = stubGhRoutes(path.join(dir, "gh"), {
				"issue list*": buildPrintedAnswer(
					JSON.stringify([
						{
							number: 7,
							title: "Heresy sweep due",
							labels: [],
							closedAt: "2026-10-01T00:00:00Z",
							createdAt: "2026-09-01T00:00:00Z",
						},
					]),
				),
				"issue view 7 --json comments": {
					status: 1,
					stdout: "",
					stderr: "HTTP 502",
				},
			});
			const r = await run(core, core, [], gh);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"new heresies since the last sweep unknown (the tracker did not answer",
			);
		});

		it("prints new heresies as unknown where no sweep issue has closed, saying so", async () => {
			const core = path.join(dir, "core");
			plugin(core);
			const gh = stubGhRoutes(path.join(dir, "gh"), {
				"issue list*": buildPrintedAnswer("[]"),
			});
			const r = await run(core, core, [], gh);
			expect(r.out).toContain(
				"new heresies since the last sweep unknown (no *Heresy sweep due* issue has closed yet)",
			);
		});
	});
});
