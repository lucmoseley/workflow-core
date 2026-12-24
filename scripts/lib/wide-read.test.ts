// @vitest-environment node

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { AS_ROOT } from "./as-root-testkit.ts";
import {
	buildToolCall,
	latchesAt,
	runCore,
	splitCheckout,
} from "./guard-core-testkit.ts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { MARKERS_REL } from "./marker-root.js";
import { decide } from "./wide-read.js";
import { buildHostPorts } from "./wide-read-host.js";

const WIDE_CHARS = 1000;
const WIDE_SED = 500;
const WIDE_MATCHES = 3;
const WIDE_READ_CHARS = 1000;

const THRESHOLDS: Record<string, string> = {
	WFC_WIDE_READ_CUT_CHARS: String(WIDE_CHARS),
	WFC_WIDE_READ_SED_CHARS: String(WIDE_SED),
	WFC_WIDE_READ_MATCHES: String(WIDE_MATCHES),
	WFC_WIDE_READ_TOOL_CHARS: String(WIDE_READ_CHARS),
};

let dir: string;
let repo: string;
let logs: string[];

beforeEach(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wide-read-")));
	repo = path.join(dir, "repo");
	fs.mkdirSync(repo, { recursive: true });
	logs = [];
	fs.writeFileSync(path.join(repo, "big.md"), "x".repeat(WIDE_CHARS + 1));
	fs.writeFileSync(path.join(repo, "small.md"), "x".repeat(20));
	fs.writeFileSync(
		path.join(repo, "lines.md"),
		`${"x".repeat(299)}\n`.repeat(9),
	);
	fs.writeFileSync(path.join(repo, "short.md"), "\n".repeat(400));
	for (const n of [1, 2, 3, 4])
		fs.writeFileSync(path.join(repo, `part-${n}.txt`), "y".repeat(10));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

interface Verdict {
	warning: string | null;
	denied: boolean;
}

const envWith = (env: Record<string, string | undefined>) => {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries({ ...THRESHOLDS, ...env }))
		if (v !== undefined) out[k] = v;
	return out;
};

function run(
	command: string,
	env: Record<string, string | undefined> = {},
): Verdict {
	const ctx = fakeKitContext({
		input: { command },
		cwd: repo,
		fallbackCwd: repo,
		isDir: (p: string) =>
			fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
		log: (what: string) => logs.push(what),
		env: envWith(env),
		...buildHostPorts(),
	});
	const d = decide(command, ctx);
	return {
		warning: d && "context" in d ? d.context : null,
		denied: !!d && "deny" in d,
	};
}

function runRead(
	toolInput: Record<string, unknown>,
	env: Record<string, string | undefined> = {},
	agent?: string,
): Verdict {
	const r = runCore(
		"guard-wide-read",
		{
			session_id: "mine",
			tool_name: "Read",
			tool_input: toolInput,
			...(agent ? { agent_id: agent } : {}),
		},
		{ root: repo, cwd: repo, env: envWith(env) },
	);
	logs.push(...r.logs);
	return {
		warning: r.output?.additionalContext ?? null,
		denied: r.output?.permissionDecision === "deny",
	};
}

const silent = { warning: null, denied: false };

describe("the shapes it warns on", () => {
	it("names the size of a whole file read with cat, the cut-off and the remedy", () => {
		const { warning, denied } = run("cat big.md");
		expect(denied).toBe(false);
		expect(warning).toContain(
			`This command prints ${WIDE_CHARS + 1} characters of big.md.`,
		);
		expect(warning).toContain(`Past ~${WIDE_CHARS} characters`);
		expect(warning).toContain("2 KB preview");
		expect(warning).toContain("`Read` that with `offset` and `limit`");
		expect(warning).not.toContain("paid for again");
	});

	it("names the characters a wide `sed -n` range prints", () => {
		const { warning, denied } = run("sed -n '1,2p' lines.md");
		expect(denied).toBe(false);
		expect(warning).toContain(
			"This `sed -n` range is wide: it prints 600 characters of lines.md, and what reaches the window is paid for again",
		);
		expect(warning).not.toContain("2 KB preview");
	});

	it("counts a glob the session did not count", () => {
		const { warning, denied } = run("cat part-*.txt");
		expect(denied).toBe(false);
		expect(warning).toContain("This glob's match count is unknown to you");
		expect(warning).toContain(`matches at least ${WIDE_MATCHES} files`);
	});

	it("names no size for a glob whose printed lines it cannot count", () => {
		const { warning } = run("sed -n '/y/p' part-*.txt");
		expect(warning).toContain(`matches at least ${WIDE_MATCHES} files — `);
	});

	it("points at the document that owns the convention", () => {
		expect(run("cat big.md").warning).toContain("docs/agents/tool-output.md");
	});
});

