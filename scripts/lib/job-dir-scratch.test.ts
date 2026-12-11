// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { denyOf } from "./decision-testkit.ts";
import { buildToolCall, runCore, splitCheckout } from "./guard-core-testkit.ts";
import { decide } from "./job-dir-scratch.js";
import { latchPath } from "./kit-context.js";
import { fakeKitContext } from "./kit-context-fake.ts";
import { dollarBrace } from "./sh-quote.mts";
import { TreeUnresolved } from "./tree-or.js";
import { fakeTreePorts } from "./tree-ports-fake.ts";

const JOB_DIR = "/home/someone/.claude2/jobs/8d029a78";

let dir: string;
let session = 0;

beforeEach(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "job-dir-scratch-")),
	);
	session += 1;
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

interface Verdict {
	kind: "deny" | "warn";
	text: string;
}

interface Payload {
	tool: string;
	command?: string;
	filePath?: string;
	notebookPath?: string;
}

interface Opts {
	jobDir?: string;
	sid?: string;
	home?: string;
	cwd?: string;
}

function run(
	p: Payload,
	{ jobDir, sid, home, cwd }: Opts = {},
): Verdict | null {
	const { output } = runCore(
		"guard-job-dir-scratch",
		buildToolCall(
			p.tool,
			{
				...(p.command === undefined ? {} : { command: p.command }),
				...(p.filePath === undefined ? {} : { file_path: p.filePath }),
				...(p.notebookPath === undefined
					? {}
					: { notebook_path: p.notebookPath }),
			},
			{ session_id: sid ?? `s${session}` },
		),
		{
			root: dir,
			...(cwd === undefined ? {} : { cwd }),
			env: {
				...(jobDir === undefined ? {} : { CLAUDE_JOB_DIR: jobDir }),
				...(home === undefined ? {} : { HOME: home }),
			},
		},
	);
	if (!output) return null;
	if (output.permissionDecision === "deny")
		return { kind: "deny", text: output.permissionDecisionReason ?? "" };
	return { kind: "warn", text: output.additionalContext ?? "" };
}

const bash = (command: string, o?: Opts) => run({ tool: "Bash", command }, o);

const refused = (v: Verdict | null) => {
	expect(v?.kind).toBe("deny");
	return v?.text ?? "";
};

const warned = (v: Verdict | null) => {
	expect(v?.kind).toBe("warn");
	return v?.text ?? "";
};

describe("a Bash redirect straight into the job's tmp folder", () => {
	it.each([
		["gh issue view 1 > $CLAUDE_JOB_DIR/tmp/x.out", "the bare variable"],
		[
			`gh issue view 1 > ${dollarBrace("CLAUDE_JOB_DIR")}/tmp/x.out`,
			"a braced expansion",
		],
		['echo hi > "$CLAUDE_JOB_DIR/tmp/x.out"', "a double-quoted span"],
		["echo hi >> $CLAUDE_JOB_DIR/tmp/x.out", "the append form"],
		["echo hi >$CLAUDE_JOB_DIR/tmp/x.out", "glued to the operator"],
		["node x.js 2> $CLAUDE_JOB_DIR/tmp/x.err", "a leading file descriptor"],
		[
			"for c in a b; do node x.js > $CLAUDE_JOB_DIR/tmp/$c.out; done",
			"loop-wrapped, which the flattener still reaches",
		],
	])("refuses %s — %s, offering .claude/tmp/ instead", (command) => {
		expect(refused(bash(command))).toContain(".claude/tmp/");
	});

	it("refuses the expanded absolute path against the live variable, offering .claude/tmp/ instead", () => {
		expect(
			refused(bash(`echo hi > ${JOB_DIR}/tmp/x.out`, { jobDir: JOB_DIR })),
		).toContain(".claude/tmp/");
	});

	it("refuses the `~/.claude*/jobs/<id>/tmp/` spelling", () => {
		expect(
			refused(
				bash("echo x > ~/.claude2/jobs/abc/tmp/a.md", { home: "/home/u" }),
			),
		).toContain("lands at /home/u/.claude2/jobs/abc/tmp/a.md");
	});

	it("refuses in a job directory that only the live variable can identify", () => {
		const odd = "/var/opt/harness-scratch/run-91";
		expect(
			refused(bash(`echo hi > ${odd}/tmp/x.out`, { jobDir: odd })),
		).toContain(".claude/tmp/");
	});

	it("refuses the expanded path with CLAUDE_JOB_DIR unset, on the shape alone, offering .claude/tmp/ instead", () => {
		expect(refused(bash(`echo hi > ${JOB_DIR}/tmp/x.out`))).toContain(
			".claude/tmp/",
		);
	});

	it("quotes the target back, and the sanctioned spelling of it", () => {
		const r = refused(bash("echo hi > $CLAUDE_JOB_DIR/tmp/x.out"));
		expect(r).toContain("$CLAUDE_JOB_DIR/tmp/x.out");
		expect(r).toMatch(/sanctioned target: \S*\/\.claude\/tmp\/x\.out/);
	});

	it("names the subfolder a fixture or child-session directory goes in", () => {
		expect(refused(bash("echo hi > $CLAUDE_JOB_DIR/tmp/x.out"))).toContain(
			"`<job dir>/tmp/<name>/<file>`",
		);
	});

	it("refuses a command that also writes a nested job-dir path, naming the unnested path it refuses", () => {
		expect(
			refused(
				bash(
					"echo a > $CLAUDE_JOB_DIR/tmp/fx/a.out; echo b > $CLAUDE_JOB_DIR/tmp/b.out",
				),
			),
		).toContain("$CLAUDE_JOB_DIR/tmp/b.out");
	});

	it("refuses every time in one session", () => {
		for (const f of ["a", "b", "c"])
			refused(bash(`echo hi > $CLAUDE_JOB_DIR/tmp/${f}.out`, { sid: "one" }));
	});
});

