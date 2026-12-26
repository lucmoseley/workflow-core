// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	installCommitMsgHook,
	installRulingsTrailerHook,
} from "./lib/commit-msg-testkit.ts";
import { initGitRepo, mkScratchDir } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { loadRegister } from "./lib/rulings.mts";
import { buildEntry, type Row, writeRegister } from "./lib/rulings-testkit.ts";
import { readStaged } from "./lib/rulings-touches.mts";
import { shellQuote } from "./lib/sh-quote.mts";

let dir: string;
let hooks: string;
let home: string;

beforeEach(() => {
	dir = mkScratchDir("rulings-trailer-");
	hooks = mkScratchDir("rulings-trailer-hooks-");
	home = mkScratchDir("rulings-trailer-home-");
	initGitRepo(dir, hooks);
	installCommitMsgHook(hooks);
	session = SID;
	writeTranscript(null, [buildCall("main-1")]);
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
	fs.rmSync(hooks, { recursive: true, force: true });
	fs.rmSync(home, { recursive: true, force: true });
});

const READ_ONCE = "To be read once";
const SID = "sid-1";
let session = SID;

const buildEnv = (): NodeJS.ProcessEnv => ({
	...process.env,
	HOME: home,
	CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
	CLAUDE_CODE_SESSION_ID: session,
	CLAUDE_PROJECT_DIR: dir,
	WFC_PLUGIN_ROOT: path.join(__dirname, ".."),
});

