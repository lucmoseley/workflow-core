// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installRulingsTrailerHook } from "./lib/commit-msg-testkit.ts";
import { installGhStubServer } from "./lib/gh-stub.ts";
import {
	initGitRepo,
	lastCommitMessage,
	mkScratchDir,
	setCutOver,
} from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import {
	addDebt,
	askSource,
	filingDebt,
	paidAt,
	readOwed,
	roundDebt,
} from "./lib/rulings-owed.mts";
import { buildEntry, type Row, writeRegister } from "./lib/rulings-testkit.ts";

const SCRIPT = path.resolve(__dirname, "record-ruling.mts");

const HANDLER = `const fs = require("node:fs");
const path = require("node:path");
const f = (n) => path.join(env.STUB_DIR, n);
const a = argv;
const say = (o) => { out(typeof o === "string" ? o : JSON.stringify(o)); exit(0); };
const log = (o) => fs.appendFileSync(f("calls.jsonl"), JSON.stringify(o) + "\\n");
if (a[0] === "issue" && a[1] === "list" && (a[a.indexOf("--search") + 1] ?? "").includes(" in:body")) say(JSON.parse(fs.readFileSync(f("citers.json"), "utf8")));
if (a[0] === "issue" && a[1] === "comment") { log({ comment: a[2], body: stdin }); say("https://github.com/acme/widgets/issues/" + a[2] + "#issuecomment-1\\n"); }
if (a[0] === "api" && a[1] === "repos/acme/widgets/labels") say([[{ name: "takes:implement" }, { name: "origin:founder" }]]);
if (a[0] === "api" && a[1] === "user") say({ login: "me" });
if (a[0] === "api" && a[1].startsWith("repos/") && a[1].endsWith("/comments")) {
	log({ read: a[1] });
	if (fs.existsSync(f("comments.json"))) say([JSON.parse(fs.readFileSync(f("comments.json"), "utf8"))]);
	err("HTTP 404: Not Found\\n");
	exit(1);
}
if (a[0] === "issue" && a[1] === "list") say([]);
if (a[0] === "api" && a[1] === "graphql") say({ data: { search: { nodes: [], pageInfo: { hasNextPage: false } } } });
if (a[0] === "api" && a[1].startsWith("repos/acme/widgets/issues") && a.some((x) => String(x).startsWith("since="))) say([[]]);
if (a[0] === "issue" && a[1] === "create") {
	const title = a[a.indexOf("--title") + 1];
	const labels = a.flatMap((x, i) => (a[i - 1] === "--label" ? [x] : []));
	log({ create: title, labels, body: stdin });
	say("https://github.com/acme/widgets/issues/901\\n");
}
err("gh stub: unsupported: " + a.join(" ") + "\\n");
exit(1);
`;
const serveGh = installGhStubServer(HANDLER);

let dir: string;
let hooks: string;
let stubs: string;

beforeEach(() => {
	dir = mkScratchDir("record-ruling-");
	hooks = mkScratchDir("record-ruling-hooks-");
	stubs = mkScratchDir("record-ruling-gh-");
	initGitRepo(dir, hooks);
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
	);
	fs.writeFileSync(path.join(stubs, "citers.json"), "[]");
	execFileSync("git", ["add", "."], { cwd: dir });
	execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });
	setCutOver(dir, false);
});
afterEach(() => {
	for (const d of [dir, hooks, stubs])
		fs.rmSync(d, { recursive: true, force: true });
});

const run = (args: string[], sid = "s1", cwd = dir) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, "12", ...args], {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			...serveGh(stubs).env,
			STUB_DIR: stubs,
			CLAUDE_PROJECT_DIR: cwd,
			WFC_REPO_ROOT: cwd,
			CLAUDE_CODE_SESSION_ID: sid,
			WFC_PLUGIN_ROOT: path.join(__dirname, ".."),
		},
	});