describe("a write elsewhere under the job directory", () => {
	it.each([
		["echo hi > $CLAUDE_JOB_DIR/tmp/fx/a.out", "a subfolder of tmp/"],
		[`echo hi > ${JOB_DIR}/tmp/band-3/a.md`, "a subfolder, expanded"],
		["echo hi > $CLAUDE_JOB_DIR/notes.md", "outside tmp/"],
		["echo hi > $CLAUDE_JOB_DIR/tmp", "the tmp folder itself"],
	])("warns on %s — %s, offering .claude/tmp/ instead", (command) => {
		expect(warned(bash(command))).toContain(".claude/tmp/");
	});
});

describe("a write by any spelling the shared reader reads (#1827)", () => {
	const spellings: [string, (t: string) => string][] = [
		["tee", (t) => `gh issue view 1 | tee ${t}`],
		["tee appending", (t) => `gh issue view 1 | tee -a ${t}`],
		["a cp destination", (t) => `cp /tmp/a ${t}`],
		["an mv destination", (t) => `mv /tmp/a ${t}`],
		["an in-place sed", (t) => `sed -i s/a/b/ ${t}`],
		["a heredoc's redirect", (t) => `cat > ${t} <<'EOF'\nbody\nEOF`],
		["a heredoc's redirect after it", (t) => `cat <<'EOF' > ${t}\nbody\nEOF`],
		["tee fed by a heredoc", (t) => `tee ${t} <<'EOF'\nbody\nEOF`],
	];
	const targets = [
		"$CLAUDE_JOB_DIR/tmp/x.out",
		"$CLAUDE_JOB_DIR/tmp/fx/a.out",
		`${JOB_DIR}/notes.md`,
	];
	it.each(
		spellings.flatMap(([name, spell]) =>
			targets.map((t) => [name, t, spell(t)] as const),
		),
	)("judges %s into %s as a redirect there: %s", (_name, target, command) => {
		const redirect = bash(`echo hi > ${target}`, { sid: "redirect" });
		const v = bash(command, { sid: "spelling" });
		expect(redirect).not.toBeNull();
		expect(v?.kind).toBe(redirect?.kind);
		expect(v?.text).toBe(redirect?.text);
	});

	it("refuses a cp into the tmp folder named with a trailing slash, naming the file it lands as", () => {
		const r = refused(bash("cp /tmp/a.md $CLAUDE_JOB_DIR/tmp/"));
		expect(r).toContain("$CLAUDE_JOB_DIR/tmp/a.md");
		expect(r).not.toContain("//");
	});

	it("refuses a cp into the tmp folder by its bare name where that folder exists, naming where it lands (#6827)", () => {
		const job = path.join(dir, "jobs", "abc");
		fs.mkdirSync(path.join(job, "tmp"), { recursive: true });
		expect(
			refused(bash("cp /tmp/a.md $CLAUDE_JOB_DIR/tmp", { jobDir: job })),
		).toContain(`tmp folder — ${job}/tmp/a.md\n`);
	});

	it.each([
		["cp $HOME/a.md $CLAUDE_JOB_DIR/tmp/", "a source behind a variable"],
		['cp "$F" $CLAUDE_JOB_DIR/tmp/', "a source it cannot read at all"],
		["cp /tmp/a /tmp/b $CLAUDE_JOB_DIR/tmp", "two sources, no trailing slash"],
	])("refuses %s — %s", (command) => {
		expect(refused(bash(command))).toContain(".claude/tmp/");
	});

	it("refuses a cp -t into the tmp folder, naming where it lands (#6827)", () => {
		expect(
			refused(bash("cp -t $CLAUDE_JOB_DIR/tmp /tmp/a.md", { jobDir: JOB_DIR })),
		).toContain(`tmp folder — ${JOB_DIR}/tmp/a.md\n`);
	});

	it.each([
		["mv $CLAUDE_JOB_DIR/tmp/x.out .claude/tmp/", "an mv OUT of the job dir"],
		["cp $CLAUDE_JOB_DIR/tasks/x.output .claude/tmp/y", "a cp out of it"],
		["rm $CLAUDE_JOB_DIR/tmp/x.out", "a deletion"],
		["tee .claude/tmp/y < $CLAUDE_JOB_DIR/tasks/x.output", "a tee reading it"],
	])("is silent on %s — %s", (command) => {
		expect(bash(command)).toBeNull();
	});
});