describe("what a command prints, summed over its reads (#8545)", () => {
	const prints = (command: string) =>
		/prints (\d+) characters/.exec(run(command).warning ?? "")?.[1];

	it.each([
		["sed -n '2,3p' lines.md", "600", "a bounded range"],
		["sed -n '8,$p' lines.md", "600", "a range open to the end of the file"],
		["sed -n '1p;4p' lines.md", "600", "single lines"],
		["sed -n '1,2p;3q' lines.md", "600", "a range before a quit"],
		["sed -n '5,2p;1p' lines.md", "600", "a range that ends before it starts"],
		["sed -n -e 1p -e 4p lines.md", "600", "two -e scripts"],
		["sed -ne 1,2p lines.md", "600", "a script behind a flag cluster"],
		["sed -n --expression=1,2p lines.md", "600", "a long script option"],
		["sed -n '9,10p' lines.md lines.md", "600", "lines run on across files"],
		["sed -n 1p lines.md; sed -n 4p lines.md", "600", "two commands"],
		["sed -n 1,2p lines.md; cat small.md", "600", "a cat under the cap"],
		["sed -n '1,4p' lines.md", "1200", "a range past the cap"],
		["sed -n 1,3p lines.md; cat lines.md", "3600", "a cat past the cap"],
		["F=lines.md; sed -n 1,2p $F", "600", "a file named by a variable"],
	])("measures %s as %s — %s", (command, chars) => {
		expect(prints(command)).toBe(chars);
	});

	it("names the cut-off on two reads that pass it only together", () => {
		fs.writeFileSync(path.join(repo, "half.md"), "x".repeat(WIDE_CHARS / 2));
		expect(run("cat half.md")).toEqual(silent);
		expect(run("cat half.md; cat half.md").warning).toContain("2 KB preview");
	});

	it("counts characters, not bytes", () => {
		fs.writeFileSync(path.join(repo, "dash.md"), "—".repeat(WIDE_CHARS - 1));
		expect(run("cat dash.md")).toEqual(silent);
		fs.writeFileSync(path.join(repo, "dash.md"), "—".repeat(WIDE_CHARS));
		expect(prints("cat dash.md")).toBe(String(WIDE_CHARS));
	});

	it("names the cut-off on a glob that measured past it", () => {
		fs.writeFileSync(path.join(repo, "huge-1.md"), "x".repeat(WIDE_CHARS));
		expect(run("cat huge-*.md").warning).toMatch(
			/This glob's match count[\s\S]*2 KB preview/,
		);
		expect(run("cat part-*.txt").warning).not.toContain("2 KB preview");
	});
});

describe("the reads it must stay silent on", () => {
	it.each([
		["stays silent on a bounded read of a large file", "sed -n '1p' lines.md"],
		["stays silent on many short lines", "sed -n '1,400p' short.md"],
		[
			"stays silent on an open-ended range of a short file",
			"sed -n '1,$p' small.md",
		],
		["stays silent on a sed that is not quiet", "sed '1,5p' lines.md"],
		["stays silent on a sed that edits in place", "sed -n -i '1,5p' lines.md"],
		["stays silent on a sed script it cannot read", "sed -n $X lines.md"],
		["stays silent on a sed script kept in a file", "sed -n -f s.sed lines.md"],
		["stays silent on a whole file that is small", "cat small.md"],
		["stays silent on a large read piped into a bound", "cat big.md | head -5"],
		[
			"stays silent on a large read redirected to a file",
			"cat big.md > out.txt",
		],
		["stays silent under both glob thresholds", "cat part-1.txt part-2.txt"],
		["stays silent on a command that summarises", "wc -c big.md"],
		["stays silent on a large file named in prose", "echo 'cat big.md'"],
		["stays silent on a file that does not exist", "cat absent.md"],
		["stays silent on an ordinary command", "ls -la"],
		["stays silent on a cat whose output is captured", "x=$(cat big.md)"],
		[
			"stays silent on a cat captured into another command's argument",
			'git commit -m "$(cat big.md)"',
		],
		[
			"stays silent on a narrow sed range over a glob of large files",
			"sed -n '1p' line*.md",
		],
		[
			"stays silent on an in-place sed over a glob of large files",
			"sed -i 's/x/y/' line*.md",
		],
		["stays silent on a glob given to grep", "grep -n x part-*.txt"],
		["stays silent on a glob given to head", "head -2 part-*.txt"],
	])("%s", (_what, command) => {
		expect(run(command)).toEqual(silent);
	});
});

describe("the shipped sizes", () => {
	const shipped = (command: string) =>
		run(command, {
			WFC_WIDE_READ_CUT_CHARS: undefined,
			WFC_WIDE_READ_SED_CHARS: undefined,
		});
	const writeLine = (chars: number) =>
		fs.writeFileSync(path.join(repo, "line.md"), "x".repeat(chars));

	it("warns on a cat from the 10,000 characters at which Bash cuts it", () => {
		writeLine(9999);
		expect(shipped("cat line.md")).toEqual(silent);
		writeLine(10_000);
		expect(shipped("cat line.md").warning).toContain("Past ~10000 characters");
	});

	it("warns on a sed range of one long line from 9,000 characters", () => {
		writeLine(8999);
		expect(shipped("sed -n '1,3p' line.md")).toEqual(silent);
		writeLine(9000);
		expect(shipped("sed -n '1,3p' line.md").warning).toContain(
			"This `sed -n` range is wide: it prints 9000 characters",
		);
	});
});

describe("the verdict", () => {
	it("never denies, on any shape it matches", () => {
		for (const command of [
			"cat big.md",
			"sed -n '1,999p' big.md",
			"cat part-*.txt",
		])
			expect(run(command).denied).toBe(false);
	});

	it("reports both shapes when one command carries two", () => {
		const { warning } = run("cat big.md && cat part-*.txt");
		expect(warning).toContain("characters of big.md");
		expect(warning).toContain("This glob's match count is unknown to you");
	});
});

