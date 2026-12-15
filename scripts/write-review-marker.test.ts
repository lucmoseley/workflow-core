// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	buildAgentsBranch,
	buildJobRow,
	type Row,
} from "./lib/agents-stop-fake.ts";
import { ignoreFailure } from "./lib/caught.js";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "write-review-marker.js");
const COMMIT_PATHS = path.resolve(__dirname, "commit-paths.js");
const SID = "abcdef12-3456-7890-abcd-ef1234567890";
const PAST = "99887766-3456-7890-abcd-ef1234567890";

let repo = "";

const git = (...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
		cwd: repo,
		encoding: "utf8",
		stdio: "pipe",
	}).trim();

const template = defineTemplate((dir) => {
	execFileSync("git", ["init", "-q"], { cwd: dir });
	fs.writeFileSync(path.join(dir, "a.js"), "one\n");
	execFileSync("git", ["add", "-A"], { cwd: dir });
	execFileSync(
		"git",
		["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "seed"],
		{ cwd: dir },
	);
});

beforeEach(() => {
	repo = fs.mkdtempSync(path.join(os.tmpdir(), "review-marker-"));
	template.instantiate(repo);
	claudeEnv = {};
});

afterEach(() => {
	fs.rmSync(repo, { recursive: true, force: true });
});

const env = { ...process.env, CLAUDE_PROJECT_DIR: "" };
let claudeEnv: NodeJS.ProcessEnv = {};
const run = (args: string[], sid = SID, cwd = repo) =>
	runInProcess(SCRIPT, args, {
		cwd,
		env: {
			...env,
			...claudeEnv,
			CLAUDE_PROJECT_DIR: repo,
			CLAUDE_CODE_SESSION_ID: sid,
			WFC_REFILL_DIR: path.join(repo, ".claude", "refill"),
		},
	});

const marker = () =>
	path.join(repo, ".claude", "tmp", "markers", `.codereview-pass-${SID}`);
const readMarkerText = () => fs.readFileSync(marker(), "utf8");

const readTree = (args: string[], cwd = repo) => {
	const r = runInProcess(COMMIT_PATHS, ["--tree", ...args], {
		cwd,
		env: {
			...env,
			CLAUDE_PROJECT_DIR: repo,
			CLAUDE_CONFIG_DIR: path.join(repo, ".claude-config"),
		},
	});
	if (r.status !== 0)
		throw new Error(`commit-paths.js exited ${r.status}: ${r.stderr}`);
	return r.stdout.trim();
};

const artefact = (
	axis: "standards" | "spec" | "reach" | "focus" | "attack",
	text = "- no findings\n",
	root = repo,
	sid8 = "abcdef12",
) => {
	fs.mkdirSync(path.join(root, ".claude", "tmp"), { recursive: true });
	fs.writeFileSync(
		path.join(root, ".claude", "tmp", `review-${axis}-${sid8}.md`),
		text,
	);
};

const tiered = (tier: string) => [
	"--base",
	"HEAD",
	"--findings",
	"0",
	"--tier",
	tier,
	"--areas",
	"money",
];

describe("run from a linked worktree (#3714)", () => {
	const wt = () => `${repo}-wt`;
	const inWorktree = (args: string[]) => run(args, SID, wt());
	const Flags = ["--base", "HEAD", "--findings", "1"];

	beforeEach(() => {
		git("worktree", "add", "-q", "-b", "landing", wt());
		fs.writeFileSync(path.join(wt(), "b.js"), "earlier\n");
		git("-C", wt(), "add", "b.js");
		git("-C", wt(), "commit", "-qm", "earlier");
	});

	afterEach(() => {
		fs.rmSync(wt(), { recursive: true, force: true });
	});

	it("reads the base and the tree there, takes the artefacts there, and writes the marker in the host's store", () => {
		artefact("standards", undefined, wt());
		artefact("spec", undefined, wt());
		artefact("reach", undefined, wt());
		fs.writeFileSync(path.join(wt(), "a.js"), "changed there\n");
		const r = inWorktree([...Flags, "--paths", "a.js"]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		const head = git("-C", wt(), "rev-parse", "HEAD");
		expect(readMarkerText()).toBe(
			`base=${head}\nfindings=1\ntree=${readTree(["--", "a.js"], wt())}\npaths=a.js\n`,
		);
	});

	it("takes the artefacts from the host where the runs left them there", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		expect(inWorktree(Flags).status).toBe(0);
		expect(fs.existsSync(marker())).toBe(true);
	});

	it("finds the shared tree's artefacts and writes its store with CLAUDE_PROJECT_DIR unset (#3830)", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const { CLAUDE_PROJECT_DIR: _, ...unset } = env;
		const r = runInProcess(SCRIPT, Flags, {
			cwd: wt(),
			env: { ...unset, CLAUDE_CODE_SESSION_ID: SID },
		});
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(fs.existsSync(marker())).toBe(true);
		expect(
			fs.existsSync(
				path.join(wt(), ".claude", "tmp", "markers", `.codereview-pass-${SID}`),
			),
		).toBe(false);
	});

	it("refuses, writing nothing, where neither tree holds an artefact", () => {
		const r = inWorktree(Flags);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`no review left its artefact at ${path.join(".claude", "tmp", "review-standards-abcdef12.md")} or`,
		);
		expect(r.stderr).toContain("Run the code-review skill");
		expect(fs.existsSync(marker())).toBe(false);
	});
});