// #5012
describe("a write behind a wrapper or in a `flock -c` string", () => {
	const wrappers: [string, string][] = [
		["timeout 5 ", ""],
		["env ", ""],
		['flock /l -c "true; ', '"'],
		['flock /l -c "true\n', '"'],
	];
	const targets = [
		"$CLAUDE_JOB_DIR/tmp/x.out",
		"$CLAUDE_JOB_DIR/tmp/fx/a.out",
		`${JOB_DIR}/notes.md`,
	];
	it.each(
		wrappers.flatMap(([before, after]) =>
			targets.map((t) => [before, t, after] as const),
		),
	)("judges `%s` tee %s as the bare tee", (before, target, after) => {
		const bare = bash(`tee ${target}`, { sid: "bare" });
		const v = bash(`${before}tee ${target}${after}`, { sid: "wrapped" });
		expect(bare).not.toBeNull();
		expect(v).toEqual(bare);
	});

	it("reads a cp's destination folder where the run's own move puts it", () => {
		const job = path.join(dir, "jobs", "abc");
		fs.mkdirSync(path.join(job, "tmp"), { recursive: true });
		expect(
			refused(
				bash(`flock /l -c "cd ${job} && cp /tmp/a.md tmp"`, { jobDir: job }),
			),
		).toContain(`lands at ${job}/tmp/a.md`);
	});

	it.each([
		`flock /l -c "cd ${JOB_DIR} && tee tmp/x.out"`,
		`env -C ${JOB_DIR} tee tmp/x.out`,
	])(
		"resolves a relative target where the run's own move puts it: %s",
		(command) => {
			expect(refused(bash(command, { jobDir: JOB_DIR }))).toContain(
				`lands at ${JOB_DIR}/tmp/x.out`,
			);
		},
	);

	// #5600
	it.each([JOB_DIR, `${JOB_DIR}/tmp`])(
		"is silent on a relative target behind a directory it cannot read, standing in %s, where `env -C <job>` refuses",
		(cwd) => {
			expect(
				bash(`D=${JOB_DIR} env -C $D tee tmp/x.out`, { jobDir: JOB_DIR, cwd }),
			).toBeNull();
			expect(
				refused(
					bash(`env -C ${JOB_DIR} tee tmp/x.out`, { jobDir: JOB_DIR, cwd }),
				),
			).toContain(`lands at ${JOB_DIR}/tmp/x.out`);
		},
	);

	it("refuses a target that hangs on no directory, behind one it cannot read, naming where it lands (#6827)", () => {
		expect(
			refused(
				bash(`D=${JOB_DIR} env -C $D tee $CLAUDE_JOB_DIR/tmp/x.out`, {
					jobDir: JOB_DIR,
				}),
			),
		).toContain(`tmp folder — ${JOB_DIR}/tmp/x.out\n`);
	});

	it.each([
		"for c in a b; do node x.js > tmp/$c.out; done",
		"node x.js > tmp/$X.out",
		"tee tmp/$X.out",
	])(
		"refuses %s from the job directory, its word unexpanded but its directory known",
		(command) => {
			expect(
				refused(bash(command, { jobDir: JOB_DIR, cwd: JOB_DIR })),
			).toContain(`lands at ${JOB_DIR}/tmp/`);
		},
	);
});