describe("the Read limb", () => {
	const abs = (name: string) => path.join(repo, name);

	beforeEach(() => {
		fs.writeFileSync(path.join(repo, "long.md"), "abcdefghi\n".repeat(3000));
		fs.writeFileSync(
			path.join(repo, "tail-only.md"),
			`${"a\n".repeat(2000)}${"b".repeat(10_000)}\n`,
		);
	});

	it("names the size of a whole-file Read and the one-call remedy", () => {
		const { warning, denied } = runRead({ file_path: abs("big.md") });
		expect(denied).toBe(false);
		expect(warning).toContain("pours a whole file into context");
		expect(warning).toContain("`Read` with `offset` and `limit`");
		expect(warning).toContain(String(WIDE_CHARS + 1));
	});

	it("stays silent on a Read carrying a limit, however large the file", () => {
		expect(runRead({ file_path: abs("long.md"), limit: 20 })).toEqual(silent);
	});

	it("still judges a Read carrying an offset but no limit", () => {
		const { warning } = runRead({ file_path: abs("long.md"), offset: 5 });
		expect(warning).toContain("pours a whole file into context");
	});

	it("measures the lines Read returns, not the file", () => {
		const env = { WFC_WIDE_READ_TOOL_CHARS: "5000" };
		expect(runRead({ file_path: abs("tail-only.md") }, env)).toEqual(silent);
		const { warning } = runRead(
			{ file_path: abs("tail-only.md"), offset: 2001 },
			env,
		);
		expect(warning).toContain("pours a whole file into context");
	});

	it.each([
		["stays silent on a small file", "small.md"],
		["stays silent on a file that does not exist", "absent.md"],
		["stays silent on a directory", "."],
	])("%s", (_what, name) => {
		expect(runRead({ file_path: path.join(repo, name) })).toEqual(silent);
	});

	it("skips a rendered file, whose bytes are not what the session pays for", () => {
		fs.writeFileSync(
			path.join(repo, "shot.png"),
			"x".repeat(WIDE_READ_CHARS + 1),
		);
		expect(runRead({ file_path: abs("shot.png") })).toEqual(silent);
	});

	it("never denies", () => {
		expect(runRead({ file_path: abs("big.md") }).denied).toBe(false);
	});

	it("names the path it measured", () => {
		expect(runRead({ file_path: abs("big.md") }).warning).toContain(
			abs("big.md"),
		);
	});

	it.each([
		["a leading-zero offset", "08"],
		["an offset wider than any file", "99999999999999999999"],
		["a non-numeric offset", "first"],
		["a zero offset", "0"],
	])("judges from line 1 given %s", (_what, offset) => {
		const { warning } = runRead({ file_path: abs("big.md"), offset });
		expect(warning).toContain("pours a whole file into context");
	});

	it("stays silent on a rendered file however its extension is cased", () => {
		fs.writeFileSync(
			path.join(repo, "SHOT.PNG"),
			"x".repeat(WIDE_READ_CHARS + 1),
		);
		expect(runRead({ file_path: abs("SHOT.PNG") })).toEqual(silent);
	});

	it("measures a relative path from the hook's own directory, a leading dash and all", () => {
		fs.writeFileSync(path.join(repo, "-n.md"), "x".repeat(WIDE_READ_CHARS + 1));
		const { warning } = runRead({ file_path: "-n.md" });
		expect(warning).toContain("pours a whole file into context");
	});

	it("points at the document that owns the convention", () => {
		expect(runRead({ file_path: abs("big.md") }).warning).toContain(
			"docs/agents/tool-output.md",
		);
	});
});

describe("the Read limb's latch", () => {
	// #1034.
	const abs = (name: string) => path.join(repo, name);

	beforeEach(() => {
		fs.writeFileSync(abs("other.md"), "x".repeat(WIDE_READ_CHARS + 1));
	});

	const readAs = (toolInput: Record<string, unknown>, agent?: string) =>
		runRead(toolInput, {}, agent).warning;

	it("warns once on two reads of the same file by the same agent", () => {
		expect(readAs({ file_path: abs("big.md") })).toContain(
			"pours a whole file",
		);
		expect(readAs({ file_path: abs("big.md") })).toBeNull();
	});

	it("warns a different agent on the same file", () => {
		expect(readAs({ file_path: abs("big.md") }, "a1")).toContain(
			"pours a whole file",
		);
		expect(readAs({ file_path: abs("big.md") }, "a2")).toContain(
			"pours a whole file",
		);
	});

	it("warns the parent on a file a subagent was already warned on", () => {
		expect(readAs({ file_path: abs("big.md") }, "a1")).toContain(
			"pours a whole file",
		);
		expect(readAs({ file_path: abs("big.md") })).toContain(
			"pours a whole file",
		);
	});

	it("warns the same agent on a different file", () => {
		expect(readAs({ file_path: abs("big.md") })).toContain(
			"pours a whole file",
		);
		expect(readAs({ file_path: abs("other.md") })).toContain(
			"pours a whole file",
		);
	});

	it("neither warns nor latches on a Read carrying a limit", () => {
		expect(readAs({ file_path: abs("big.md"), limit: 5000 })).toBeNull();
		expect(readAs({ file_path: abs("big.md") })).toContain(
			"pours a whole file",
		);
	});

	it("is silenced by its latch in the shared marker scheme, whoever wrote it", () => {
		const file = abs("big.md");
		const hex = crypto
			.createHash("sha1")
			.update(file)
			.digest("hex")
			.slice(0, 16);
		const markers = path.join(repo, ".claude", "tmp", "markers");
		fs.mkdirSync(markers, { recursive: true });
		fs.writeFileSync(
			path.join(markers, `.rule-injected-warn.wide-read.${hex}-main-mine`),
			"",
		);
		expect(readAs({ file_path: file })).toBeNull();
		expect(readAs({ file_path: abs("other.md") })).toContain(
			"pours a whole file",
		);
	});
});

