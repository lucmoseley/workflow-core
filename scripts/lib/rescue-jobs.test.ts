// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { list, snapshot, stop } from "./rescue-jobs.js";
import { createRescuePorts } from "./rescue-ports-fake.ts";
import {
	MODEL_LIMIT_LINE,
	SESSION_LIMIT_LINE,
	WEEKLY_LIMIT_LINE,
} from "./rescue-testkit.ts";
import { runInProcessAsync } from "./run-in-process.js";
import { buildBashCall } from "./transcript-testkit.ts";

const ports = () => createRescuePorts(join(tmpdir(), "no-proc")).ports;

const made: string[] = [];

afterEach(() => {
	for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	made.push(dir);
	return dir;
}

function line(obj: unknown): string {
	return JSON.stringify(obj);
}

function buildAssistant(content: unknown[]) {
	return { type: "assistant", message: { content } };
}

const said = (text: string) => line(buildAssistant([{ type: "text", text }]));
const called = (name: string, input: Record<string, unknown>) =>
	line(buildAssistant([{ type: "tool_use", name, input }]));
const bash = (command: string) => line(buildBashCall(command));

function configDirOf(jobs: Record<string, unknown>): string {
	const dir = tempDir("rescue-cfg-");
	mkdirSync(join(dir, "jobs"), { recursive: true });
	for (const [short, state] of Object.entries(jobs)) {
		mkdirSync(join(dir, "jobs", short), { recursive: true });
		writeFileSync(
			join(dir, "jobs", short, "state.json"),
			typeof state === "string" ? state : JSON.stringify(state),
		);
	}
	return dir;
}

interface Snapshot {
	short: string;
	model: string;
	deathPoint: string;
	artefactsSurvived: string[];
	commitsAttempted: string[];
	commitsLanded: string[] | null;
}

async function snapshotOf(
	lines: string[],
	state: Record<string, unknown> = {},
) {
	const work = tempDir("rescue-test-");
	const transcript = join(work, "t.jsonl");
	writeFileSync(transcript, `${lines.join("\n")}\n`);
	const cfg = configDirOf({
		aaaa1111: { state: "blocked", linkScanPath: transcript, ...state },
	});
	const out = join(work, "out");
	const res = await snapshot(
		{ _: ["snapshot"], from: cfg, out, ids: "aaaa1111" },
		ports(),
	);
	expect(res.status, res.stderr).toBe(0);
	const [entry] = JSON.parse(readFileSync(join(out, "index.json"), "utf8"));
	return {
		res,
		narration: readFileSync(join(out, "aaaa1111.narration.txt"), "utf8"),
		entry: entry as Snapshot,
		transcript,
	};
}

describe("the narration snapshot writes", () => {
	it("keeps assistant prose and drops the tool results that dwarf it", async () => {
		const { narration } = await snapshotOf([
			said("Claiming and editing."),
			line({
				type: "user",
				message: {
					content: [{ type: "tool_result", content: "x".repeat(50_000) }],
				},
			}),
		]);
		expect(narration).toBe("A: Claiming and editing.");
	});

	it("signs a Bash call with its command, flattened to one line", async () => {
		expect(
			(await snapshotOf([bash("npm run test\n--changed")])).narration,
		).toBe("  [Bash] npm run test --changed");
	});

	it("signs a file-touching call with its path, not its content", async () => {
		const { narration } = await snapshotOf([
			called("Write", {
				file_path: "scripts/x.js",
				content: "secret".repeat(999),
			}),
		]);
		expect(narration).toBe("  [Write] scripts/x.js");
	});

	it("keeps a real user turn but drops an injected system-reminder", async () => {
		const { narration } = await snapshotOf([
			line({ type: "user", message: { content: "Accept recommendation" } }),
			line({
				type: "user",
				message: { content: "<system-reminder>noise</system-reminder>" },
			}),
		]);
		expect(narration).toBe("USER: Accept recommendation");
	});

	it("marks text over its limit with both counts and names the transcript once, leaving text at the limit bare (#8500)", async () => {
		const typed = (content: string) =>
			line({ type: "user", message: { content } });
		const { narration, transcript } = await snapshotOf([
			typed("u".repeat(600)),
			typed("u".repeat(601)),
			bash("b".repeat(140)),
			bash("b".repeat(141)),
			called("Grep", { pattern: "g".repeat(86) }),
			called("Grep", { pattern: "g".repeat(87) }),
		]);
		expect(narration.split("\n")).toEqual([
			`[The full text of each cut line below is in ${transcript}]`,
			`USER: ${"u".repeat(600)}`,
			`USER: ${"u".repeat(600)}… [600 of 601 characters shown]`,
			`  [Bash] ${"b".repeat(140)}`,
			`  [Bash] ${"b".repeat(140)}… [140 of 141 characters shown]`,
			`  [Grep] {"pattern":"${"g".repeat(86)}"}`,
			`  [Grep] {"pattern":"${"g".repeat(87)}"… [100 of 101 characters shown]`,
		]);
	});

	it("preserves the order prose and calls actually happened in", async () => {
		const { narration } = await snapshotOf([
			line(
				buildAssistant([
					{ type: "text", text: "First." },
					{ type: "tool_use", name: "Bash", input: { command: "a" } },
				]),
			),
			said("Second."),
		]);
		expect(narration.split("\n")).toEqual([
			"A: First.",
			"  [Bash] a",
			"A: Second.",
		]);
	});

	it("skips a malformed line rather than throwing", async () => {
		expect((await snapshotOf(["{not json", said("Survived.")])).narration).toBe(
			"A: Survived.",
		);
	});
});

describe("where snapshot says a session died", () => {
	it("drops the rate-limit spam that ends every stuck session, a model limit's included (#2380)", async () => {
		const { entry, res } = await snapshotOf([
			said("Now the guard tests."),
			said(SESSION_LIMIT_LINE),
			said(WEEKLY_LIMIT_LINE),
			said(MODEL_LIMIT_LINE),
		]);
		expect(entry.deathPoint).toBe("A: Now the guard tests.");
		expect(res.stdout).toContain("═══ aaaa1111");
	});

	it("keeps every line of a closing message, a question on its last one included (#8660)", async () => {
		const { entry, res } = await snapshotOf([
			said("Both routes work.\n\nWhich one do you want?"),
			said(SESSION_LIMIT_LINE),
		]);
		expect(entry.deathPoint).toBe(
			"A: Both routes work.\n\nWhich one do you want?",
		);
		expect(res.stdout).toContain("Which one do you want?");
	});

	it("ignores tool-call signatures", async () => {
		const { entry } = await snapshotOf([
			said("Committing."),
			bash("git commit -m x"),
		]);
		expect(entry.deathPoint).toBe("A: Committing.");
	});
});

async function listOf(jobs: Record<string, unknown>, extra = {}) {
	const cfg = configDirOf(jobs);
	const res = await list({ _: ["list"], from: cfg, ...extra }, ports());
	expect(res.status, res.stderr).toBe(0);
	return res.stdout;
}

it("lists a job's name whole and marks a detail over its limit (#8500)", async () => {
	const name = "n".repeat(90);
	const detail = "d".repeat(91);
	const listed = await listOf({
		aaaaaaaa: { state: "blocked", name, detail },
	});
	expect(listed).toContain(`      ${name}\n`);
	expect(listed).toContain(
		`detail: ${"d".repeat(90)}… [90 of 91 characters shown] in full in `,
	);
});

const modelListed = async (respawnFlags: string[]) =>
	/model (\S+)/.exec(
		await listOf({ aaaaaaaa: { state: "blocked", respawnFlags } }),
	)?.[1];

it("cuts a detail before an emoji it would split, naming the file that holds it whole (#8660)", async () => {
	const detail = `${"d".repeat(89)}\u{1F600} tail`;
	const listed = await listOf({ aaaaaaaa: { state: "blocked", detail } });
	expect(listed).toMatch(
		new RegExp(
			`detail: ${"d".repeat(89)}… \\[89 of ${detail.length} characters shown\\] in full in \\S+state\\.json\n`,
		),
	);
});

describe("the model list reads off respawnFlags", () => {
	it("reads the model by flag name, not by position", async () => {
		expect(await modelListed(["--model", "opus[1m]", "--name", "x"])).toBe(
			"opus[1m]",
		);
	});

	it("answers unknown rather than guessing when no --model is present", async () => {
		expect(await modelListed(["--name", "claude"])).toBe("?");
		expect(await modelListed(["--model"])).toBe("?");
	});
});

describe("the jobs list reads", () => {
	it("counts an unparseable state file rather than swallowing it", async () => {
		const out = await listOf({
			aaaaaaaa: { state: "blocked", updatedAt: "2026-09-02T10:00:00Z" },
			bbbbbbbb: "{not json",
		});
		expect(out).toContain("1 job(s) in");
		expect(out).toContain("1 state file(s) would not parse");
	});

	it("counts a state file that is not an object as one that would not parse", async () => {
		const out = await listOf({
			aaaaaaaa: { state: "blocked", updatedAt: "2026-09-02T10:00:00Z" },
			bbbbbbbb: "null",
		});
		expect(out).toContain("1 job(s) in");
		expect(out).toContain("1 state file(s) would not parse");
	});

	it("skips a job directory holding no state file, as a leftover tmp/ is not a job (#1146)", async () => {
		const cfg = configDirOf({
			aaaaaaaa: { state: "blocked", updatedAt: "2026-09-02T10:00:00Z" },
		});
		mkdirSync(join(cfg, "jobs", "cccccccc", "tmp"), { recursive: true });
		const res = await list({ _: ["list"], from: cfg }, ports());
		expect(res.stdout).toContain("1 job(s) in");
		expect(res.stdout).not.toContain("would not parse");
	});

	it("expands ~ with $HOME unset, as an env -i invocation leaves it", async () => {
		const absent = `rescue-no-such-${process.pid}`;
		const r = await runInProcessAsync(
			resolve(__dirname, "../rescue-sessions.js"),
			["list", "--from", `~/${absent}`],
			{ env: { PATH: process.env.PATH } },
		);
		expect(r.stderr).toContain(
			`${join(userInfo().homedir, absent)} has no jobs/ directory`,
		);
		expect(r.status).toBe(1);
	});

	it("sorts newest first", async () => {
		const out = await listOf({
			older: { state: "blocked", updatedAt: "2026-09-01T00:00:00Z" },
			newer: { state: "blocked", updatedAt: "2026-09-02T00:00:00Z" },
		});
		expect(out.indexOf("newer")).toBeLessThan(out.indexOf("older"));
	});
});

describe("the artefacts snapshot says survived", () => {
	let dir: string;
	beforeEach(() => {
		dir = tempDir("rescue-artefacts-");
	});

	it("keeps only the paths that still exist, resolved against the job's cwd", async () => {
		writeFileSync(join(dir, "kept.txt"), "x");
		const { entry, res } = await snapshotOf(
			[
				said("Writing."),
				called("Write", { file_path: "kept.txt" }),
				called("Edit", { file_path: "gone.txt" }),
			],
			{ cwd: dir },
		);
		expect(entry.artefactsSurvived).toEqual(["kept.txt"]);
		expect(res.stdout).toContain("artefacts survived: kept.txt");
	});

	it("resolves an absolute path directly, ignoring cwd", async () => {
		const abs = join(dir, "kept.txt");
		writeFileSync(abs, "x");
		const { entry } = await snapshotOf([called("Write", { file_path: abs })], {
			cwd: "/nonexistent",
		});
		expect(entry.artefactsSurvived).toEqual([abs]);
	});

	it("ignores every tool call that is not a Write or an Edit", async () => {
		writeFileSync(join(dir, "kept.txt"), "x");
		const { entry } = await snapshotOf(
			[called("Read", { file_path: "kept.txt" }), bash("git status")],
			{ cwd: dir },
		);
		expect(entry.artefactsSurvived).toEqual([]);
	});

	it("never resolves a relative path against its own process cwd when the job has none", async () => {
		const { entry } = await snapshotOf([
			called("Write", { file_path: "package.json" }),
		]);
		expect(entry.artefactsSurvived).toEqual([]);
	});
});

describe("the commits snapshot says were attempted and landed", () => {
	let repo: string;
	const configured = defineTemplate(identityRepoTemplate);
	beforeEach(() => {
		repo = configured.instantiate(tempDir("rescue-git-"));
	});

	const commit = (msg: string) =>
		execFileSync("git", ["commit", "--allow-empty", "-m", msg], { cwd: repo });

	const landed = (calls: string[], cwd = repo) =>
		snapshotOf(calls.map(bash), {
			cwd,
			updatedAt: new Date().toISOString(),
		});

	it("lists the session's own git commit calls, ignoring every other line", async () => {
		const { entry } = await snapshotOf([
			said("Committing."),
			bash("git commit -m x -- scripts/y.js"),
			bash("npm run test"),
			said("Done."),
		]);
		expect(entry.commitsAttempted).toEqual(["git commit -m x -- scripts/y.js"]);
	});

	it("lists commit-paths.js calls by repo or plugin-cache path behind a prefix (#1714)", async () => {
		const cached = `node /home/u/.claude2/plugins/cache/workflow-core/workflow-core/1.0.0/scripts/commit-paths.js -m "fix b" -- b.js`;
		const { entry } = await snapshotOf([
			bash('node scripts/commit-paths.js -m "fix a" -- a.js'),
			bash(
				`timeout 900 bash -c 'while [ -e .git/index.lock ]; do sleep 1; done'; ${cached}`,
			),
			bash("cd /repo && git commit -m c -- c.js"),
			bash("cat scripts/commit-paths.js"),
			bash("grep -n 'node scripts/commit-paths.js -m' CLAUDE.md"),
		]);
		expect(entry.commitsAttempted).toEqual([
			'node scripts/commit-paths.js -m "fix a" -- a.js',
			cached,
			"git commit -m c -- c.js",
		]);
	});

	it("does not count a commit-paths.js --tree pin as an attempt (#2383)", async () => {
		const { entry } = await snapshotOf([
			bash("t=$(node scripts/commit-paths.js --tree -- a.js) && git diff $t"),
		]);
		expect(entry.commitsAttempted).toEqual([]);
	});

	it("does not count a commit-paths.js call it would refuse for its message (#2383)", async () => {
		const { entry } = await snapshotOf([
			bash("node scripts/commit-paths.js -m a -m b -- a.js"),
			bash("node scripts/commit-paths.js -- a.js"),
		]);
		expect(entry.commitsAttempted).toEqual([]);
	});

	it("does not count a commit-paths.js --help call as an attempt (#2383)", async () => {
		const { entry } = await snapshotOf([
			bash("node scripts/commit-paths.js --help"),
		]);
		expect(entry.commitsAttempted).toEqual([]);
	});

	it.each([
		[
			"an env assignment",
			'WFC_ALLOW_RETRO_EDIT=1 git commit -m "env subject" -- a.js',
			"env subject",
		],
		[
			"NODE_OPTIONS",
			'NODE_OPTIONS=--max-old-space-size=2048 node scripts/commit-paths.js -m "node opts subject" -- a.js',
			"node opts subject",
		],
		[
			"timeout",
			'timeout 900 node scripts/commit-paths.js -m "timeout subject" -- a.js',
			"timeout subject",
		],
		["git -C", 'git -C . commit -m "dash C subject" -- a.js', "dash C subject"],
		[
			"a shell-quoted plugin path",
			`node '/home/u/my plugins/workflow-core/scripts/commit-paths.js' -m "quoted path subject" -- a.js`,
			"quoted path subject",
		],
	])(
		"counts a commit behind %s, with its message (#2383)",
		async (_, call, subject) => {
			commit(subject);
			const { entry } = await landed([call]);
			expect(entry.commitsAttempted).toEqual([call]);
			expect(entry.commitsLanded).toEqual([
				expect.stringMatching(new RegExp(` ${subject}$`)),
			]);
		},
	);

	it("counts each commit of a command, a message-less one with no subject, and no merge (#2383)", async () => {
		commit("first of two");
		const { entry } = await landed([
			'git commit -m "first of two" -- a.js && git commit -m "second" -- b.js',
			'git commit --amend --no-edit && git merge -m "merge subject" x',
		]);
		expect(entry.commitsAttempted).toEqual([
			'git commit -m "first of two" -- a.js',
			'git commit -m "second" -- b.js',
			"git commit --amend --no-edit",
		]);
		expect(entry.commitsLanded).toEqual([
			expect.stringMatching(/ first of two$/),
		]);
	});

	it("matches a commit-paths.js message longer than the narration keeps (#1714)", async () => {
		const subject = `Make the rescue snapshot see commits made through commit-paths.js, ${"so nothing is missed ".repeat(4).trim()}`;
		commit(subject);
		const { entry } = await landed([
			`node scripts/commit-paths.js -m "${subject}" -- scripts/rescue-sessions.js`,
		]);
		expect(entry.commitsLanded).toEqual([expect.stringContaining(subject)]);
	});

	it("matches the subject of a message given by -F file or heredoc (#1714)", async () => {
		writeFileSync(join(repo, "msg.txt"), "subject from a file\n\nbody\n");
		commit("subject from a file");
		commit("subject from a heredoc");
		const { entry } = await landed([
			"node scripts/commit-paths.js -F msg.txt -- a.js",
			`node scripts/commit-paths.js -m "$(cat <<'EOF'\nsubject from a heredoc\n\nbody\nEOF\n)" -- b.js`,
		]);
		expect(entry.commitsLanded).toHaveLength(2);
	});

	it("matches a message carrying an apostrophe whole (#1714)", async () => {
		commit("the session's own fix");
		commit("the session");
		const { entry } = await landed([
			`node scripts/commit-paths.js -m "the session's own fix" -- a.js`,
		]);
		expect(entry.commitsLanded).toEqual([
			expect.stringContaining("the session's own fix"),
		]);
	});

	it("matches a commit whose quoted -m message it finds in the log", async () => {
		commit("landed the fix");
		const { entry, res } = await landed([
			'git commit -m "landed the fix" -- a.js',
		]);
		expect(entry.commitsLanded).toHaveLength(1);
		expect(entry.commitsLanded?.[0]).toContain("landed the fix");
		expect(res.stdout).toContain("commits landed (matched against");
	});

	it("does not credit a neighbour's Revert of the message, or a longer subject holding it (#2373)", async () => {
		commit('Revert "landed the fix"');
		commit("Follow up on landed the fix");
		commit("landed the fix, and more");
		commit("landed the fix");
		const { entry } = await landed(['git commit -m "landed the fix" -- a.js']);
		expect(entry.commitsLanded).toEqual([
			expect.stringMatching(/^\w+ landed the fix$/),
		]);
	});

	it("reads a message's shell quoting and escapes as bash does (#2373)", async () => {
		commit("the session's fix");
		commit('Read "x" now');
		commit("Use `foo` for $5");
		const { entry } = await landed([
			"git commit -m 'the session'\\''s fix' -- a.js",
			'git commit -m "Read \\"x\\" now" -- a.js',
			'git commit -m "Use \\`foo\\` for \\$5" -- a.js',
		]);
		expect(entry.commitsLanded).toHaveLength(3);
	});

	it("reads a heredoc closed on its terminator's own line, and a <<- heredoc's tabs (#2373)", async () => {
		commit("same line term");
		commit("tabbed subj tabbed two");
		commit("  spaced subj");
		const { entry } = await landed([
			`git commit -m "$(cat <<'EOF'\nsame line term\nEOF)" -- a.js`,
			`git commit -m "$(cat <<-'EOF'\n\ttabbed subj\n\ttabbed two\n\tEOF\n)" -- a.js`,
			`git commit -m "  spaced subj" -- a.js`,
		]);
		expect(entry.commitsLanded).toHaveLength(3);
	});

	it("matches a first paragraph spanning lines as git's one-line subject (#2373)", async () => {
		commit("first line\nsecond line\n\nbody");
		const { entry } = await landed([
			`git commit -m "$(cat <<'EOF'\nfirst line\nsecond line\n\nbody\nEOF\n)" -- a.js`,
		]);
		expect(entry.commitsLanded).toEqual([
			expect.stringMatching(/ first line second line$/),
		]);
	});

	it("matches a message under six characters on its exact subject (#2373)", async () => {
		commit("fix x");
		commit("fix xy");
		const { entry } = await landed(['git commit -m "fix x" -- a.js']);
		expect(entry.commitsLanded).toEqual([expect.stringMatching(/ fix x$/)]);
	});

	it("reads a heredoc message whose terminator line is missing (#2373)", async () => {
		commit("no terminator");
		const { entry } = await landed([
			`git commit -m "$(cat <<'EOF'\nno terminator\n\nbody`,
		]);
		expect(entry.commitsLanded).toHaveLength(1);
	});

	it("matches a bare -m message", async () => {
		commit("fix-the-thing");
		const { entry } = await landed(["git commit -m fix-the-thing -- a.js"]);
		expect(entry.commitsLanded?.[0]).toContain("fix-the-thing");
	});

	it("matches nothing for an attempt with no -m to read", async () => {
		commit("whatever it was");
		expect((await landed(["git commit --amend"])).entry.commitsLanded).toEqual(
			[],
		);
	});

	it("does not attribute a neighbour's commit this job never attempted", async () => {
		commit("a neighbour's unrelated commit");
		const { entry } = await landed(['git commit -m "landed the fix" -- a.js']);
		expect(entry.commitsLanded).toEqual([]);
	});

	it("answers empty, not unreadable, where nothing was attempted to match", async () => {
		commit("whatever");
		const { entry, res } = await landed(["npm run lint"]);
		expect(entry.commitsLanded).toEqual([]);
		expect(res.stdout).not.toContain("commits landed");
	});

	it("says unreadable rather than throwing where the job's dir is gone", async () => {
		const { entry, res } = await landed(
			['git commit -m "landed the fix" -- a.js'],
			join(repo, "gone"),
		);
		expect(entry.commitsLanded).toBeNull();
		expect(res.stdout).toContain("commits landed: unreadable");
	});
});

describe("refusing a command line", () => {
	it.each([
		["a snapshot with no --out", "snapshot", {}, "snapshot needs --out <dir>"],
		["a stop with no --ids", "stop", {}, "stop needs --ids"],
		[
			"a flag passed as an id",
			"stop",
			{ ids: "a,--force" },
			"--ids takes job ids",
		],
	] as const)(
		"refuses %s with exit 2 and the usage",
		async (_, verb, extra, says) => {
			const cfg = configDirOf({});
			const run = verb === "snapshot" ? snapshot : stop;
			const res = await run({ _: [verb], from: cfg, ...extra }, ports());
			expect(res.status).toBe(2);
			expect(res.stderr).toContain(says);
			expect(res.stderr).toContain(`usage: rescue-sessions.js ${verb}`);
		},
	);

	it("refuses a --from-less call with no $CLAUDE_CONFIG_DIR with exit 2 and the usage", async () => {
		const p = ports();
		const res = await list({ _: ["list"] }, { ...p, env: {} });
		expect(res.status).toBe(2);
		expect(res.stderr).toContain("--from needs a config dir");
		expect(res.stderr).toContain("usage: rescue-sessions.js list");
	});

	it("fails a snapshot with nothing to take with exit 1", async () => {
		const cfg = configDirOf({});
		const out = tempDir("rescue-out-");
		const res = await snapshot({ _: ["snapshot"], from: cfg, out }, ports());
		expect(res.status).toBe(1);
		expect(res.stderr).toContain("nothing to snapshot");
	});
});