// #5942
describe("an in-place sed run from the job's flat tmp folder", () => {
	const cwd = `${JOB_DIR}/tmp`;

	it.each(["sed -i 's|a|c|'", "sed -i 's/a/b/'", "sed -i -e 's/a/b/'"])(
		"is silent on %s whose file operand lies outside the job's tmp",
		(sed) => {
			expect(
				bash(`${sed} ${dir}/sub/f.js`, { jobDir: JOB_DIR, cwd }),
			).toBeNull();
		},
	);

	it.each(["sed -i 's|a|c|' sub/f.js", "sed -i 's/a/b/' sub/f.js"])(
		"never judges the program of %s, whose operand sits in a subfolder of the job's tmp",
		(command) => {
			const v = bash(command, { jobDir: JOB_DIR, cwd });
			expect(v?.kind).not.toBe("deny");
			expect(v?.text ?? "").not.toMatch(/s\|a\|c\||s\/a\/b/);
		},
	);

	it("still refuses its file operand when that lands flat in the job's tmp", () => {
		expect(
			refused(bash("sed -i 's|a|c|' f.js", { jobDir: JOB_DIR, cwd })),
		).toContain(`lands at ${JOB_DIR}/tmp/f.js`);
	});
});

// #1030
describe("a redirect target resolved as the shell lands it", () => {
	it("refuses a relative target after a leading cd into the job directory, naming where it lands and the .claude/tmp/ path to use", () => {
		const r = refused(
			bash("cd /home/u/.claude3/jobs/abc/tmp && python3 - > li_max.py"),
		);
		expect(r).toContain(".claude/tmp/li_max.py");
		expect(r).toContain("lands at /home/u/.claude3/jobs/abc/tmp/li_max.py");
	});

	// #5105
	it.each([
		"cd $CLAUDE_JOB_DIR && cd /nonexistent; tee tmp/x.out",
		"cd $CLAUDE_JOB_DIR && cd /nonexistent; echo hi > tmp/x.out",
	])(
		"refuses %s, where the later cd may not have moved off the job directory, naming where the write lands",
		(command) => {
			expect(refused(bash(command, { jobDir: JOB_DIR }))).toContain(
				`lands at ${JOB_DIR}/tmp/x.out`,
			);
		},
	);

	it("warns on a subfolder target where the later cd may not have moved off the job directory", () => {
		expect(
			warned(
				bash("cd $CLAUDE_JOB_DIR && cd /nonexistent; tee tmp/fx/x.out", {
					jobDir: JOB_DIR,
				}),
			),
		).toContain(`lands at ${JOB_DIR}/tmp/fx/x.out`);
	});

	it("is silent where the write runs only once the later cd has moved", () => {
		expect(
			bash("cd $CLAUDE_JOB_DIR && cd /nonexistent && tee tmp/x.out", {
				jobDir: JOB_DIR,
			}),
		).toBeNull();
	});

	it("refuses after a cd through the variable, against the live variable, naming where the write lands", () => {
		expect(
			refused(
				bash("cd $CLAUDE_JOB_DIR/tmp; echo hi > x.out", { jobDir: JOB_DIR }),
			),
		).toContain(`lands at ${JOB_DIR}/tmp/x.out`);
	});

	it.each([
		["T=$CLAUDE_JOB_DIR/tmp; cat > $T/prof.js", "the bare variable"],
		[
			`T=$CLAUDE_JOB_DIR/tmp; cat > ${dollarBrace("T")}/prof.js`,
			"a braced expansion",
		],
		['T="$CLAUDE_JOB_DIR/tmp" && cat > "$T/prof.js"', "both quoted"],
	])(
		"refuses a variable the command assigned — %s, %s, naming where the write lands",
		(command) => {
			expect(refused(bash(command, { jobDir: JOB_DIR }))).toContain(
				`lands at ${JOB_DIR}/tmp/prof.js`,
			);
		},
	);

	it.each([
		"T=$CLAUDE_JOB_DIR/tmp; cat > $T/prof.js",
		"cd $CLAUDE_JOB_DIR/tmp && cat > prof.js",
	])(
		"refuses %s with CLAUDE_JOB_DIR unset in the hook, naming where the write lands",
		(command) => {
			expect(refused(bash(command))).toContain(
				"lands at $CLAUDE_JOB_DIR/tmp/prof.js",
			);
		},
	);

	it("refuses an assigned literal path with CLAUDE_JOB_DIR unset, on the shape, naming where the write lands", () => {
		expect(refused(bash(`T=${JOB_DIR}/tmp; cat > $T/prof.js`))).toContain(
			`lands at ${JOB_DIR}/tmp/prof.js`,
		);
	});

	it("warns on a relative target in a subfolder after a cd, naming where the write lands", () => {
		expect(warned(bash(`cd ${JOB_DIR}/tmp/fx && echo x > a.txt`))).toContain(
			`lands at ${JOB_DIR}/tmp/fx/a.txt`,
		);
	});

	it("is silent on a relative redirect after a cd into the sanctioned directory", () => {
		expect(bash("cd .claude/tmp && echo x > a.txt")).toBeNull();
	});

	it("is silent once a later cd has left the job directory", () => {
		expect(
			bash(
				`cd ${JOB_DIR}/tmp && cat x.output > /dev/null; cd /repo && echo x > a.txt`,
			),
		).toBeNull();
	});

	it("is silent reading in the job directory and writing out of it", () => {
		expect(
			bash(`cd ${JOB_DIR}/tasks && cat x.output > /repo/.claude/tmp/y.txt`),
		).toBeNull();
	});

	it("is silent on a job-dir variable passed to a script, not redirected into", () => {
		expect(
			bash('T=$CLAUDE_JOB_DIR/tmp; bash scripts/bg-run.sh run x "$T"', {
				jobDir: JOB_DIR,
			}),
		).toBeNull();
	});

	it("is silent after a pushd, which it does not follow", () => {
		expect(bash(`pushd ${JOB_DIR}/tmp && echo x > a.txt`)).toBeNull();
	});
});