describe("the default Read threshold", () => {
	const defaultReadChars = 10_000;

	beforeEach(() => {
		fs.writeFileSync(
			path.join(repo, "r-under.md"),
			"x".repeat(defaultReadChars - 1),
		);
		fs.writeFileSync(
			path.join(repo, "r-over.md"),
			"x".repeat(defaultReadChars + 1),
		);
	});

	const runShipped = (name: string) =>
		runRead(
			{ file_path: path.join(repo, name) },
			{ WFC_WIDE_READ_TOOL_CHARS: undefined },
		);

	it("stays silent one character under it", () => {
		expect(runShipped("r-under.md")).toEqual(silent);
	});

	it("warns one character over it, quoting the character count", () => {
		const { warning } = runShipped("r-over.md");
		expect(warning).toContain(String(defaultReadChars + 1));
	});
});

describe("the cases a mutant must not survive (#2791)", () => {
	const write = (name: string, bytes: number) =>
		fs.writeFileSync(path.join(repo, name), "x".repeat(bytes));

	it("warns at the shipped glob and Read sizes exactly, not only one past them", () => {
		for (const n of [1, 2, 3, 4, 5]) write(`m-${n}.txt`, 1);
		expect(
			run("cat m-*.txt", { WFC_WIDE_READ_MATCHES: undefined }).warning,
		).toContain("matches at least 5 files");
		write("r-at.md", 10_000);
		expect(
			runRead(
				{ file_path: path.join(repo, "r-at.md") },
				{ WFC_WIDE_READ_TOOL_CHARS: undefined },
			).warning,
		).toContain(", 10000 characters");
	});

	it("warns at an overridden threshold exactly", () => {
		write("at.md", WIDE_CHARS);
		expect(run("cat at.md").warning).toContain(
			`prints ${WIDE_CHARS} characters`,
		);
		write("r-at.md", WIDE_READ_CHARS);
		expect(
			runRead({ file_path: path.join(repo, "r-at.md") }).warning,
		).toContain(`, ${WIDE_READ_CHARS} characters`);
	});

	it("keeps the shipped default where an override is not digits", () => {
		expect(run("cat small.md", { WFC_WIDE_READ_CUT_CHARS: "abc" })).toEqual(
			silent,
		);
	});

	it("judges awk's glob and a path-spelled cat", () => {
		expect(run("awk 1 part-*.txt").warning).toContain(
			`matches at least ${WIDE_MATCHES} files`,
		);
		expect(run("/bin/cat big.md").warning).toContain("characters of big.md");
	});

	it("drops a command word it cannot fully read, whatever its last component", () => {
		expect(run("/opt$X/cat big.md")).toEqual(silent);
	});

	it("reads every dash-led word to cat as a flag, never a file", () => {
		write("-big", WIDE_CHARS + 1);
		expect(run("cat -- -big")).toEqual(silent);
	});

	it("names the count where cat reads two files", () => {
		expect(run("cat big.md small.md").warning).toContain(
			"characters of big.md and 2 files in all",
		);
	});

	it.each([
		["-En", "a quiet flag among others"],
		["--quiet", "the long spelling"],
	])("reads sed %s as quiet — %s", (flag) => {
		expect(run(`sed ${flag} '1,2p' lines.md`).warning).toContain(
			"prints 600 characters",
		);
	});

	it.each([
		["cat part-[1-4].txt", "a bracket"],
		["cat part-[!9].txt", "a negated bracket"],
		['cat "part-"*.txt', "a quoted prefix before an unquoted star"],
	])("counts the glob %s — %s", (command) => {
		expect(run(command).warning).toContain(
			`matches at least ${WIDE_MATCHES} files`,
		);
	});

	it("reads a quoted leading dash to cat as a flag, against the quoted-prefix glob it counts (#6543)", () => {
		for (const name of ["-1.txt", "-2.txt", "-3.txt"]) write(name, 1);
		expect(run('cat "-"*.txt')).toEqual(silent);
	});

	it("single-quotes a quoted run in the hint, whatever it holds (#6543)", () => {
		expect(run('cat "part-"*.txt').warning).toContain(
			"`ls 'part-'*.txt | wc -l`",
		);
	});

	const writeUnder = (dirName: string, nameOf: (n: number) => string) => {
		fs.mkdirSync(path.join(repo, dirName));
		for (let n = 1; n <= WIDE_MATCHES + 1; n++)
			fs.writeFileSync(path.join(repo, dirName, nameOf(n)), "y");
	};

	const parseHintWord = (warning: string | null) =>
		/`ls ([\s\S]*?) \| wc -l`/.exec(warning ?? "")?.[1] ?? "";
	const readBashExpansion = (word: string) =>
		execFileSync("bash", ["-c", `printf '%s\\0' ${word}`], {
			cwd: repo,
			encoding: "utf8",
		})
			.split("\0")
			.slice(0, -1);

	it.each([
		[
			'cat "a\nb"*.txt',
			["a\nb1.txt", "a\nb2.txt", "a\nb3.txt"],
			["a\nb1.txt", "a\nb2.txt", "a\nb3.txt"],
		],
		[
			"cat p[a'-'c].txt",
			["p-.txt", "pa.txt", "pc.txt", "pb.txt"],
			["p-.txt", "pa.txt", "pc.txt"],
		],
		[
			'cat {p","q}*.txt',
			["{p,q}1.txt", "{p,q}2.txt", "{p,q}3.txt", "p1.txt", "q1.txt"],
			["{p,q}1.txt", "{p,q}2.txt", "{p,q}3.txt"],
		],
		[
			'cat a"="~*.txt',
			["a=~1.txt", "a=~2.txt", "a=~3.txt"],
			["a=~1.txt", "a=~2.txt", "a=~3.txt"],
		],
		['cat ""#*', ["#1", "#2", "#3"], ["#1", "#2", "#3"]],
		['cat ~""/f*', ["~/f1", "~/f2", "~/f3"], ["~/f1", "~/f2", "~/f3"]],
		[
			'cat a=""~*.txt',
			["a=~1.txt", "a=~2.txt", "a=~3.txt"],
			["a=~1.txt", "a=~2.txt", "a=~3.txt"],
		],
		[
			'cat a""=~*.txt',
			["a=~1.txt", "a=~2.txt", "a=~3.txt"],
			["a=~1.txt", "a=~2.txt", "a=~3.txt"],
		],
		['cat ""~/f*', ["~/f1", "~/f2", "~/f3"], ["~/f1", "~/f2", "~/f3"]],
	])(
		"prints a hint %s whose word the shell expands as the typed one (#6543)",
		(command, names, matched) => {
			fs.mkdirSync(path.join(repo, "~"));
			for (const name of names) write(name, 1);
			const word = parseHintWord(run(command).warning);
			expect(readBashExpansion(word).sort()).toEqual([...matched].sort());
		},
	);

	it.each([
		["a=~", "cat a=~/f*"],
		["~", "cat ~/f*"],
		["~:x", "cat ~:x/f*"],
		["a=x:~", "cat a=x:~/f*"],
		["a1=~", "cat a[1]=~/f*"],
		["a+=~", "cat a+=~/f*"],
		["a[]=~", 'cat a[""]=~/f*'],
	])(
		"stays silent on a glob under %s, which the shell tilde-expands (#6574)",
		(dirName, command) => {
			writeUnder(dirName, (n) => `f${n}`);
			expect(run(command)).toEqual(silent);
		},
	);

	it.each([
		["x.y=~", "cat x.y=~/f*"],
		["a:~", "cat a:~/f*"],
		["a=b=~", "cat a=b=~/f*"],
		["a=~", "cat a=\\~/f*"],
		["a=~", "cat a=~''/f*"],
		["a=x:~", "cat a=x':'~/f*"],
		["a1=~", "cat a[1]''=~/f*"],
		["a=~", "cat a''=~/f*"],
	])(
		"counts a glob under %s, whose tilde the shell keeps: %s (#6574)",
		(dirName, command) => {
			writeUnder(dirName, (n) => `f${n}`);
			expect(run(command).warning).toContain(
				`matches at least ${WIDE_MATCHES} files`,
			);
		},
	);

	it("counts a glob whose directory holds a quoted blank", () => {
		writeUnder("sp ace", (n) => `part-${n}.txt`);
		expect(run('cat "sp ace"/part-*.txt').warning).toContain(
			"`ls 'sp ace'/part-*.txt | wc -l`",
		);
	});

	it("counts a glob whose directory holds an escaped blank (#6560)", () => {
		writeUnder("sp ace", (n) => `part-${n}.txt`);
		expect(run("cat sp\\ ace/part-*.txt").warning).toContain(
			"`ls sp' 'ace/part-*.txt | wc -l`",
		);
	});

	it.each([
		["b", silent],
		["a b", "`ls a' 'b* | wc -l`"],
	])(
		"reads cat a\\ b* as one glob word, against files named %s<n> (#6560)",
		(prefix, verdict) => {
			for (let n = 1; n <= WIDE_MATCHES + 1; n++)
				fs.writeFileSync(path.join(repo, `${prefix}${n}`), "y");
			const got = run("cat a\\ b*");
			if (typeof verdict === "string") expect(got.warning).toContain(verdict);
			else expect(got).toEqual(verdict);
		},
	);

	it("matches a quoted star in a glob word only as itself", () => {
		for (const d of ["*", "a", "b", "c"]) {
			fs.mkdirSync(path.join(repo, d));
			fs.writeFileSync(path.join(repo, d, "part-1.txt"), "y");
		}
		expect(run("cat '*'/part-*.txt")).toEqual(silent);
		expect(run("cat */part-*.txt").warning).toContain(
			`matches at least ${WIDE_MATCHES} files`,
		);
	});

	it.each([
		["p['*'1].txt", "star", ["p*.txt", "p1.txt", "p\\.txt"]],
		["p['!'a].txt", "bang", ["p!.txt", "pa.txt", "pb.txt", "pc.txt"]],
		["p[a'-'z].txt", "dash", ["p-.txt", "pa.txt", "pb.txt", "pm.txt"]],
		[
			"p[]'-'a].txt",
			"dash after a leading close",
			["p^.txt", "p_.txt", "p`.txt", "pa.txt"],
		],
	])(
		"matches %s's quoted %s in a bracket only as itself, against the bracket globs above (#6527)",
		(glob, _what, names) => {
			for (const name of names) write(name, 1);
			expect(run(`cat ${glob}`)).toEqual(silent);
		},
	);

	it.each([
		["p[']'ab].txt", "a quoted leading"],
		["p['a]'b].txt", "a quoted inner"],
		["p[]ab].txt", "a bare leading"],
	])(
		"counts %s, %s bracket close read as a member, as the bracket globs above (#6527)",
		(glob) => {
			for (const name of ["p].txt", "pa.txt", "pb.txt"]) write(name, 1);
			expect(run(`cat ${glob}`).warning).toContain(
				`matches at least ${WIDE_MATCHES} files`,
			);
		},
	);

	it("counts a negated bracket whose quoted dash follows a leading close, as the bracket globs above (#6527)", () => {
		for (const name of ["p^.txt", "p_.txt", "p`.txt"]) write(name, 1);
		expect(run("cat p[!]'-'a].txt").warning).toContain(
			`matches at least ${WIDE_MATCHES} files`,
		);
	});

	it("counts a glob after a character outside the basic plane", () => {
		for (const n of [1, 2, 3]) write(`\u{1F600}${n}.txt`, 1);
		expect(run('cat "\u{1F600}"*.txt').warning).toContain(
			"`ls '\u{1F600}'*.txt | wc -l`",
		);
	});

	it.each([
		["p?.txt", "a `?`", ["pé.txt", "p\u{1F600}.txt", "pa.txt"]],
		["p[\u{1F600}ab].txt", "a bracket", ["pa.txt", "pb.txt", "p\u{1F600}.txt"]],
		["p[[:digit:]].txt", "a POSIX class", ["p1.txt", "p2.txt", "p3.txt"]],
	])(
		"counts %s, %s matching whole characters, as bash 5 does (#6542)",
		(glob, _what, names) => {
			for (const name of names) write(name, 1);
			expect(run(`cat ${glob}`).warning).toContain(
				`matches at least ${WIDE_MATCHES} files`,
			);
		},
	);

	describe("a bracket's named members, against bash 5 under C.UTF-8 (#6542)", () => {
		const measured = [
			"p\t.txt",
			"p .txt",
			"p-.txt",
			"p1.txt",
			"p9.txt",
			"pA.txt",
			"p_.txt",
			"pa.txt",
			"pz.txt",
			"p\u{85}.txt",
			"p\u{A0}.txt",
			"p\u{C9}.txt",
			"p\u{E9}.txt",
			"p\u{663}.txt",
			"p\u{2007}.txt",
			"p\u{2028}.txt",
			"p\u{2029}.txt",
			"p\u{202F}.txt",
			"p\u{3000}.txt",
			"p\u{1F600}.txt",
			"p\u{FEFF}.txt",
			"p\u{FF41}.txt",
		];
		const glob = (pattern: string) =>
			buildHostPorts()
				.glob(pattern, repo)
				?.map((f) => path.basename(f).slice(1, -4))
				.join("");

		beforeEach(() => {
			for (const name of measured) write(name, 1);
		});

		it.each([
			["alnum", "19Aaz\u{C9}\u{E9}\u{663}\u{FF41}"],
			["alpha", "Aaz\u{C9}\u{E9}\u{663}\u{FF41}"],
			["ascii", "\t -19A_az"],
			["blank", "\t \u{3000}"],
			["cntrl", "\t\u{85}\u{2028}\u{2029}"],
			["digit", "19"],
			[
				"graph",
				"-19A_az\u{A0}\u{C9}\u{E9}\u{663}\u{2007}\u{202F}\u{1F600}\u{FEFF}\u{FF41}",
			],
			["lower", "az\u{E9}\u{FF41}"],
			[
				"print",
				" -19A_az\u{A0}\u{C9}\u{E9}\u{663}\u{2007}\u{202F}\u{3000}\u{1F600}\u{FEFF}\u{FF41}",
			],
			["punct", "-_\u{A0}\u{2007}\u{202F}\u{1F600}\u{FEFF}"],
			["space", "\t \u{2028}\u{2029}\u{3000}"],
			["upper", "A\u{C9}"],
			["word", "19A_az\u{C9}\u{E9}\u{663}\u{FF41}"],
			["xdigit", "19Aa"],
			["foo", ""],
		])("matches [[:%s:]] as bash does", (name, matched) => {
			expect(glob(`p[[:${name}:]].txt`)).toBe(matched);
		});

		it.each([
			[
				"[![:digit:]]",
				"\t -A_az\u{85}\u{A0}\u{C9}\u{E9}\u{663}\u{2007}\u{2028}\u{2029}\u{202F}\u{3000}\u{1F600}\u{FEFF}\u{FF41}",
				"a negated class",
			],
			["[[:digit:]a]", "19a", "a class beside a character"],
			["[[:digit:]-z]", "-19z", "a dash after a class, read as itself"],
			[
				"[a-[:digit:]z]",
				"",
				"a range ending in a class, which voids the bracket",
			],
			["[z-a1]", "1", "a reversed range, which matches nothing of its own"],
			[
				"[!z-a]",
				"\t -19A_az\u{85}\u{A0}\u{C9}\u{E9}\u{663}\u{2007}\u{2028}\u{2029}\u{202F}\u{3000}\u{1F600}\u{FEFF}\u{FF41}",
				"a negated reversed range",
			],
			["[[=a=]-z]", "-az", "a dash after an equivalence class"],
			["[[.a.]-c]", "a", "a collating symbol opening a range"],
			["[[.-.]]", "-", "a collating symbol naming the dash"],
		])("matches p%s.txt as bash does — %s", (bracket, matched) => {
			expect(glob(`p${bracket}.txt`)).toBe(matched);
		});

		it("counts no glob naming a collating symbol it cannot map", () => {
			expect(buildHostPorts().glob("p[[.hyphen.]].txt", repo)).toBeNull();
			expect(run("cat p[[.hyphen.]a-z].txt")).toEqual(silent);
		});
	});

	it("matches nothing for a reversed range, as the shell does, against the bracket range above (#6527)", () => {
		for (const name of ["pa.txt", "pb.txt", "pz.txt"]) write(name, 1);
		expect(run("cat p[z-a].txt")).toEqual(silent);
	});

	it.each([
		["cat 'part-*.txt'", "single quotes"],
		['cat "part-*.txt"', "double quotes"],
		["cat part-\\*.txt", "a backslash"],
		[
			"sed -i '795s/ \\* @param {{ number: string, labels: string\\[\\] }} held/ * @param {{ number: string, labels: string[] }} issue/' part-1.txt; sed -n 795p part-1.txt",
			"the quotes of a sed expression (#6527)",
		],
	])("stays silent on %s — a glob character behind %s", (command) => {
		expect(run(command)).toEqual(silent);
	});

	it("matches one character with `?`, and a hidden file only by a dot-led pattern", () => {
		for (const name of ["q-1.txt", "q-22.txt", "q-333.txt", "q-4444.txt"])
			write(name, 1);
		expect(run("cat q-?.txt")).toEqual(silent);
		for (const n of [1, 2, 3]) write(`.h-${n}.txt`, 1);
		expect(run("cat *h-*.txt")).toEqual(silent);
		expect(run("cat .h-*.txt").warning).toContain(
			`matches at least ${WIDE_MATCHES} files`,
		);
	});

	it("measures no directory, silently", () => {
		fs.mkdirSync(path.join(repo, "sub"));
		expect(runRead({ file_path: path.join(repo, "sub") })).toEqual(silent);
		expect(logs).toEqual([]);
	});

	it.skipIf(AS_ROOT)("measures no file it cannot read", () => {
		write("locked.md", WIDE_CHARS + 1);
		fs.chmodSync(path.join(repo, "locked.md"), 0o000);
		expect(run("cat locked.md")).toEqual(silent);
	});

	it("reads a `limit` of false as no limit, as jq's `//` does", () => {
		expect(
			runRead({ file_path: path.join(repo, "big.md"), limit: false }).warning,
		).toContain("pours a whole file");
	});

	it("logs a Read it could not measure, and allows it", () => {
		const said: string[] = [];
		const d = decide(
			path.join(repo, "big.md"),
			fakeKitContext({
				tool: "Read",
				input: { file_path: path.join(repo, "big.md") },
				fallbackCwd: repo,
				env: envWith({}),
				log: (what: string) => said.push(what),
				isReadableFile: () => true,
				windowChars: () => null,
				glob: () => [],
			}),
		);
		expect(d).toBeNull();
		expect(said.join("\n")).toContain("could not measure");
	});
	it("logs a cat it could not measure, and allows it", () => {
		const said: string[] = [];
		const d = decide(
			"cat big.md",
			fakeKitContext({
				input: { command: "cat big.md" },
				cwd: repo,
				env: envWith({}),
				log: (what: string) => said.push(what),
				isReadableFile: () => true,
				windowChars: () => null,
				glob: () => [],
			}),
		);
		expect(d).toBeNull();
		expect(said.join("\n")).toContain("could not measure");
	});
});