describe("a review that left both artefacts", () => {
	it("writes base= as the full sha and findings=", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const r = run(["--base", "HEAD", "--findings", "3"]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toBe(
			`base=${git("rev-parse", "HEAD")}\nfindings=3\n`,
		);
	});

	it("adds tier=, areas=, and the tree= commit-paths prints for --paths", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		artefact("focus");
		fs.writeFileSync(path.join(repo, "a.js"), "two\n");
		const tree = readTree(["--", "a.js"]);
		const r = run([
			"--base",
			"HEAD",
			"--findings",
			"0",
			"--tier",
			"escalated",
			"--areas",
			"guards, hooks",
			"--paths",
			"a.js",
		]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toBe(
			[
				`base=${git("rev-parse", "HEAD")}`,
				"findings=0",
				"tier=escalated",
				"areas=guards,hooks",
				`tree=${tree}`,
				"paths=a.js",
				"",
			].join("\n"),
		);
	});
	it("writes HEAD's tree for --paths already committed (#4288)", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const base = git("rev-parse", "HEAD");
		fs.writeFileSync(path.join(repo, "a.js"), "two\n");
		git("commit", "-qam", "reviewed after");
		const r = run(["--base", base, "--findings", "3", "--paths", "a.js"]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toBe(
			`base=${base}\nfindings=3\ntree=${git("rev-parse", "HEAD^{tree}")}\npaths=a.js\n`,
		);
	});

	const patchedRun = (added: string, paths: string) => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		fs.writeFileSync(path.join(repo, "a.js"), "two\n");
		fs.mkdirSync(path.dirname(path.join(repo, added)), { recursive: true });
		fs.writeFileSync(path.join(repo, added), "new\n");
		const patch = path.join(repo, ".claude", "tmp", "own.patch");
		fs.writeFileSync(patch, `${git("diff", "-U0", "--", "a.js")}\n`);
		const tree = readTree(["--patch", patch, "--", added]);
		const r = run([
			"--base",
			"HEAD",
			"--findings",
			"0",
			"--paths",
			paths,
			"--patch",
			patch,
		]);
		return { r, tree };
	};

	it("names a patched file in paths= and leaves it to the patch in tree=", () => {
		const { r, tree } = patchedRun("b.js", "a.js,b.js");
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(`tree=${tree}\npaths=a.js,b.js\n`);
	});

	it("writes ./<patched path> in its repo-relative spelling and still leaves it to the patch (#2740)", () => {
		const { r, tree } = patchedRun("lib/b.js", "./a.js,lib/./b.js");
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(`tree=${tree}\npaths=a.js,lib/b.js\n`);
	});

	it("writes HEAD's tree for a --patch change already committed (#4700)", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const base = git("rev-parse", "HEAD");
		fs.writeFileSync(path.join(repo, "a.js"), "two\n");
		const patch = path.join(repo, ".claude", "tmp", "own.patch");
		fs.writeFileSync(patch, `${git("diff", "-U0", "--", "a.js")}\n`);
		git("commit", "-qam", "reviewed after");
		const r = run([
			"--base",
			base,
			"--findings",
			"0",
			"--paths",
			"a.js",
			"--patch",
			patch,
		]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(
			`tree=${git("rev-parse", "HEAD^{tree}")}\npaths=a.js\n`,
		);
	});
});