describe("a Write, Edit or NotebookEdit into the job directory", () => {
	it("refuses a Write of a flat tmp/ file, naming the sanctioned path", () => {
		expect(
			refused(run({ tool: "Write", filePath: `${JOB_DIR}/tmp/note.md` })),
		).toContain("Same write, sanctioned path: ");
	});

	it("refuses an Edit of one, saying to move it first", () => {
		expect(
			refused(run({ tool: "Edit", filePath: `${JOB_DIR}/tmp/note.md` })),
		).toMatch(/Move it to \S*\/\.claude\/tmp\/note\.md, then edit it there/);
	});

	it.each([`${JOB_DIR}/tmp/./note.md`, `${JOB_DIR}//tmp/note.md`])(
		"refuses a Write of %s, folded as the Bash limb folds it",
		(filePath) => {
			refused(run({ tool: "Write", filePath }));
		},
	);

	it("refuses on NotebookEdit's own field name", () => {
		expect(
			refused(
				run({ tool: "NotebookEdit", notebookPath: `${JOB_DIR}/tmp/n.ipynb` }),
			),
		).toContain(".claude/tmp/");
	});

	it("warns on a Write into a subfolder of tmp/, offering .claude/tmp/ instead", () => {
		expect(
			warned(run({ tool: "Write", filePath: `${JOB_DIR}/tmp/fx/note.md` })),
		).toContain(".claude/tmp/");
	});
});