describe("a dumper behind a launcher (#3519)", () => {
	it("judges a cat, sed or awk behind a launcher as it judges a bare one", () => {
		expect(run("timeout 5 cat big.md")).toEqual(run("cat big.md"));
		expect(run("nohup env X=1 sed -n '1,2p' lines.md").warning).toContain(
			"prints 600 characters",
		);
		expect(run("timeout 5 awk 1 part-*.txt").warning).toContain(
			`matches at least ${WIDE_MATCHES} files`,
		);
	});

	it("measures a dumper's files in the directory its launcher moves to (#4869)", () => {
		const sub = path.join(repo, "sub");
		fs.mkdirSync(sub);
		fs.writeFileSync(path.join(sub, "deep.md"), "x".repeat(WIDE_CHARS + 1));
		for (const n of [1, 2, 3])
			fs.writeFileSync(path.join(sub, `deep-${n}.txt`), "y");
		for (const command of [
			"env -C sub cat deep.md",
			`env -C ${sub} cat deep.md`,
			'flock /l -c "cd sub; cat deep.md"',
			"cd sub && cat deep.md",
		])
			expect(run(command).warning, command).toContain(
				`prints ${WIDE_CHARS + 1} characters of deep.md`,
			);
		for (const command of [
			"env -C sub awk 1 deep-*.txt",
			'flock /l -c "cd sub && awk 1 deep-*.txt"',
		])
			expect(run(command).warning, command).toContain(
				`matches at least ${WIDE_MATCHES} files`,
			);
		for (const command of [
			"env -C sub cat big.md",
			"env -C sub awk 1 part-*.txt",
			'flock /l -c "cd sub; cat big.md"',
			'flock /l -c "cat deep.md; cd sub"',
		])
			expect(run(command), command).toEqual(silent);
	});

	it("takes a launcher's quoted directory as written, expanding nothing (#4869)", () => {
		const tilde = path.join(repo, "~");
		fs.mkdirSync(tilde);
		fs.writeFileSync(path.join(tilde, "deep.md"), "x".repeat(WIDE_CHARS + 1));
		expect(run("env -C '~' cat deep.md").warning).toContain(
			"characters of deep.md.",
		);
		expect(run("env -C ~ cat deep.md")).toEqual(silent);
	});

	it("measures no relative path from a directory it cannot read, and an absolute one still", () => {
		const big = path.join(repo, "big.md");
		expect(run("env -C $UNSET cat big.md")).toEqual(silent);
		expect(run('flock /l -c "cd -; awk 1 part-*.txt"')).toEqual(silent);
		expect(run(`env -C $UNSET cat ${big}`).warning).toContain("big.md. Past");
		expect(
			run(`flock /l -c "cd -; awk 1 ${repo}/part-*.txt"`).warning,
		).toContain(`matches at least ${WIDE_MATCHES} files`);
	});

	it("judges a dumper inside a shell's -c string like a bare one (#6047)", () => {
		const inShell = run('sh -c "cat big.md"');
		expect(inShell).toEqual(run("cat big.md"));
		expect(inShell.warning).toContain("big.md. Past");
		expect(run('sh -c "cat big.md | head -50"')).toEqual(silent);
	});
});