describe("--reviewed, the sha a round's diff ended at", () => {
	it("writes reviewed= as the full sha of a commit", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const head = git("rev-parse", "HEAD");
		const r = run(["--base", "HEAD", "--findings", "1", "--reviewed", "HEAD"]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toBe(
			`base=${head}\nfindings=1\nreviewed=${head}\n`,
		);
	});

	it("writes reviewed= as the full sha of the pinned tree commit-paths prints", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		fs.writeFileSync(path.join(repo, "a.js"), "two\n");
		const tree = readTree(["--", "a.js"]);
		const r = run([
			"--base",
			"HEAD",
			"--findings",
			"0",
			"--reviewed",
			tree.slice(0, 10),
		]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(`reviewed=${tree}\n`);
	});

	it.each([
		["names no object", "nosuchref"],
		["names a blob", "HEAD:a.js"],
	])("refuses a rev that %s, writing nothing", (_, rev) => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const r = run(["--base", "HEAD", "--findings", "0", "--reviewed", rev]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`--reviewed '${rev}' names no commit or tree`);
		expect(r.stderr).toContain("usage: node ");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("refuses a broken repo as git's failure, not a bad rev", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		fs.rmSync(path.join(repo, ".git", "HEAD"));
		const r = run(["--base", "HEAD", "--findings", "0"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("git would not resolve --base 'HEAD'");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("writes reviewed= as the commit an annotated tag names", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		git("tag", "-a", "-m", "round one", "round-one");
		const r = run([
			"--base",
			"HEAD",
			"--findings",
			"0",
			"--reviewed",
			"round-one",
		]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(
			`reviewed=${git("rev-parse", "HEAD")}\n`,
		);
	});

	it("writes no reviewed= line without the flag", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		expect(run(["--base", "HEAD", "--findings", "0"]).status).toBe(0);
		expect(readMarkerText()).not.toContain("reviewed=");
	});
});

describe("mid-merge (#4426)", () => {
	const startMerge = (theirs = "b.js", text = "theirs\n") => {
		git("checkout", "-q", "-b", "side");
		fs.writeFileSync(path.join(repo, theirs), text);
		git("add", "-A");
		git("commit", "-qm", "side");
		git("checkout", "-q", "-");
		fs.writeFileSync(path.join(repo, "a.js"), "mine\n");
		git("commit", "-qam", "mine");
		git("merge", "--no-commit", "side");
	};
	const Flags = ["--base", "HEAD", "--findings", "0"];

	beforeEach(() => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
	});

	it("takes tree= from the index and paths= as the held paths alone", () => {
		startMerge();
		fs.writeFileSync(path.join(repo, "c.js"), "added in the merge\n");
		git("add", "c.js");
		const r = run([...Flags, "--paths", "c.js"]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(
			`tree=${git("write-tree")}\npaths=c.js\n`,
		);
	});

	it("refuses --patch, as git commits a merge whole", () => {
		startMerge();
		const patch = path.join(repo, "own.patch");
		fs.writeFileSync(patch, "");
		const r = run([...Flags, "--paths", "b.js", "--patch", patch]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--patch has no place mid-merge");
		expect(r.stderr).toContain("Drop --patch and re-run.");
		expect(r.stderr).toContain("usage: node ");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("refuses while a conflict is unresolved", () => {
		ignoreFailure(() => startMerge("a.js", "theirs\n"));
		expect(git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toMatch(
			/^[0-9a-f]{40}$/,
		);
		const r = run([...Flags, "--paths", "a.js"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("git write-tree mid-merge failed");
		expect(r.stderr).toContain(
			"Resolve and stage every conflicted path first.",
		);
		expect(fs.existsSync(marker())).toBe(false);
	});
});

describe("refuses, writing no marker", () => {
	it.each([
		["no artefact at all", [] as ("standards" | "spec")[]],
		["only the standards artefact", ["standards"] as const],
		["only the spec artefact", ["spec"] as const],
	])("where the review left %s", (_, axes) => {
		for (const axis of axes) artefact(axis);
		const r = run(["--base", "HEAD", "--findings", "2"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("no review left its artefact");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it.each([
		["escalated", ["standards", "spec", "reach"], ["focus"]],
		["mission-critical", ["standards", "spec", "reach"], ["focus", "attack"]],
		["mission-critical", ["standards", "spec", "reach", "focus"], ["attack"]],
		["mission-critical", ["standards", "spec", "reach", "attack"], ["focus"]],
	] as const)(
		"at --tier %s with only %j, naming %j (#3905)",
		(tier, left, missing) => {
			for (const axis of left) artefact(axis);
			const r = run(tiered(tier));
			expect(r.status).toBe(1);
			for (const axis of missing)
				expect(r.stderr).toContain(`review-${axis}-abcdef12.md`);
			for (const axis of left)
				expect(r.stderr).not.toContain(`review-${axis}-abcdef12.md`);
			expect(fs.existsSync(marker())).toBe(false);
		},
	);

	it("at --tier escalated where the focus artefact is empty (#3905)", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		artefact("focus", "");
		const r = run(tiered("escalated"));
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("review-focus-abcdef12.md");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("where an artefact is empty", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec", "");
		const r = run(["--base", "HEAD", "--findings", "2"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("review-spec-abcdef12.md");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it.each([
		[
			"a base naming no commit",
			["--base", "nope", "--findings", "1"],
			"names no commit",
		],
		[
			"a findings that is not a number",
			["--base", "HEAD", "--findings", "six"],
			"whole number",
		],
		["no --findings", ["--base", "HEAD"], "required"],
		[
			"a skip with findings",
			["--base", "HEAD", "--findings", "1", "--skipped", "rename"],
			"--findings 0 only",
		],
		[
			"an unknown skip",
			["--base", "HEAD", "--findings", "0", "--skipped", "tidy"],
			"deletion or rename",
		],
		[
			"a tier without areas",
			["--base", "HEAD", "--findings", "1", "--tier", "escalated"],
			"go together",
		],
		[
			"an unknown tier",
			["--base", "HEAD", "--findings", "1", "--tier", "high", "--areas", "x"],
			"escalated or mission-critical",
		],
		[
			"a patch without paths",
			["--base", "HEAD", "--findings", "1", "--patch", "p.diff"],
			"--patch needs --paths",
		],
		[
			"an unknown flag",
			["--base", "HEAD", "--findings", "1", "--force"],
			"unknown flag",
		],
		[
			"a sensitive change claiming no spec",
			[
				"--base",
				"HEAD",
				"--findings",
				"1",
				"--no-spec",
				"--tier",
				"escalated",
				"--areas",
				"x",
			],
			"owes every review axis",
		],
		[
			"a sensitive change claiming no review",
			[
				"--base",
				"HEAD",
				"--findings",
				"0",
				"--skipped",
				"rename",
				"--tier",
				"escalated",
				"--areas",
				"x",
			],
			"owes every review axis",
		],
		[
			"a skip naming the paths the review hold reads",
			[
				"--base",
				"HEAD",
				"--findings",
				"0",
				"--skipped",
				"rename",
				"--paths",
				"a.js",
			],
			"--skipped takes no --paths",
		],
		[
			"a path outside the repository (#2740)",
			["--base", "HEAD", "--findings", "0", "--paths", "../a.js"],
			"names no file inside",
		],
	])("on %s", (_, args, says) => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const r = run(args);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(r.stderr).toContain("usage: node ");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("with no session id", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const r = run(["--base", "HEAD", "--findings", "1"], "");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("CLAUDE_CODE_SESSION_ID");
	});
});

describe("the routes that run without one axis or without a review", () => {
	it("--tier escalated takes the focus artefact, and owes no attack artefact", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		artefact("focus");
		const r = run(tiered("escalated"));
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("--tier mission-critical takes the focus and attack artefacts", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		artefact("focus");
		artefact("attack");
		const r = run(tiered("mission-critical"));
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("--no-spec needs only the standards artefact", () => {
		artefact("standards");
		artefact("reach");
		expect(run(["--base", "HEAD", "--findings", "1", "--no-spec"]).status).toBe(
			0,
		);
		expect(readMarkerText()).toContain("findings=1\n");
	});

	it("--no-spec still refuses where the standards artefact is missing", () => {
		artefact("spec");
		const r = run(["--base", "HEAD", "--findings", "1", "--no-spec"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("review-standards-abcdef12.md");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("--skipped writes findings=0 with no artefact", () => {
		const r = run([
			"--base",
			"HEAD",
			"--findings",
			"0",
			"--skipped",
			"deletion",
		]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toBe(
			`base=${git("rev-parse", "HEAD")}\nfindings=0\n`,
		);
	});
});

describe("a session a refill-loop resume carried to a new id (#4101)", () => {
	const pastArtefact = (axis: "standards" | "spec" | "reach") =>
		artefact(axis, undefined, repo, PAST.slice(0, 8));
	const loopState = (launches: object[]) => {
		const dir = path.join(repo, ".claude", "refill");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, ".refill-loop-state.json"),
			JSON.stringify({ launches }),
		);
	};
	const oracle = (rows: Row[] | null) => {
		const bin = path.join(repo, ".claude", "claude-agents");
		fs.mkdirSync(path.dirname(bin), { recursive: true });
		writeClaudeStub(bin, [buildAgentsBranch(rows)]);
		claudeEnv = { WFC_CLAUDE_BIN: bin };
	};
	const me = buildJobRow("me", "working", { sessionId: SID });
	const pastDone = buildJobRow("past", "done", { sessionId: PAST });
	const pastLive = buildJobRow("past", "working", { sessionId: PAST });
	const resumed = {
		root: "/r",
		issues: [1],
		prompt: "/implement 1",
		seat: "/home/u/.claude",
		jobId: "job1",
		launchedAt: 0,
		finishedAt: null,
		sessionId: SID,
		pastSessionIds: [PAST],
	};

	it("records the review its past id ran, once that session has ended", () => {
		pastArtefact("standards");
		pastArtefact("reach");
		pastArtefact("spec");
		loopState([resumed]);
		oracle([me, pastDone]);
		const r = run(["--base", "HEAD", "--findings", "1"]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toBe(
			`base=${git("rev-parse", "HEAD")}\nfindings=1\n`,
		);
		expect(r.stderr).toContain(
			path.join(".claude", "tmp", "review-spec-99887766.md"),
		);
		expect(r.stderr).toContain("Re-run any axis");
	});

	it("takes the newest past id's artefact over an older one's", () => {
		const older = "11223344-3456-7890-abcd-ef1234567890";
		artefact("standards");
		artefact("reach");
		artefact("spec", undefined, repo, older.slice(0, 8));
		pastArtefact("spec");
		loopState([{ ...resumed, pastSessionIds: [older, PAST] }]);
		oracle([me]);
		const r = run(["--base", "HEAD", "--findings", "0"]);
		expect(r.stderr).toContain("review-spec-99887766.md");
		expect(r.stderr).not.toContain("review-spec-11223344.md");
	});

	it("takes each axis from whichever id ran it", () => {
		artefact("standards");
		artefact("reach");
		pastArtefact("spec");
		loopState([resumed]);
		oracle([me]);
		expect(run(["--base", "HEAD", "--findings", "0"]).status).toBe(0);
		expect(fs.existsSync(marker())).toBe(true);
	});

	it("refuses a past id still live, whose artefacts are its own", () => {
		pastArtefact("standards");
		pastArtefact("reach");
		pastArtefact("spec");
		loopState([resumed]);
		oracle([me, pastLive]);
		const r = run(["--base", "HEAD", "--findings", "0"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(`${PAST} is live`);
		expect(r.stderr).toContain("Run the code-review skill");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("refuses where the liveness read fails", () => {
		pastArtefact("standards");
		pastArtefact("reach");
		pastArtefact("spec");
		loopState([resumed]);
		oracle(null);
		const r = run(["--base", "HEAD", "--findings", "0"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("could not be read");
		expect(r.stderr).toContain("Run the code-review skill");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("refuses another session's artefacts, which no launch of this session names", () => {
		pastArtefact("standards");
		pastArtefact("reach");
		pastArtefact("spec");
		loopState([{ ...resumed, sessionId: "someone-else" }]);
		oracle([me]);
		const r = run(["--base", "HEAD", "--findings", "0"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("no review left its artefact");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("still owes an axis no id ran", () => {
		pastArtefact("standards");
		pastArtefact("reach");
		loopState([resumed]);
		oracle([me]);
		const r = run(["--base", "HEAD", "--findings", "0"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("review-spec-abcdef12.md");
		expect(r.stderr).not.toContain("review-standards-abcdef12.md");
		expect(fs.existsSync(marker())).toBe(false);
	});
});