describe("what it leaves alone", () => {
	it("is silent on the sanctioned spelling", () => {
		expect(bash("echo hi > .claude/tmp/x.out")).toBeNull();
	});

	it("is silent on a READ of the job directory", () => {
		expect(bash("cat $CLAUDE_JOB_DIR/tasks/x.output")).toBeNull();
	});

	it("is silent on a descriptor duplication", () => {
		expect(bash("node x.js > .claude/tmp/x.out 2>&1")).toBeNull();
	});

	it("is silent inside a conditional, where `>` compares strings", () => {
		expect(bash('[[ "$a" > $CLAUDE_JOB_DIR ]] && echo yes')).toBeNull();
	});

	it("is silent on an ordinary jobs/ directory in a project", () => {
		expect(bash("echo hi > /home/someone/work/jobs/42/tmp/x.out")).toBeNull();
	});

	it("is silent on a Write to a sanctioned path", () => {
		expect(
			run({ tool: "Write", filePath: "/home/someone/repo/.claude/tmp/n.md" }),
		).toBeNull();
	});

	it.each([
		["Write", { tool: "Write", filePath: `${JOB_DIR}/tmp/wt/.claude/tmp/x` }],
		[
			"Bash",
			{
				tool: "Bash",
				command: "echo hi > $CLAUDE_JOB_DIR/tmp/wt/.claude/tmp/x",
			},
		],
		[
			"a cd into the worktree",
			{
				tool: "Bash",
				command: `cd ${JOB_DIR}/tmp/wt && echo hi > .claude/tmp/x`,
			},
		],
	])(
		"is silent on a job-dir worktree's own .claude/tmp/ — %s (#3178)",
		(_, p) => {
			expect(run(p)).toBeNull();
		},
	);

	it.each([
		[`${JOB_DIR}/.claude/tmp/x`, "the job directory's root"],
		[`${JOB_DIR}/tmp/.claude/tmp/x`, "the job's own tmp/"],
		[`${JOB_DIR}/tasks/.claude/tmp/x`, "the harness's tasks/"],
	])(
		"still warns on a .claude/tmp/ in %s, which is no checkout (#3178)",
		(filePath) => {
			expect(warned(run({ tool: "Write", filePath }))).toContain(
				".claude/tmp/",
			);
		},
	);

	it("still refuses a climb out of a worktree's .claude/tmp/ into the job's tmp/ (#3178)", () => {
		refused(
			run({
				tool: "Write",
				filePath: "$CLAUDE_JOB_DIR/tmp/wt/.claude/tmp/../../../x",
			}),
		);
	});
});

describe("the warn's per-session bound", () => {
	const nested = "echo hi > $CLAUDE_JOB_DIR/tmp/fx/a.out";

	it("warns once, offering .claude/tmp/, and then goes silent for that session", () => {
		expect(warned(bash(nested, { sid: "one" }))).toContain(".claude/tmp/");
		expect(bash(nested, { sid: "one" })).toBeNull();
	});

	it("warns again in a different session", () => {
		warned(bash(nested, { sid: "one" }));
		warned(bash(nested, { sid: "two" }));
	});

	it("is not spent by a refusal", () => {
		refused(bash("echo hi > $CLAUDE_JOB_DIR/tmp/a.out", { sid: "one" }));
		warned(bash(nested, { sid: "one" }));
	});

	it("does not silence a refusal once spent", () => {
		warned(bash(nested, { sid: "one" }));
		refused(bash("echo hi > $CLAUDE_JOB_DIR/tmp/a.out", { sid: "one" }));
	});
});

describe("the rule text it splices", () => {
	it.each([
		["refusal", "echo hi > $CLAUDE_JOB_DIR/tmp/x.out"],
		["warning", "echo hi > $CLAUDE_JOB_DIR/tmp/fx/x.out"],
	])(
		"the %s carries the override, the gh trap and the script exemption",
		(_, command) => {
			const w = bash(command)?.text ?? "";
			expect(w).toContain("OVERRIDES THE BACKGROUND-JOB PREAMBLE");
			expect(w).toContain("not `gh`'s fault");
			expect(w).toContain("scripts/bg-run.sh");
		},
	);
});