const entries = (root = dir): Row[] =>
	fs
		.readFileSync(path.join(root, ".claude/rulings/register.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));
const keys = () =>
	JSON.parse(
		fs.readFileSync(path.join(dir, ".claude/rulings/keys.json"), "utf8"),
	);
const lastCommit = () =>
	execFileSync("git", ["log", "-1", "--format=%s", "--name-only"], {
		cwd: dir,
		encoding: "utf8",
	});
const calls = (): Record<string, unknown>[] => {
	const file = path.join(stubs, "calls.jsonl");
	return fs.existsSync(file)
		? fs
				.readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
};
const seed = (rows: Row[], k: object = {}) => {
	writeRegister(dir, rows, k);
	execFileSync("git", ["add", "."], { cwd: dir });
	execFileSync("git", ["commit", "-qm", "seed"], { cwd: dir });
};

const RULING = [
	"--statement",
	"Every move's video explains form aloud.",
	"--words",
	"accepted-option",
	"--pick",
	"recommended",
	"--source",
	"acme/widgets#12 Q1 (A)",
];

describe("writing an answered question (#7737)", () => {
	it.each([
		[
			"an accepted option with no --pick",
			RULING.filter((a) => a !== "--pick" && a !== "recommended"),
			"--words accepted-option takes --pick recommended|deliberate",
		],
		[
			"a --pick on his own words",
			RULING.map((a) => (a === "accepted-option" ? "founder-words" : a)),
			"--pick goes only with --words accepted-option",
		],
	])("refuses %s (#8143)", (_name, args, said) => {
		const r = run(args);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(said);
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("writes one binding entry on an empty register, adding its new key, in one commit citing the ticket", () => {
		const r = run([
			...RULING,
			"--keys",
			"form-video",
			"--new-key",
			"form-video=narrated|voiceover",
			"--governs",
			"guides/move.html",
		]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(entries()).toEqual([
			expect.objectContaining({
				id: "R12-1",
				kind: "ruling",
				class: "binding",
				wordsKind: "accepted-option",
				pick: "recommended",
				keys: ["form-video"],
				governs: ["guides/move.html"],
				status: "in-force",
			}),
		]);
		expect(keys()).toEqual({ "form-video": ["narrated", "voiceover"] });
		const commit = lastCommit();
		expect(commit).toContain("Record R12-1 in the rulings register (#12)");
		expect(commit).toContain(".claude/rulings/register.jsonl");
		expect(commit).toContain(".claude/rulings/keys.json");
	});

	it("commits through the rulings commit row where entries govern the register, naming them on its trailer (#7914)", () => {
		seed([
			buildEntry("R1-1", { governs: [".claude/rulings/register.jsonl"] }),
			buildEntry("R1-2", { governs: [".claude/rulings/keys.json"] }),
			buildEntry("R1-3", { governs: ["guides/other.html"] }),
		]);
		installRulingsTrailerHook(hooks);
		const r = run([...RULING, "--governs", ".claude/rulings/register.jsonl"]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(lastCommitMessage(dir)).toMatch(/^Rulings: R1-1, R1-2, R12-1$/m);
	});

	it("splits a goal and its means into a binding and an evidence entry", () => {
		const r = run([...RULING, "--means", "Record the voice with a lapel mic."]);
		expect(r.status).toBe(0);
		expect(entries().map((e) => [e.id, e.class, e.statement])).toEqual([
			["R12-1", "binding", "Every move's video explains form aloud."],
			["R12-2", "evidence", "Record the voice with a lapel mic."],
		]);
	});

	it("gives a session in another worktree, recording against the same ticket from the same register state, the next id (#7823)", () => {
		const other = path.join(mkScratchDir("record-ruling-wt-"), "wt");
		execFileSync("git", ["worktree", "add", "-q", other], { cwd: dir });
		expect(run(RULING, "s1").status).toBe(0);
		const r = run(RULING, "s2", other);
		expect(r.stderr).toBe("");
		expect(entries().map((e) => e.id)).toEqual(["R12-1"]);
		expect(entries(other).map((e) => e.id)).toEqual(["R12-2"]);
		fs.rmSync(path.dirname(other), { recursive: true, force: true });
	});

	it("mints past the branch's own ids where the machine's mint ledger is missing", () => {
		expect(run(RULING).status).toBe(0);
		fs.rmSync(path.join(dir, ".claude/tmp/markers/rulings-minted.json"));
		expect(run(RULING).status).toBe(0);
		expect(entries().map((e) => e.id)).toEqual(["R12-1", "R12-2"]);
	});

	it("refuses, writing nothing, where the mint ledger cannot be written", () => {
		fs.mkdirSync(path.join(dir, ".claude/tmp/markers/rulings-minted.json"), {
			recursive: true,
		});
		const r = run(RULING);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no id was reserved");
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("refuses in a cut-over main checkout before writing anything, naming the cut — paired with 'writes one binding entry on an empty register' (#7865 (the register written where its commit is refused))", () => {
		setCutOver(dir, true);
		const r = run(RULING);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("which takes no commits");
		expect(r.stderr).toContain("session-checkout.js cut");
		expect(fs.existsSync(path.join(dir, ".claude/rulings"))).toBe(false);
		expect(
			fs.existsSync(path.join(dir, ".claude/tmp/markers/rulings-minted.json")),
		).toBe(false);
	});

	it("refuses a key outside the closed list, writing nothing", () => {
		const r = run([...RULING, "--keys", "nope"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("key nope is not in .claude/rulings/keys.json");
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("commits a GitHub round's payment in the register write's own commit (#7855)", () => {
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		expect(run([...RULING, "--question", "1"]).status).toBe(0);
		expect(lastCommit()).toContain(".claude/rulings/paid.jsonl");
		expect(lastCommit()).toContain(".claude/rulings/register.jsonl");
		expect([...paidAt(dir).keys()]).toEqual([url]);
		const row = JSON.parse(
			fs.readFileSync(path.join(dir, ".claude/rulings/paid.jsonl"), "utf8"),
		);
		expect(row.issue).toBe(12);
	});

	it("pays the owed question it records, leaving the others owed", () => {
		addDebt("s1", { cause: "round", source: "r", questions: ["1", "2"] }, dir);
		expect(run([...RULING, "--question", "1"]).status).toBe(0);
		expect(readOwed("s1", dir)[0]?.questions).toEqual(["2"]);
	});
});

const askedRound = () => {
	const debt = roundDebt("❓ **Q1** — Clip?\n\n❓ **Q2** — Voice?");
	if (!debt) throw new Error("no round");
	addDebt("s1", debt, dir);
	return debt.asks ?? {};
};

describe("leaving a record a GitHub copy of the round can find (#7854)", () => {
	it("records each question paid, by its ask, for --none and for a write", () => {
		const asks = askedRound();
		expect(run(["--question", "1", "--none", "asked back"]).status).toBe(0);
		expect([...paidAt(dir).keys()]).toEqual([askSource(asks["1"] ?? "")]);
		expect(run([...RULING, "--question", "2"]).status).toBe(0);
		expect([...paidAt(dir).keys()]).toEqual([
			askSource(asks["1"] ?? ""),
			askSource(asks["2"] ?? ""),
		]);
	});
});

describe("paying with --none", () => {
	it("pays a question that rules nothing, writing no entry", () => {
		addDebt("s1", { cause: "round", source: "r", questions: ["1"] }, dir);
		const r = run(["--question", "1", "--none", "he asked a question back"]);
		expect(r.status).toBe(0);
		expect(readOwed("s1", dir)).toEqual([]);
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("sends a 'you decide' answer to the delegated-decision step", () => {
		addDebt("s1", { cause: "round", source: "r", questions: ["1"] }, dir);
		const r = run([
			"--question",
			"1",
			"--none",
			"he handed it over",
			"--you-decide",
		]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("record-delegated-decision.js 12");
		expect(readOwed("s1", dir)).toEqual([
			expect.objectContaining({ cause: "delegated" }),
		]);
	});

	it("commits the payment of a round answered on GitHub, so another clone's claim owes it no more (#7855)", () => {
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		const r = run(["--question", "1", "--none", "he asked a question back"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"Committed: Record that #12's round rules nothing (#12)",
		);
		expect(lastCommit()).toContain(".claude/rulings/paid.jsonl");
		expect([...paidAt(dir).keys()]).toEqual([url]);
	});

	it("commits a payment through the rulings commit row where an entry governs the paid ledger (#7914)", () => {
		seed([buildEntry("R1-1", { governs: [".claude/rulings/paid.jsonl"] })]);
		installRulingsTrailerHook(hooks);
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		const r = run(["--question", "1", "--none", "he asked a question back"]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(lastCommitMessage(dir)).toMatch(/^Rulings: R1-1$/m);
	});

	it("commits a paid question's ask row for a round asked in the session (#7855)", () => {
		const debt = roundDebt("❓ **Q1** — Clip?");
		if (!debt) throw new Error("no round");
		addDebt("s1", debt, dir);
		expect(run(["--question", "1", "--none", "asked back"]).status).toBe(0);
		expect(lastCommit()).toContain(".claude/rulings/paid.jsonl");
		expect([...paidAt(dir).keys()]).toEqual([
			askSource(debt.asks?.["1"] ?? ""),
		]);
	});

	it("leaves a write's round owed where its commit fails (#7855)", () => {
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", {
			mode: 0o755,
		});
		const r = run([...RULING, "--question", "1"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(".claude/rulings/paid.jsonl by hand");
		expect(readOwed("s1", dir)).toEqual([
			expect.objectContaining({ source: url, questions: ["1"] }),
		]);
	});

	it("leaves the round owed where the payment's commit fails, so a rerun pays it (#7855)", () => {
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", {
			mode: 0o755,
		});
		const r = run(["--question", "1", "--none", "he asked a question back"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"HALF DONE: the payment is written but not committed",
		);
		expect(r.stderr).toContain("Then run this command again");
		expect(readOwed("s1", dir)).toEqual([
			expect.objectContaining({ source: url, questions: ["1"] }),
		]);
	});

	it("pays a ticket filed from the founder's words with --none, naming no question (#8140)", () => {
		addDebt("s1", filingDebt("acme/widgets", 12), dir);
		addDebt("s1", filingDebt("acme/widgets", 13), dir);
		const r = run(["--none", "his words restate R3"]);
		expect(r.status).toBe(0);
		expect(paidAt(dir).has("filed acme/widgets#12")).toBe(true);
		expect(r.stdout).toContain(
			"Paid: a ticket filed from the founder's words (filed acme/widgets#12)",
		);
		expect(readOwed("s1", dir)).toEqual([
			expect.objectContaining({ source: "filed acme/widgets#13" }),
		]);
	});

	it("pays a ticket filed from the founder's words with a write on it (#8140)", () => {
		addDebt("s1", filingDebt("acme/widgets", 12), dir);
		const r = run([
			"--statement",
			"Every move's video explains form aloud.",
			"--words",
			"founder-words",
			"--source",
			"acme/widgets#12",
		]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"Paid: a ticket filed from the founder's words (filed acme/widgets#12)",
		);
		expect(readOwed("s1", dir)).toEqual([]);
	});

	it("refuses --none with nothing owed", () => {
		const r = run(["--none", "nothing"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no reversal in the founder's prose is owed");
	});
});

describe("superseding and reversing", () => {
	const buildOld = (over: Row = {}) =>
		buildEntry("R1", { governs: ["guides/move.html"], ...over });
	const answered = () => {
		addDebt("s1", { cause: "round", source: "r", questions: ["1"] }, dir);
		return [...RULING, "--question", "1"];
	};

	it("refuses to retire a binding entry on a filed ticket's debt alone (#8140)", () => {
		seed([buildOld()]);
		addDebt("s1", filingDebt("acme/widgets", 12), dir);
		const r = run([...RULING, "--supersedes", "R1"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("R1 is binding");
	});

	it("refuses to retire a binding entry where no owed answer of his backs the write", () => {
		seed([buildOld()]);
		const r = run([...RULING, "--supersedes", "R1"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"R1 is binding: only an answered round, owed in this session or linked in --source, or the founder's own prose may supersede it",
		);
	});

	it("writes the successor and flips the old entry in one commit, telling each open citer and filing the build", () => {
		seed([buildOld()]);
		fs.writeFileSync(
			path.join(stubs, "citers.json"),
			JSON.stringify([
				{ number: 40, body: "Rulings: R1" },
				{ number: 41, body: "mentions R1 in prose only" },
			]),
		);
		const r = run([
			...answered(),
			"--supersedes",
			"R1",
			"--governs",
			"guides/move.html",
		]);
		expect(r.status).toBe(0);
		const [old, next] = entries();
		expect(old).toMatchObject({
			id: "R1",
			status: "superseded",
			supersededBy: "R12-1",
		});
		expect(next).toMatchObject({ id: "R12-1", status: "in-force" });
		expect(lastCommit()).toContain(
			"Record R12-1 in the rulings register (#12)",
		);
		const said = calls();
		expect(said.filter((c) => c.comment).map((c) => c.comment)).toEqual(["40"]);
		expect(String(said.find((c) => c.comment)?.body)).toContain(
			"cites R1, which is now superseded. Its successor is R12-1",
		);
		const filed = said.find((c) => c.create);
		expect(filed?.labels).toContain("takes:implement");
		expect(String(filed?.body)).toContain("Rulings: R12-1\n");
		expect(String(filed?.body)).toContain("Paths: guides/move.html");
		expect(readOwed("s1", dir)).toEqual([]);
	});

	describe("on a round answered on another tracker repo (#7910)", () => {
		const Link = "https://github.com/acme/gadgets/issues/7#issuecomment-55";
		const Round =
			"❓ **Q3** Keep asking?\n(A) Yes\nConfidence: 50% (40% - 60%). x";
		const thread = (...bodies: string[]) =>
			fs.writeFileSync(
				path.join(stubs, "comments.json"),
				JSON.stringify(
					bodies.map((body, i) => ({
						body,
						html_url: `https://github.com/acme/gadgets/issues/7#issuecomment-${54 + i}`,
						created_at: "2026-12-13T10:00:00Z",
					})),
				),
			);
		const linked = (source = `acme/gadgets#7 Q3 (A), ${Link}`) => [
			"--statement",
			"Judge such rulings yourself.",
			"--words",
			"accepted-option",
			"--pick",
			"deliberate",
			"--source",
			source,
			"--question",
			"3",
			"--supersedes",
			"R1",
			"--build-ticket",
			"77",
		];

		it("supersedes a binding entry where --source links a round he has answered", () => {
			seed([buildOld()]);
			thread("opening", Round, "Stop asking me to confirm rulings.");
			const r = run(linked());
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(entries().map((e) => [e.id, e.status])).toEqual([
				["R1", "superseded"],
				["R12-1", "in-force"],
			]);
			expect(calls().find((c) => c.read)?.read).toBe(
				"repos/acme/gadgets/issues/7/comments",
			);
		});

		it.each([
			["no reply follows it", ["opening", Round], "no reply follows"],
			[
				"it carries no round marker",
				["opening", "plain", "reply"],
				"carries no round marker",
			],
			[
				"it asks another question",
				["opening", Round.replace("Q3", "Q4"), "reply"],
				"asks no Q3",
			],
			[
				"the next comment is another round",
				["opening", Round, Round.replace("Q3", "Q1"), "reply"],
				"is another round, not a reply",
			],
		])("refuses where %s", (_, bodies, why) => {
			seed([buildOld()]);
			thread(...bodies);
			const r = run(linked());
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(why);
			expect(r.stderr).toContain("R1 is binding");
			expect(entries()[0]?.status).toBe("in-force");
		});

		it("reads a round on a pull request, its owner in any case", () => {
			seed([buildOld()]);
			thread("opening", Round, "reply");
			const r = run(
				linked(
					"x Q3 (A), https://github.com/Acme/gadgets/pull/7#issuecomment-55",
				),
			);
			expect(r.status).toBe(0);
			expect(entries()[0]?.status).toBe("superseded");
		});

		it("says nothing of --source where it holds no comment link", () => {
			seed([buildOld()]);
			const r = run(linked("acme/gadgets#7 Q3 (A)"));
			expect(r.status).toBe(2);
			expect(r.stderr).not.toContain("--source backs no answered round");
			expect(calls().some((c) => c.read)).toBe(false);
		});

		it("refuses a link outside the tracker's owner, reading nothing", () => {
			seed([buildOld()]);
			const r = run(
				linked(
					"x Q3 (A), https://github.com/other/gadgets/issues/7#issuecomment-55",
				),
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("other/gadgets is not a acme tracker");
			expect(calls().some((c) => c.read)).toBe(false);
		});

		it("refuses where the comments cannot be read", () => {
			seed([buildOld()]);
			const r = run(linked());
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("acme/gadgets#7's comments were not read");
		});
	});

	it("refuses a binding entry's reversal by a session's own delegated decision", () => {
		seed([buildOld()]);
		const r = run([
			"--delegated",
			"https://github.com/acme/widgets/issues/12#issuecomment-5",
			"--statement",
			"silent clip",
			"--governs",
			"guides/move.html",
			"--supersedes",
			"R1",
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"R1 is binding: only an answered round, owed in this session or linked in --source, or the founder's own prose may supersede it",
		);
		expect(entries()).toHaveLength(1);
	});

	it("lets a delegated decision supersede an evidence entry", () => {
		seed([
			buildEntry("R1", {
				kind: "delegated",
				class: "evidence",
				wordsKind: undefined,
				governs: ["guides/move.html"],
			}),
		]);
		const r = run([
			"--delegated",
			"https://github.com/acme/widgets/issues/12#issuecomment-5",
			"--statement",
			"a narrated clip",
			"--governs",
			"guides/move.html",
			"--supersedes",
			"R1",
			"--build-ticket",
			"77",
		]);
		expect(r.status).toBe(0);
		expect(entries()[0]).toMatchObject({
			status: "superseded",
			supersededBy: "R12-1",
		});
		expect(calls().some((c) => c.create)).toBe(false);
	});

	it("retires every entry a comma list names to the one successor, refusing the lot if one is binding (#7905)", () => {
		const evidence = (id: string) =>
			buildEntry(id, {
				class: "evidence",
				governs: [`guides/${id}.html`],
			});
		const decide = (ids: string) =>
			run([
				"--delegated",
				"https://github.com/acme/widgets/issues/12#issuecomment-5",
				"--statement",
				"one figure replaces both",
				"--governs",
				"guides/move.html",
				"--supersedes",
				ids,
				"--build-ticket",
				"77",
			]);
		seed([evidence("R1"), buildOld({ id: "R2" }), evidence("R3")]);
		const refused = decide("R1,R2");
		expect(refused.status).toBe(2);
		expect(refused.stderr).toContain("R2 is binding");
		expect(entries().map((e) => e.status)).toEqual([
			"in-force",
			"in-force",
			"in-force",
		]);
		expect(decide("R1, R3").status).toBe(0);
		expect(
			entries().map((e) => [e.id, e.status, e.supersededBy ?? null]),
		).toEqual([
			["R1", "superseded", "R12-1"],
			["R2", "in-force", null],
			["R3", "superseded", "R12-1"],
			["R12-1", "in-force", null],
		]);
	});

	it("files one build ticket for a decision that retires several entries (#7905)", () => {
		seed([
			buildOld({ governs: ["guides/a.html"] }),
			buildOld({ id: "R2", governs: ["guides/b.html"] }),
		]);
		const r = run([...answered(), "--supersedes", "R1,R2"]);
		expect(r.status).toBe(0);
		const filed = calls().filter((c) => c.create);
		expect(filed).toHaveLength(1);
		expect(String(filed[0]?.create)).toBe(
			"Bring R1, R2's governed files into line with R12-1",
		);
		expect(String(filed[0]?.body)).toContain(
			"Paths: guides/a.html, guides/b.html",
		);
	});

	it("refuses a --reverses list that names no id", () => {
		seed([buildOld()]);
		const r = run([...answered(), "--reverses", ","]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--reverses names no rulings-register entry id");
		expect(calls().filter((c) => c.create)).toHaveLength(0);
	});

	it("takes --no-build only where no entry governs a path", () => {
		seed([buildOld({ governs: [] })]);
		expect(
			run([...answered(), "--reverses", "R1", "--no-build", "rules no file"])
				.status,
		).toBe(0);
		expect(entries()[0]).toMatchObject({
			status: "reversed",
			supersededBy: "R12-1",
		});
		expect(calls().some((c) => c.create)).toBe(false);
	});

	it("refuses --no-build where the entries govern a path", () => {
		seed([buildOld()]);
		const r = run([...RULING, "--reverses", "R1", "--no-build", "no"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--no-build applies only where the entries govern no paths",
		);
	});

	it("retires the old entry on a prose reversal at once", () => {
		seed([buildOld()]);
		addDebt("s1", { cause: "reversal", source: "prose x", questions: [] }, dir);
		const r = run([
			"--statement",
			"Silent clips are fine.",
			"--words",
			"founder-prose",
			"--source",
			"acme/widgets#12 comment",
			"--reverses",
			"R1",
		]);
		expect(r.status).toBe(0);
		expect(readOwed("s1", dir)).toEqual([]);
		expect(entries().map((e) => [e.id, e.status, e.supersededBy])).toEqual([
			["R1", "reversed", "R12-1"],
			["R12-1", "in-force", undefined],
		]);
		expect(calls().some((c) => c.create)).toBe(true);
	});
});