describe("from a linked worktree, the file read is the worktree's (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	const catFromWorktree = () =>
		runCore(
			"guard-wide-read",
			buildToolCall("Bash", { command: "cat big.txt" }),
			{
				root: at.main,
				worktree: at.worktree,
				env: envWith({}),
			},
		).output;
	const big = "x".repeat(WIDE_CHARS * 2);

	it("warns on the worktree's wide file, read from the hook's own directory", () => {
		fs.writeFileSync(path.join(at.worktree, "big.txt"), big);
		fs.writeFileSync(path.join(at.main, "big.txt"), "x\n");
		expect(catFromWorktree()?.additionalContext).toBeDefined();
	});

	it("latches a wide Read in the main checkout's marker store, never the worktree's", () => {
		const file = path.join(at.worktree, "big.txt");
		fs.writeFileSync(file, big);
		const out = runCore(
			"guard-wide-read",
			buildToolCall("Read", { file_path: file }),
			{
				root: at.main,
				worktree: at.worktree,
				env: envWith({}),
			},
		).output;
		expect(out?.additionalContext).toBeDefined();
		expect(latchesAt(at.main)).toHaveLength(1);
		expect(latchesAt(at.worktree)).toEqual([]);
	});

	it("stands down on a wide Read whose latch the main checkout's marker store holds, never the worktree's (#4274)", () => {
		const file = path.join(at.worktree, "big.txt");
		fs.writeFileSync(file, big);
		const read = () =>
			runCore("guard-wide-read", buildToolCall("Read", { file_path: file }), {
				root: at.main,
				worktree: at.worktree,
				env: envWith({}),
			}).output;
		expect(read()?.additionalContext).toBeDefined();
		const [name] = latchesAt(at.main);
		if (!name) throw new Error("the warned Read left no latch");
		const inMain = path.join(at.main, MARKERS_REL, name);
		const inWorktree = path.join(at.worktree, MARKERS_REL, name);
		fs.mkdirSync(path.dirname(inWorktree), { recursive: true });
		fs.renameSync(inMain, inWorktree);
		expect(read()?.additionalContext).toBeDefined();
		fs.rmSync(inMain);
		fs.renameSync(inWorktree, inMain);
		expect(read()).toBeNull();
	});

	it("passes the worktree's small file, however wide the main checkout's", () => {
		fs.writeFileSync(path.join(at.worktree, "big.txt"), "x\n");
		fs.writeFileSync(path.join(at.main, "big.txt"), big);
		expect(catFromWorktree()).toBeNull();
	});
});

describe("its deliberate limits", () => {
	it("reads the raw command for a bound, so a quoted `|` or `>` silences it", () => {
		expect(run("cat big.md && echo 'a | b'")).toEqual(silent);
		expect(run('cat big.md && echo "a > b"')).toEqual(silent);
	});

	it("drops a file word it cannot fully read, never judging its visible part", () => {
		expect(run('cat "$DIR"big.md')).toEqual(silent);
		expect(run("cat $(echo big).md")).toEqual(silent);
	});

	it("measures a relative path where a `cd` would have led, though the `cd` fails", () => {
		expect(run("cd absent; cat big.md")).toEqual(silent);
	});

	it("stays silent where a launcher flag unwrap does not know takes a value", () => {
		expect(run("sudo -Z x cat big.md")).toEqual(silent);
	});

	it("warns on every Bash read of a wide file, latching none", () => {
		const bash = () =>
			runCore(
				"guard-wide-read",
				{
					session_id: "mine",
					tool_name: "Bash",
					tool_input: { command: "cat big.md" },
				},
				{ root: repo, cwd: repo, env: envWith({}) },
			).output?.additionalContext;
		expect(bash()).toContain("big.md. Past");
		expect(bash()).toContain("big.md. Past");
	});
});