const git = (args: string[]) => {
	const r = spawnSync("git", args, {
		cwd: dir,
		encoding: "utf8",
		env: buildEnv(),
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

const COMMIT_COMMAND = `git commit -q -m "$MESSAGE" # the hook's caller`;
const gitCommit = (message: string, command = COMMIT_COMMAND) => {
	const r = keptSpawn("boundary").spawnSync(
		"bash",
		["-c", `true && eval ${shellQuote(command)} && pwd -P >| /dev/null`],
		{ cwd: dir, encoding: "utf8", env: { ...buildEnv(), MESSAGE: message } },
	);
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

const buildCall = (id: string, command = COMMIT_COMMAND) => ({
	type: "assistant",
	cwd: dir,
	message: {
		content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
	},
});
const buildAnswer = (id: string, toolUseResult: object = {}) => ({
	type: "user",
	cwd: dir,
	message: { content: [{ type: "tool_result", tool_use_id: id }] },
	toolUseResult,
});

function writeTranscript(agent: string | null, rows: readonly object[]): void {
	const projects = path.join(home, ".claude", "projects", "p");
	const file =
		agent === null
			? path.join(projects, `${SID}.jsonl`)
			: path.join(projects, SID, "subagents", `agent-${agent}.jsonl`);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
}

let change = 0;
const commit = (message: string) => {
	change += 1;
	fs.writeFileSync(path.join(dir, "a.md"), `a ${change}\n`);
	git(["add", "a.md"]);
	return git(["commit", "-q", "-m", message]);
};
const head = () => git(["rev-parse", "-q", "--verify", "HEAD"]).out.trim();

const anchor = (id: string) => `<!-- ${["ruling", id].join(":")} -->`;

describe("the governed-path commit-msg row (#7736)", () => {
	const register = (rows: Row[]) => writeRegister(dir, rows);
	const editDoc = (body: string, message: string) => {
		fs.writeFileSync(path.join(dir, "doc.md"), body);
		git(["add", "doc.md"]);
		return git(["commit", "-q", "-m", message]);
	};
	const Doc = "# Intro\nhello\n# Gate\nEvery video talks.\n";

	it("refuses a commit beside an anchored line with no trailer, printing the statement", () => {
		register([
			buildEntry("R1", {
				governs: ["doc.md"],
				statement: "Every move's video explains form aloud.",
			}),
		]);
		fs.writeFileSync(path.join(dir, "doc.md"), `rule ${anchor("R1")}\nnext\n`);
		git(["add", "doc.md"]);
		git(["commit", "-q", "--no-verify", "-m", "Add doc"]);
		const before = head();
		const r = editDoc(`rule ${anchor("R1")}\nnew\n`, "Edit doc");
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"its message carries no `Rulings:` trailer naming R1",
		);
		expect(r.out).toContain(
			'R1 (binding) — "Every move\'s video explains form aloud."',
		);
		expect(r.out).toContain("Back-fill incomplete");
		expect(head()).toBe(before);
		const logged = fs
			.readFileSync(path.join(home, ".claude", "ruling-checks.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(logged).toEqual([
			expect.objectContaining({
				check: "trailer",
				ids: ["R1"],
				outcome: "refused",
				repo: path.basename(dir),
			}),
		]);
		expect(Object.keys(logged[0]).sort()).toEqual([
			"at",
			"check",
			"ids",
			"outcome",
			"repo",
			"session",
		]);
	});

	it("lands the commit once its trailer names every governing entry", () => {
		register([buildEntry("R1", { governs: ["a.md"] })]);
		expect(commit("Edit a\n\nRulings: R1\n").status).toBe(0);
	});

	it("refuses a superseded id, naming its successor", () => {
		register([buildEntry("R2", { governs: ["a.md"], supersedes: ["R1"] })]);
		const r = commit("Edit a\n\nRulings: R1, R2\n");
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"R1 was superseded and deleted: name its successor R2",
		);
	});

	it("names an id the tracked delegated ledger holds as a delegated decision (#8360, #8369)", () => {
		register([buildEntry("R1", { governs: ["a.md"] })]);
		const ledger = path.join(dir, ".claude/rulings/delegated.jsonl");
		fs.mkdirSync(path.dirname(ledger), { recursive: true });
		fs.writeFileSync(
			ledger,
			`${JSON.stringify({ id: "R7-2", issue: 7, comment: "https://github.com/acme/widgets/issues/7#issuecomment-1", governs: [] })}\n`,
		);
		const r = commit("Edit a\n\nRulings: R1, R7-2\n");
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"R7-2 is a delegated decision, held by .claude/rulings/delegated.jsonl",
		);
	});

	it("reads a governed heading from the section the change falls in", () => {
		expect(editDoc(Doc, "Add doc").status).toBe(0);
		register([buildEntry("R1", { governs: ["doc.md#Gate"] })]);
		expect(editDoc(Doc.replace("hello", "hi"), "Edit intro").status).toBe(0);
		const r = editDoc(Doc.replace("talks", "is silent"), "Edit gate");
		expect(r.status).toBe(1);
		expect(r.out).toContain(READ_ONCE);
		expect(r.out).toContain('R1 (binding) — "statement of R1"');
		expect(git(["commit", "-q", "-m", "Edit gate"]).status).toBe(0);
	});

	it("passes every commit while the register holds no entry", () => {
		register([]);
		expect(commit("Edit a")).toEqual({
			status: 0,
			out: "OK: no weakened check staged.\n",
		});
	});
});

describe("the split between naming and reading (#8553)", () => {
	const Filler = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
	const write = (file: string, lines: readonly string[]) => {
		fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), `${lines.join("\n")}\n`);
	};
	const tie = (row: object) =>
		write(".claude/rulings/anchors.jsonl", [JSON.stringify(row)]);
	const withLine = (at: number, text: string, lines = Filler) =>
		lines.map((l, i) => (i + 1 === at ? text : l));
	const land = (message = "Edit") => {
		git(["add", "-A"]);
		return gitCommit(message);
	};
	const readNear = () => {
		git(["add", "-A"]);
		return [...readStaged(loadRegister(dir), dir).nearIds];
	};
	const start = (rows: Row[]) => {
		git(["add", "-A"]);
		git(["commit", "-q", "--no-verify", "-m", "Start"]);
		writeRegister(dir, rows);
	};
	const editFar = (text: string) => write("g.md", withLine(20, text));
	const latches = () => path.join(dir, ".claude", "tmp", "markers");

	beforeEach(() => {
		installRulingsTrailerHook(hooks);
		write(".gitignore", [".claude/tmp/"]);
		write("g.md", Filler);
	});

	it("stops a far change once with the statements, then passes it unchanged with no trailer", () => {
		start([
			buildEntry("R1", { governs: ["g.md"] }),
			buildEntry("R2", { governs: ["g.md"] }),
		]);
		editFar("one");
		const before = head();
		const first = land();
		expect(first.status).toBe(1);
		expect(first.out).toContain('R1 (binding) — "statement of R1"');
		expect(first.out).toContain('R2 (binding) — "statement of R2"');
		expect(first.out).toContain("none need be named");
		expect(first.out).not.toContain("does not hold");
		expect(head()).toBe(before);
		expect(land().status).toBe(0);
		const logged = fs.readFileSync(
			path.join(home, ".claude", "ruling-checks.jsonl"),
			"utf8",
		);
		expect(JSON.parse(logged)).toMatchObject({
			ids: ["R1", "R2"],
			outcome: "shown",
		});
	});

	it("passes a later commit first time, and shows only a ruling added or reworded since", () => {
		const one = buildEntry("R1", { governs: ["g.md"] });
		start([one]);
		editFar("one");
		land();
		expect(land().status).toBe(0);
		editFar("two");
		expect(land().status).toBe(0);
		writeRegister(dir, [one, buildEntry("R2", { governs: ["g.md"] })]);
		editFar("three");
		const added = land();
		expect(added.status).toBe(1);
		expect(added.out).toContain('R2 (binding) — "statement of R2"');
		expect(added.out).not.toContain("statement of R1");
		writeRegister(dir, [
			{ ...one, statement: "reworded" },
			buildEntry("R2", { governs: ["g.md"] }),
		]);
		const reworded = land();
		expect(reworded.out).toContain('R1 (binding) — "reworded"');
		expect(reworded.out).not.toContain("statement of R2");
		expect(land().status).toBe(0);
	});

	const JsonLines = (n: string, far: string) => [
		"{",
		'  "a": [1, {"b": "x"}],',
		'  "k": {',
		'    "rule": "keep"',
		"  },",
		'  "p": 1,',
		'  "q": 2,',
		`  "near": "${n}",`,
		`  "far": "${far}"`,
		"}",
	];
	it.each([
		{
			name: "a Markdown line",
			file: "g.md",
			row: null,
			at: (n: string, far: string) =>
				withLine(5, `rule ${anchor("R1")}`, withLine(8, n, withLine(9, far))),
		},
		{
			name: "a code line",
			file: "g.js",
			row: null,
			at: (n: string, far: string) => [
				`// ${["ruling", "R1"].join(":")}`,
				"const a = 1;",
				"const b = 2;",
				`const c = "${n}";`,
				`const d = "${far}";`,
			],
		},
		{
			name: "a line tied by its text",
			file: "g.md",
			row: { path: "g.md", text: "line 5", ids: ["R1"] },
			at: (n: string, far: string) => withLine(8, n, withLine(9, far)),
		},
		{
			name: "a value tied by its pointer",
			file: "g.json",
			row: { path: "g.json", pointer: "/k", ids: ["R1"] },
			at: JsonLines,
		},
	])(
		"counts a change 3 lines from $name as beside it, and not one 4 lines away",
		({ file, row, at }) => {
			write(file, at("n", "f"));
			if (row) tie(row);
			start([buildEntry("R1", { governs: [file] })]);
			write(file, at("n", "changed"));
			expect(readNear()).toEqual([]);
			write(file, at("changed", "changed"));
			expect(readNear()).toEqual(["R1"]);
		},
	);

	it("counts a line deleted beside an anchored one", () => {
		write("g.md", withLine(5, `rule ${anchor("R1")}`));
		start([buildEntry("R1", { governs: ["g.md"] })]);
		write(
			"g.md",
			withLine(5, `rule ${anchor("R1")}`).filter((l) => l !== "line 6"),
		);
		expect(readNear()).toEqual(["R1"]);
	});

	it("counts a contradicting rule added beside an anchored line (#7507 case 2)", () => {
		const fixture = path.join(__dirname, "fixtures", "rulings-replay");
		const note = fs
			.readFileSync(path.join(fixture, "learning-curation.md"), "utf8")
			.trimEnd()
			.split("\n");
		const at = note.findIndex((l) => l.includes("silent or text-only"));
		const file = "docs/practice/learning-curation.md";
		const anchored = note.with(at, `${note[at]} ${anchor("R1")}`);
		write(file, anchored);
		start([buildEntry("R1", { governs: [file] })]);
		write(
			file,
			anchored.toSpliced(at + 1, 0, "Bracket the demonstration in each clip."),
		);
		expect(readNear()).toEqual(["R1"]);
	});

	it("prints a ruling 14 lines from the change (the R949-1 catch)", () => {
		const file = "docs/brand/brand-sheet.md";
		write(file, withLine(2, `rule ${anchor("R949-1")}`));
		start([buildEntry("R949-1", { governs: [file] })]);
		write(file, withLine(16, "new", withLine(2, `rule ${anchor("R949-1")}`)));
		const r = land();
		expect(r.status).toBe(1);
		expect(r.out).toContain('R949-1 (binding) — "statement of R949-1"');
	});

	it("prints both in one refusal, and refuses the near one until named, however often shown", () => {
		write("g.md", withLine(5, `rule ${anchor("R1")}`));
		start([
			buildEntry("R1", { governs: ["g.md"] }),
			buildEntry("R2", { governs: ["g.md"] }),
		]);
		write("g.md", withLine(6, "new", withLine(5, `rule ${anchor("R1")}`)));
		const r = land();
		expect(r.out).toContain("trailer naming R1\n");
		expect(r.out).toContain('R2 (binding) — "statement of R2"');
		const again = land();
		expect(again.out).toContain("trailer naming R1\n");
		expect(again.out).not.toContain("statement of R2");
		expect(land("Edit\n\nRulings: R1").status).toBe(0);
	});

	it("prints no ruling again that a refusal printed or a trailer named", () => {
		start([
			buildEntry("R1", { governs: ["g.md"] }),
			buildEntry("R2", { governs: ["g.md"] }),
		]);
		write("g.md", withLine(5, `rule ${anchor("R1")}`));
		expect(land("Edit\n\nRulings: R1, R2").status).toBe(0);
		write("g.md", withLine(20, "one", withLine(5, `rule ${anchor("R1")}`)));
		expect(land().status).toBe(0);
	});

	it("names what is still to be read where the rulings to name fill the refusal", () => {
		const long = "word ".repeat(700).trim();
		start([
			buildEntry("R1", { governs: ["g.md"], statement: long }),
			buildEntry("R2", { governs: ["g.md"], statement: long }),
		]);
		write("g.md", withLine(5, `rule ${anchor("R1")}`));
		const r = land();
		expect(r.out).toContain("trailer naming R1");
		expect(r.out).toContain("printed when the same commit is next run: R2");
	});

	it("still refuses a departure from a far ruling that binds in full", () => {
		start([buildEntry("R1", { governs: ["g.md"] })]);
		editFar("one");
		const r = land(
			"Edit\n\nRulings: R1 departed from its means — modified: a reason",
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("R1 binds fully");
	});

	it("shows a ruling again after a compaction", () => {
		start([buildEntry("R1", { governs: ["g.md"] })]);
		editFar("one");
		land();
		expect(land().status).toBe(0);
		spawnSync("bash", [path.join(__dirname, "clear-rule-latch.sh")], {
			cwd: dir,
			env: buildEnv(),
			input: JSON.stringify({ session_id: SID }),
		});
		editFar("two");
		expect(land().out).toContain(READ_ONCE);
		expect(land().status).toBe(0);
	});

	describe("a compaction while a commit's tests run (#8591)", () => {
		const startWithTests = (alsoRuns: readonly string[] = []) => {
			write(".claude/workflow-core.json", [
				JSON.stringify({ commands: { test: "sh compact.sh" } }),
			]);
			write("compact.sh", [
				`cd ${shellQuote(dir)}`,
				`echo ${shellQuote(JSON.stringify({ session_id: SID }))} | bash ${shellQuote(path.join(__dirname, "clear-rule-latch.sh"))}`,
				...alsoRuns,
				"touch .git/tests-ran",
			]);
			start([buildEntry("R1", { governs: ["g.md"] })]);
		};
		const command = `${shellQuote(process.execPath)} ${shellQuote(path.join(__dirname, "commit-paths.js"))} -m "$MESSAGE" -- g.md`;
		const landTested = () => {
			writeTranscript(null, [buildCall("main-1", command)]);
			return gitCommit("Edit", command);
		};
		const ranTests = () => fs.existsSync(path.join(dir, ".git", "tests-ran"));

		const expectShownOnce = () => {
			const r = landTested();
			expect(r.status).toBe(3);
			expect(r.out).toContain(READ_ONCE);
		};

		it("lands the commit whose rulings were read before the tests, and shows them to the next one", () => {
			startWithTests();
			editFar("one");
			expectShownOnce();
			expect(ranTests()).toBe(false);
			const r = landTested();
			expect(r.out).not.toContain(READ_ONCE);
			expect(r.status).toBe(0);
			expect(ranTests()).toBe(true);
			editFar("two");
			expectShownOnce();
		});

		it("still refuses in the hook a ruling tied beside the change while the tests ran", () => {
			const ties = ".claude/rulings/anchors.jsonl";
			startWithTests([
				`echo ${shellQuote(JSON.stringify({ path: "g.md", text: "line 19", ids: ["R1"] }))} > ${ties}`,
				`git add ${ties}`,
				`git commit -q --no-verify -m Tie -- ${ties}`,
			]);
			editFar("one");
			expectShownOnce();
			const r = landTested();
			expect(ranTests()).toBe(true);
			expect(r.status).toBe(3);
			expect(r.out).toContain("trailer naming R1\n");
			expect(git(["log", "-1", "--format=%s"]).out).toBe("Tie\n");
		});
	});

	it("shows a subagent what its parent has seen, and the parent nothing twice", () => {
		start([buildEntry("R1", { governs: ["g.md"] })]);
		editFar("one");
		land();
		expect(land().status).toBe(0);
		writeTranscript(null, [
			buildCall("main-1"),
			buildAnswer("main-1"),
			buildCall("main-2", "cat scripts/commit-paths.js"),
		]);
		writeTranscript("b7", [buildCall("sub-1")]);
		editFar("two");
		expect(land().out).toContain(READ_ONCE);
		expect(land().status).toBe(0);
		writeTranscript("b7", [buildCall("sub-1"), buildAnswer("sub-1")]);
		writeTranscript(null, [
			buildCall("main-2"),
			buildAnswer("main-2", { backgroundTaskId: "b1" }),
		]);
		editFar("three");
		expect(land().status).toBe(0);
	});

	it.each([
		{
			name: "two agents run one command at once",
			why: "2 of this session's agents are running this same command",
			arrange: () => writeTranscript("b7", [buildCall("sub-1")]),
		},
		{
			name: "no running call launched the commit",
			why: "no running call of this session or its subagents matches this commit's shell",
			arrange: () => {
				writeTranscript(null, [buildCall("main-1", "git commit -m other")]);
				writeTranscript("b7", [buildCall("sub-1", "git log")]);
			},
		},
		{
			name: "no session is named",
			why: "no session id reaches this commit",
			arrange: () => {
				session = "";
			},
		},
		{
			name: "the record cannot be written",
			why: "EISDIR",
			arrange: () =>
				fs.mkdirSync(
					path.join(latches(), `.rule-injected-rulings-shown-main-${SID}`),
					{ recursive: true },
				),
		},
	])(
		"says what failed and takes the ids on the trailer where $name",
		({ why, arrange }) => {
			start([buildEntry("R1", { governs: ["g.md"] })]);
			arrange();
			editFar("one");
			const r = land();
			expect(r.status).toBe(1);
			expect(r.out).toContain(why);
			expect(r.out).toContain('R1 (binding) — "statement of R1"');
			expect(land("Edit\n\nRulings: R1").status).toBe(0);
		},
	);

	it("prints a long set in readable parts, each ruling once", () => {
		const all = Array.from({ length: 59 }, (_, i) => `R${i + 1}`);
		start(
			all.map((id) =>
				buildEntry(id, {
					governs: ["g.md"],
					statement: `${id}: ${"word ".repeat(36)}`.trim(),
				}),
			),
		);
		editFar("one");
		const printed: string[] = [];
		let r = land();
		for (let stops = 0; r.status !== 0 && stops < 5; stops++) {
			expect(r.out.length).toBeLessThan(10_000);
			printed.push(
				...[...r.out.matchAll(/^ {2}(R\d+) \(/gm)].map((m) => String(m[1])),
			);
			r = land();
		}
		expect(r.status).toBe(0);
		expect(printed).toEqual(all);
	});
});