describe("the cases a mutant must not survive (#2789)", () => {
	it("refuses a redirect standing alone, with no command before it", () => {
		expect(refused(bash("> $CLAUDE_JOB_DIR/tmp/x.out"))).toContain(
			".claude/tmp/x.out",
		);
	});

	it("quotes a literal target once, with no lands-at gloss", () => {
		const text = refused(bash(`echo hi > ${JOB_DIR}/tmp/x.out`));
		expect(text).toContain(`— ${JOB_DIR}/tmp/x.out\n`);
		expect(text).not.toContain("(lands at");
	});

	it("names the first of two deeper strays", () => {
		const text = warned(
			bash(
				"echo a > $CLAUDE_JOB_DIR/tmp/fx/a.out; echo b > $CLAUDE_JOB_DIR/tmp/fx/b.out",
			),
		);
		expect(text).toContain("fx/a.out");
		expect(text).not.toContain("fx/b.out");
	});

	it("still refuses, pointing at the fragment, where the rule cannot be read", () => {
		const out = decide(
			`${JOB_DIR}/tmp/x.out`,
			fakeKitContext({
				...fakeTreePorts({}),
				tool: "Write",
				env: {},
				exists: () => false,
				isFile: () => false,
				session: "s-fake",
				fallbackCwd: "/",
				root: dir,
				tree: () => {
					throw new TreeUnresolved("/");
				},
				ruleText: () => {
					throw new Error("unreadable");
				},
			}),
		);
		expect(denyOf(out)).toContain(
			"the rule could not be read from docs/agents/rules/job-dir-scratch.txt",
		);
	});
});

describe("the root it names", () => {
	it("offers .claude/tmp/ under the host root where the hook's directory lies in no repository", () => {
		const elsewhere = fs.mkdtempSync(path.join(dir, "cwd-"));
		const { output } = runCore(
			"guard-job-dir-scratch",
			{
				session_id: "root",
				tool_name: "Bash",
				tool_input: { command: "echo hi > $CLAUDE_JOB_DIR/tmp/x.out" },
			},
			{ root: dir, cwd: elsewhere },
		);
		expect(output?.permissionDecisionReason).toContain(
			`sanctioned target: ${dir}/.claude/tmp/x.out`,
		);
	});
});

describe("a refusal for a session in its own worktree (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	const named = (worktree?: string) =>
		runCore(
			"guard-job-dir-scratch",
			buildToolCall("Bash", { command: "echo hi > $CLAUDE_JOB_DIR/tmp/x.out" }),
			{ root: at.main, worktree, env: { CLAUDE_JOB_DIR: JOB_DIR } },
		).output?.permissionDecisionReason;

	it("offers the worktree's own .claude/tmp/", () => {
		expect(named(at.worktree)).toContain(
			`sanctioned target: ${at.worktree}/.claude/tmp/x.out`,
		);
	});

	it("offers the main checkout's to a session there", () => {
		expect(named()).toContain(
			`sanctioned target: ${at.main}/.claude/tmp/x.out`,
		);
	});

	it("offers the worktree's own .claude/tmp/, as the root it names offers the host root's, where the hook's directory lies in no repository (#6610)", () => {
		const elsewhere = fs.mkdtempSync(path.join(dir, "cwd-"));
		const { output } = runCore(
			"guard-job-dir-scratch",
			buildToolCall(
				"Bash",
				{ command: "echo hi > $CLAUDE_JOB_DIR/tmp/x.out" },
				{ cwd: elsewhere },
			),
			{
				root: at.main,
				worktree: at.worktree,
				env: { CLAUDE_JOB_DIR: JOB_DIR, CLAUDE_PROJECT_DIR: `${at.worktree}/` },
			},
		);
		expect(output?.permissionDecisionReason).toContain(
			`sanctioned target: ${at.worktree}/.claude/tmp/x.out`,
		);
	});

	it("bounds its warning by the host root's latch, not the worktree's (#4274)", () => {
		const warnedAs = (sid: string, seededIn: string) => {
			const latch = latchPath(seededIn, "warn.job-dir-scratch", {
				agent: "main",
				sid,
			});
			fs.mkdirSync(path.dirname(latch), { recursive: true });
			fs.writeFileSync(latch, "");
			return runCore(
				"guard-job-dir-scratch",
				buildToolCall(
					"Bash",
					{ command: "echo hi > $CLAUDE_JOB_DIR/tmp/fx/a.out" },
					{ session_id: sid },
				),
				{
					root: at.main,
					worktree: at.worktree,
					env: { CLAUDE_JOB_DIR: JOB_DIR },
				},
			).output?.additionalContext;
		};
		expect(warnedAs("in-worktree", at.worktree)).toContain("Warn only");
		expect(warnedAs("in-main", at.main)).toBeUndefined();
	});
});
