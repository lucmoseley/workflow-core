// @vitest-environment node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readText } from "./lib/file-read.js";
import { SEARCH_CAP } from "./lib/gh.js";
import { GH_NOT_FOUND, readGhAnswer } from "./lib/gh-fake.ts";
import { buildHandlerPort, installGhStubServer } from "./lib/gh-stub.ts";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { review } from "./lib/outcome-review.mts";
import { runInProcess } from "./lib/run-in-process.js";
import {
	buildBashCall,
	transcriptRecords,
	writeTranscript,
} from "./lib/transcript-testkit.ts";

const SCRIPT = path.join(__dirname, "measure-outcome-review.js");
const TRACKER = "o/t";
const FORBIDDEN = readGhAnswer(
	path.join(__dirname, "lib/fixtures/gh/checks-forbidden.json"),
);
const COMMIT_ROW = JSON.parse(
	readGhAnswer(path.join(__dirname, "lib/fixtures/gh/commits-page.json"))
		.stdout,
)[0];
const ADOPTER_TRACKER = "o/m";
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 4, 1);
const d = (n: number) => new Date(T0 + n * DAY).toISOString();
const FILED = 35;
const FIXED = 40;
const NOW = d(60);
const SIG = { kind: "regex", pattern: "BOOM", scope: "both" };
const emptyRepo = defineTemplate(emptyRepoTemplate);
const REWORDED = { kind: "regex", pattern: "BOOM again", scope: "both" };
const REWORD_PATCH = {
	"scripts/fix.js": '@@ -1 +1 @@\n-say("BOOM again")\n+say("BANG again")',
};

const GH_HANDLER = `const fs = require("node:fs");
const path = require("node:path");
const { issues, upstream, failingView, failingList, failingCommits, failingLog, failingPaths, failingTags } = JSON.parse(fs.readFileSync(path.join(env.GH_STUB_DIR, "gh-fixture.json"), "utf8"));
const notFound = ${JSON.stringify(GH_NOT_FOUND)};
const forbidden = ${JSON.stringify(FORBIDDEN)};
const commitRow = ${JSON.stringify(COMMIT_ROW)};
const overwriteRecorded = (o, keys, v) => { const at = keys.slice(0, -1).reduce((x, k) => x?.[k], o); if (at && keys.at(-1) in at) at[keys.at(-1)] = v; };
const rowOf = (c) => { const r = structuredClone(commitRow); overwriteRecorded(r, ["sha"], c.sha); overwriteRecorded(r, ["commit", "message"], c.message); overwriteRecorded(r, ["commit", "committer", "date"], c.at); return r; };
const flag = (f) => argv[argv.indexOf(f) + 1];
const inRepo = issues.filter((i) => (i.repo ?? ${JSON.stringify(TRACKER)}) === flag("--repo"));
const created = (i) => i.createdAt ?? ${JSON.stringify(d(0))};
const row = (i) => ({ number: i.number, title: i.title, body: i.body ?? "", createdAt: created(i), closedAt: i.closedAt ?? "", labels: (i.labels ?? []).map((name) => ({ name })), comments: (i.comments ?? []).map((body) => ({ body })) });
const detail = argv[0] === "api" && argv[1]?.match(/^repos\\/([^/]+\\/[^/]+)\\/commits\\/([0-9a-f]+)$/);
const tagCommit = argv[0] === "api" && argv[1]?.match(/^repos\\/([^/]+\\/[^/]+)\\/commits\\/(v[\\d.]+)$/);
const compare = argv[0] === "api" && argv[1]?.match(/^repos\\/([^/]+\\/[^/]+)\\/compare\\/([0-9a-f]+)\\.\\.\\.([0-9a-f]+)$/);
const api = argv[0] === "api" && argv.find((a) => a.startsWith("repos/"))?.match(/^repos\\/([^/]+\\/[^/]+)\\/(commits|contents\\/[^?]+)\\?(.*)$/);
if (detail && argv[2] === "--jq" && argv[3] === ".files[] | {filename, patch}") {
  const c = (upstream.commits[detail[1]] ?? []).find((x) => x.sha === detail[2]);
  if (!c || failingPaths.includes(c.sha)) { out(notFound.stdout); err(notFound.stderr); exit(notFound.status); }
  out((c.files ?? ["scripts/fix.js"]).map((p) => JSON.stringify({ filename: p, patch: c.patches?.[p] ?? null }) + "\\n").join(""));
} else if (api && api[2] === "commits") {
  const q = new URLSearchParams(api[3]);
  if (q.get("since")) fs.appendFileSync(path.join(env.GH_STUB_DIR, "sinces"), api[1] + " " + q.get("since") + "\\n");
  if (api[1] === failingCommits) { out(notFound.stdout); err(notFound.stderr); exit(notFound.status); }
  const from = q.get("since") ? Date.parse(q.get("since")) : -Infinity, to = Date.parse(q.get("until"));
  const main = (upstream.commits[api[1]] ?? []).map((c, seq) => ({ ...c, seq }))
    .filter((c) => Date.parse(c.at) >= from && Date.parse(c.at) <= to)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.seq - a.seq)
    .slice(0, Number(q.get("per_page")))
    .map(rowOf);
  out(JSON.stringify(argv.includes("--slurp") ? [main] : main));
} else if (api) {
  if (api[1] === failingLog) { out(forbidden.stdout); err(forbidden.stderr); exit(forbidden.status); }
  const log = upstream.logs[api[1]];
  if (log === undefined) { out(notFound.stdout); err(notFound.stderr); exit(notFound.status); }
  out(log);
} else if (argv[0] === "api" && /^repos\\/[^/]+\\/[^/]+\\/tags\\?/.test(argv[1])) {
  if (failingTags) { out(notFound.stdout); err(notFound.stderr); exit(notFound.status); }
  const tags = upstream.tags[argv[1].split("/").slice(1, 3).join("/")] ?? [];
  out(JSON.stringify([tags.map((t) => ({ name: t.name, commit: { sha: t.sha } }))]));
} else if (tagCommit) {
  const [, repo, name] = tagCommit;
  const t = (upstream.tags[repo] ?? []).find((x) => x.name === name);
  out(JSON.stringify(rowOf({ sha: t.sha, at: t.at, message: "Release p " + name + ", rendered from " + t.source })));
} else if (compare) {
  const [, repo, base, head] = compare;
  const shas = (upstream.commits[repo] ?? []).map((c) => c.sha);
  const b = shas.indexOf(base), h = shas.indexOf(head);
  out((b < h ? "ahead" : b === h ? "identical" : "behind") + "\\n");
} else if (argv[0] === "issue" && argv[1] === "view") {
  if (failingView) { out(notFound.stdout); err(notFound.stderr); exit(notFound.status); }
  const i = inRepo.find((x) => x.number === Number(argv[2]));
  if (!i) { err("no such issue\\n"); exit(1); }
  out(JSON.stringify({ state: i.state ?? "CLOSED", createdAt: created(i) }));
} else if (argv[0] === "issue" && argv[1] === "list" && flag("--repo") === failingList) {
  out(notFound.stdout); err(notFound.stderr); exit(notFound.status);
} else if (argv[0] === "issue" && argv[1] === "list" && argv.includes("--label")) {
  const closedOnly = flag("--state") === "closed";
  const from = argv.includes("--search") ? Date.parse(flag("--search").match(/^created:>=(\\S+)$/)[1]) : -Infinity;
  out(JSON.stringify(inRepo.filter((i) => (i.labels ?? []).includes(flag("--label")) && (!closedOnly || i.closedAt) && Date.parse(created(i)) >= from).map(row)));
} else if (argv[0] === "issue" && argv[1] === "list" && flag("--state") === "closed") {
  out(JSON.stringify(inRepo.filter((i) => i.closedAt).map(row)));
} else { err("unrouted: " + argv.join(" ") + "\\n"); exit(1); }
`;
const serveGh = installGhStubServer(GH_HANDLER);

let home = "";
afterEach(() => {
	if (home) fs.rmSync(home, { recursive: true, force: true });
	home = "";
});

interface Issue {
	number: number;
	repo?: string;
	title: string;
	state?: "OPEN" | "CLOSED";
	body?: string;
	createdAt?: string;
	closedAt?: string;
	labels?: string[];
	comments?: string[];
}

interface Upstream {
	commits: Record<
		string,
		{
			sha: string;
			at: string;
			message: string;
			files?: string[];
			patches?: Record<string, string>;
		}[]
	>;
	logs: Record<string, string>;
	tags: Record<
		string,
		{ name: string; sha: string; at: string; source: string }[]
	>;
}

function fixtureRepo(
	root: string,
	tracker: string,
	upstream: Upstream,
	codeRepo?: string,
) {
	emptyRepo.instantiate(root);
	fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, tracker, ...(codeRepo && { codeRepo }) }),
	);
	const code = codeRepo ?? tracker;
	upstream.commits[code] ??= [];
	const main = upstream.commits[code];
	const commit = (message: string, day: number, files?: string[]) => {
		const sha = createHash("sha1")
			.update(`${code} ${main.length} ${message}`)
			.digest("hex");
		main.push({ sha, at: d(day), message, ...(files && { files }) });
		return sha;
	};
	const gitAt = (day: number) => {
		const at = d(day);
		const env = {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@t",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@t",
			GIT_AUTHOR_DATE: at,
			GIT_COMMITTER_DATE: at,
		};
		return (args: string[]) =>
			execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env });
	};
	return {
		root,
		commit,
		signatureLine(n: number, extra: Record<string, unknown> = {}) {
			upstream.logs[code] = `${upstream.logs[code] ?? ""}${JSON.stringify({
				issue: `${tracker}#${n}`,
				filedAt: d(FILED),
				signature: SIG,
				prediction: "the boom stops",
				case: { session: "s", line: 1 },
				...extra,
			})}\n`;
			commit("Log a signature", FILED);
		},
		localRef(day: number) {
			const git = gitAt(day);
			git(["commit", "-q", "--allow-empty", "-m", "Local only"]);
			git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
		},
		realCommit(
			message: string,
			day: number,
			tree: Record<string, string>,
			patches: Record<string, string>,
		) {
			const git = gitAt(day);
			for (const [rel, text] of Object.entries(tree)) {
				fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
				fs.writeFileSync(path.join(root, rel), text);
			}
			git(["add", "--", ...Object.keys(tree)]);
			git(["commit", "-q", "-m", message]);
			const sha = git(["rev-parse", "HEAD"]).trim();
			main.push({
				sha,
				at: d(day),
				message,
				files: Object.keys(patches),
				patches,
			});
			return sha;
		},
	};
}

function scratch() {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "outcome-review-"));
	const upstream: Upstream = { commits: {}, logs: {}, tags: {} };
	const main = fixtureRepo(path.join(home, "repo"), TRACKER, upstream);
	const { root } = main;
	fs.mkdirSync(path.join(root, "docs", "data"), { recursive: true });
	const seats = [path.join(home, "seat1"), path.join(home, "seat2")];
	const issues: Issue[] = [];
	const tmp = path.join(home, "tmp");
	fs.mkdirSync(tmp);

	return {
		root,
		seats,
		issues,
		commit: (message: string, day: number, files?: string[]) =>
			main.commit(message, day, files),
		signatureLine: main.signatureLine,
		realCommit: main.realCommit,
		plugin(name: string) {
			fs.mkdirSync(path.join(root, ".claude-plugin"), { recursive: true });
			fs.writeFileSync(
				path.join(root, ".claude-plugin", "plugin.json"),
				JSON.stringify({ name }),
			);
		},
		release(name: string, day: number, source: string) {
			upstream.tags[TRACKER] ??= [];
			upstream.tags[TRACKER].push({
				name,
				sha: createHash("sha1").update(name).digest("hex"),
				at: d(day),
				source,
			});
		},
		adopterSession(
			name: string,
			id: string,
			day: number,
			{ hits = 0, installed }: { hits?: number; installed?: string } = {},
		) {
			const r = transcriptRecords(d(day));
			writeTranscript(
				path.join(seats[0], "projects", `-${name}`, `${id}.jsonl`),
				r.founder("go"),
				...(installed
					? [
							r.assistant(
								`ran /h/.claude/plugins/cache/mkt/wfc/${installed}/scripts/x.js`,
							),
						]
					: []),
				...Array.from({ length: hits }, () => r.toolResult("BOOM again")),
				r.assistant("done"),
			);
		},
		adopter(name: string, tracker: string, codeRepo?: string) {
			const repo = fixtureRepo(
				path.join(home, name),
				tracker,
				upstream,
				codeRepo,
			);
			const dir = path.join(seats[0], "projects", `-${name}`);
			fs.mkdirSync(dir, { recursive: true });
			writeTranscript(
				path.join(dir, `${name}-s.jsonl`),
				JSON.stringify({
					type: "user",
					cwd: path.join(repo.root, "src"),
					timestamp: d(1),
					message: { role: "user", content: "go" },
				}),
			);
			return repo;
		},
		session(
			id: string,
			day: number,
			hits: number,
			{
				seat = 0,
				subHits = 0,
				word = "BOOM",
			}: { seat?: number; subHits?: number; word?: string } = {},
		) {
			const dir = path.join(seats[seat], "projects", "-repo");
			fs.mkdirSync(dir, { recursive: true });
			const r = transcriptRecords(d(day));
			writeTranscript(
				path.join(dir, `${id}.jsonl`),
				r.founder("go"),
				...Array.from({ length: hits }, () => r.toolResult(`${word} again`)),
				r.assistant("done"),
			);
			if (subHits) {
				const sub = path.join(dir, id, "subagents");
				fs.mkdirSync(sub, { recursive: true });
				writeTranscript(
					path.join(sub, "agent-a1.jsonl"),
					...Array.from({ length: subHits }, () => r.toolResult(word)),
				);
			}
		},
		runLine(line: Record<string, unknown>) {
			fs.appendFileSync(
				path.join(root, "docs", "data", "retro-runs.jsonl"),
				`${JSON.stringify({ mode: "weekly", date: "2026-06-01", ...line })}\n`,
			);
		},
		sinces: () => {
			const r = readText(path.join(home, "sinces"));
			return r.state === "read" ? r.data.trim().split("\n") : [];
		},
		run({
			failingView = false,
			failingList = "",
			failingCommits = "",
			failingLog = "",
			failingPaths = [],
			failingTags = false,
			cli = false,
		}: {
			failingView?: boolean;
			failingList?: string;
			failingCommits?: string;
			failingLog?: string;
			failingPaths?: string[];
			failingTags?: boolean;
			cli?: boolean;
		} = {}) {
			fs.writeFileSync(
				path.join(home, "gh-fixture.json"),
				JSON.stringify({
					issues,
					upstream,
					failingView,
					failingList,
					failingCommits,
					failingLog,
					failingPaths,
					failingTags,
				}),
			);
			if (!cli) {
				vi.stubEnv("TMPDIR", tmp);
				const { report, code } = review({
					root,
					seats,
					nowMs: Date.parse(NOW),
					tracker: TRACKER,
					run: buildHandlerPort(GH_HANDLER, {
						env: { GH_STUB_DIR: home },
						cwd: root,
					}),
				});
				return { status: code, out: JSON.parse(JSON.stringify(report)) };
			}
			const { env } = serveGh(home);
			const r = runInProcess(
				SCRIPT,
				[
					"--json",
					"--now",
					NOW,
					"--root",
					root,
					...seats.flatMap((s) => ["--config-dir", s]),
				],
				{
					env: {
						...process.env,
						...env,
						CLAUDE_PROJECT_DIR: root,
						TMPDIR: tmp,
					},
				},
			);
			return { status: r.status, out: JSON.parse(r.stdout) };
		},
	};
}

type Fixture = ReturnType<typeof scratch>;

function baselineOfOne(f: Fixture) {
	for (const [i, day] of [21, 23, 25, 27].entries()) f.session(`b${i}`, day, 1);
}

function fixedFinding(f: Fixture) {
	f.issues.push({ number: 1, title: "BOOM in the lander" });
	f.signatureLine(1);
	return f.commit("Stop the boom (#1)", FIXED);
}

function afterFix(f: Fixture, n: number, hits: number, from = 0) {
	for (let i = 0; i < n; i++)
		f.session(`a${from + i}`, FIXED + 1 + from + i, hits);
}

const outcome = (
	out: { outcomes: { finding: string; why?: string; expected?: number }[] },
	n = 1,
) => out.outcomes.find((o) => o.finding === `${TRACKER}#${n}`);

describe("measure-outcome-review.js", () => {
	it("waits on an open finding, an unfixed one, and a fix under a week old", () => {
		const f = scratch();
		f.commit("Initial", 1);
		f.issues.push(
			{ number: 1, title: "a", state: "OPEN" },
			{ number: 2, title: "b" },
			{ number: 3, title: "c" },
		);
		for (const n of [1, 2, 3]) f.signatureLine(n);
		f.commit("Stop c (#3)", 56);
		const { status, out } = f.run({ cli: true });
		expect(status).toBe(0);
		expect(outcome(out, 1)).toMatchObject({
			verdict: "waiting",
			why: "the finding is open",
		});
		expect(outcome(out, 2)).toMatchObject({
			verdict: "waiting",
			fixSha: null,
			why: "no commit on main cites it",
		});
		expect(outcome(out, 3)).toMatchObject({
			verdict: "waiting",
			fixAt: d(56),
			why: `first reading from ${d(63).slice(0, 10)}`,
		});
	});

	it("takes no commit touching only docs/data/ records as a finding's fix, and still takes one changing a data file code reads (#7374)", () => {
		const f = scratch();
		f.issues.push(
			{ number: 1, title: "a" },
			{ number: 2, title: "b" },
			{ number: 3, title: "c" },
			{ number: 4, title: "d" },
		);
		for (const n of [1, 2, 3, 4]) f.signatureLine(n);
		const records = ["docs/data/outcome-signatures.jsonl"];
		f.commit("Record #1's fault signature", FILED, records);
		const fix = f.commit("Stop b (#2)", FIXED);
		f.commit("Log #2's fault signature", FIXED + 5, [
			...records,
			"docs/data/claim-to-close-baseline-2026-12-01/rows.json",
		]);
		const input = f.commit("Price c's session (#3)", FIXED, [
			"docs/data/session-cost-table.json",
		]);
		const mixed = f.commit("Stop d (#4)", FIXED, [
			...records,
			"scripts/fix.js",
		]);
		const { out } = f.run();
		expect(outcome(out, 1)).toMatchObject({
			verdict: "waiting",
			fixSha: null,
			why: "no commit on main cites it",
		});
		expect(outcome(out, 2)).toMatchObject({ fixSha: fix, fixAt: d(FIXED) });
		expect(outcome(out, 3)).toMatchObject({ fixSha: input });
		expect(outcome(out, 4)).toMatchObject({ fixSha: mixed });
	});

	it("takes a later commit changing only tests as a finding's fix only where no commit changing code cites it (#7532)", () => {
		const f = scratch();
		f.issues.push({ number: 1, title: "a" }, { number: 2, title: "b" });
		for (const n of [1, 2]) f.signatureLine(n);
		const fix = f.commit("Stop a (#1)", FIXED);
		f.commit("Assert a's new wording (#1)", FIXED + 5, [
			"scripts/fix.test.ts",
			"scripts/lib/fix-testkit.ts",
			"docs/data/outcome-signatures.jsonl",
		]);
		const flaky = f.commit("Steady b's test (#2)", FIXED, [
			"scripts/lib/test_b.py",
		]);
		f.commit("Assert b again (#2)", FIXED - 2, ["scripts/b.test.ts"]);
		const { out } = f.run();
		expect(outcome(out, 1)).toMatchObject({ fixSha: fix, fixAt: d(FIXED) });
		expect(outcome(out, 2)).toMatchObject({ fixSha: flaky });
	});

	it("takes the commit whose subject's closing ticket list names a finding over later ones citing it elsewhere (#7379)", () => {
		const f = scratch();
		f.issues.push({ number: 1, title: "a" }, { number: 2, title: "b" });
		for (const n of [1, 2]) f.signatureLine(n);
		const fix = f.commit("Stop a (#1)", FIXED);
		f.commit("Cut #1's evidence to the ticket", FIXED + 1);
		f.commit(
			"Re-read a's floor (#5)\n\nUnder the rate #1's floor admitted.",
			FIXED + 3,
		);
		const named = f.commit("Tune b (#7, #2)", FIXED - 1);
		f.commit("Tune b again\n\nAs #2 asked.", FIXED + 2);
		const { out } = f.run();
		expect(outcome(out, 1)).toMatchObject({ fixSha: fix, fixAt: d(FIXED) });
		expect(outcome(out, 2)).toMatchObject({ fixSha: named });
	});

	it("holds a finding waiting, and its tracker's misses unread, and exits 1, where a citing commit's paths will not read (#7374)", () => {
		const f = scratch();
		f.issues.push(
			{ number: 1, title: "a" },
			{
				number: 20,
				title: "Lander loses a ref",
				createdAt: d(50),
				closedAt: d(56),
				labels: ["bug"],
			},
		);
		f.signatureLine(1);
		const sha = f.commit("Record #1's fault signature", FILED, [
			"docs/data/outcome-signatures.jsonl",
		]);
		const miss = f.commit("Keep the ref (#20)", 56);
		const { status, out } = f.run({ failingPaths: [sha, miss] });
		const why = `${TRACKER} ${sha.slice(0, 9)}'s paths unread: `;
		expect(status).toBe(1);
		expect(outcome(out, 1)).toMatchObject({ verdict: "waiting", fixSha: null });
		expect(outcome(out, 1)?.why).toContain(why);
		expect(out.missesUnread).toEqual([TRACKER]);
	});

	it("keeps a fix whose count fell to zero against 3 expected", () => {
		const f = scratch();
		baselineOfOne(f);
		const sha = fixedFinding(f);
		afterFix(f, 5, 0);
		const { status, out } = f.run();
		expect(status).toBe(0);
		expect(outcome(out)).toMatchObject({
			verdict: "keep",
			fixSha: sha,
			fixAt: d(FIXED),
			sessions: 3,
			observed: 0,
			expected: 3,
			baseline: { count: 4, sessions: 4 },
			guardrails: { reverts: [], followOns: [] },
			unwindIssue: null,
			late: false,
		});
	});

	it("leaves a session before the baseline week out of the baseline", () => {
		const f = scratch();
		baselineOfOne(f);
		f.session("early", 20, 3);
		fixedFinding(f);
		afterFix(f, 5, 0);
		const { status, out } = f.run();
		expect(status).toBe(0);
		expect(outcome(out)).toMatchObject({ baseline: { count: 4, sessions: 4 } });
	});

	it("unwinds a fix whose count did not fall", () => {
		const f = scratch();
		baselineOfOne(f);
		fixedFinding(f);
		afterFix(f, 3, 1);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "unwind",
			observed: 3,
			expected: 3,
			why: "did not fall",
		});
		expect(out.unwinds.file.map((u: { finding: string }) => u.finding)).toEqual(
			[`${TRACKER}#1`],
		);
	});

	function extendedOnce() {
		const f = scratch();
		baselineOfOne(f);
		fixedFinding(f);
		afterFix(f, 3, 0);
		f.session("a-hit", FIXED + 1, 1);
		const first = f.run().out;
		expect(outcome(first)).toMatchObject({
			verdict: "extend",
			sessions: 3,
			observed: 1,
		});
		f.runLine({ outcomes: [outcome(first)] });
		return f;
	}

	it("reads an extended finding again over every session since its fix, keeping it where the count fell", () => {
		const f = extendedOnce();
		afterFix(f, 5, 0, 3);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "keep",
			sessions: 9,
			observed: 1,
			expected: 9,
			window: { start: d(FIXED), end: NOW },
		});
	});

	it("unwinds an extended finding read inconclusive a second time, over the grown window", () => {
		const f = extendedOnce();
		afterFix(f, 5, 1, 3);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "unwind",
			sessions: 9,
			observed: 6,
			expected: 9,
		});
		expect(outcome(out)?.why).toMatch(/inconclusive a second time/);
	});

	it("extends where the sessions run out before 3 expected", () => {
		const f = scratch();
		baselineOfOne(f);
		fixedFinding(f);
		afterFix(f, 2, 0);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "extend",
			sessions: 2,
			expected: 2,
			window: { start: d(FIXED), end: NOW },
		});
	});

	it("unwinds on a revert or a bug follow-on, whatever the counts", () => {
		const f = scratch();
		baselineOfOne(f);
		const sha = fixedFinding(f);
		afterFix(f, 5, 0);
		const revert = f.commit(
			`Revert "Stop the boom (#1)"\n\nThis reverts commit ${sha}.`,
			FIXED + 3,
		);
		f.issues.push(
			{
				number: 9,
				title: "lander hangs",
				labels: ["bug"],
				body: `Since ${sha.slice(0, 8)} the lander hangs.\n\n**Caused by:** ${sha.slice(0, 8)}`,
				createdAt: d(FIXED + 2),
			},
			{
				number: 10,
				title: "older",
				labels: ["bug"],
				body: `**Caused by:** ${sha}`,
				createdAt: d(FIXED - 1),
			},
		);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "unwind",
			observed: 0,
			why: "guardrail harm",
			guardrails: { reverts: [revert], followOns: [`${TRACKER}#9`] },
		});
		expect(out.unwinds.file[0]).toMatchObject({ harm: true, fixSha: sha });
	});

	const buildRedMain = (sha: string, n: number, comments: string[]) => ({
		number: n,
		title: "The scheduled full-suite run is red on main",
		labels: ["bug", "ci-red"],
		body: [
			"Filed automatically by `scripts/report-red-suite.js`.",
			"",
			"## The red run",
			"",
			`- **Head sha:** \`${sha}\``,
			"",
			"```",
			`1 commit(s) since the last green run, 48a2308..${sha.slice(0, 7)}:`,
			"",
			`  ${sha.slice(0, 9)}  Stop the boom (#1)`,
			"```",
		].join("\n"),
		createdAt: d(FIXED + 3),
		comments,
	});

	it("counts no citation of the fix or finding, and no exonerated red-`main` ticket (#5781)", () => {
		const f = scratch();
		baselineOfOne(f);
		const sha = fixedFinding(f);
		afterFix(f, 5, 0);
		f.issues.push(
			{
				number: 9,
				title: "Fit the pre-commit gates under their hook budget",
				labels: ["bug"],
				body: `Waiting on load is banned (#1, ${sha.slice(0, 9)}), so the gates must fit.`,
				createdAt: d(FIXED + 2),
			},
			{
				number: 11,
				title: "`main` is red: failures the queue lander blames on no member",
				labels: ["bug", "origin:ci-red"],
				body: `## What to build\n\n- Main: \`${sha}\`\n\nFailing:\n- \`scripts/lib/pypi-registry.contract.test.ts\`\n`,
				createdAt: d(FIXED + 2),
			},
			buildRedMain(sha, 10, [
				`## Triage\n\nNeither commit in the range (${sha.slice(0, 9)}) touches the shell-guard files.`,
			]),
		);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "keep",
			guardrails: { reverts: [], followOns: [] },
		});
	});

	it("counts a red-`main` ticket whose comment carries a cause line naming the fix (#5781)", () => {
		const f = scratch();
		baselineOfOne(f);
		const sha = fixedFinding(f);
		afterFix(f, 5, 0);
		f.issues.push(
			buildRedMain(sha, 10, [
				"## Triage\n\nBisected the range.",
				`**Caused by:** ${sha.slice(0, 9)}`,
			]),
		);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "unwind",
			why: "guardrail harm",
			guardrails: { reverts: [], followOns: [`${TRACKER}#10`] },
		});
	});

	it("counts a body cause line by a 7-hex prefix, and none naming another commit, filed before the fix or on the finding (#5781)", () => {
		const f = scratch();
		baselineOfOne(f);
		f.issues.push({ number: 2, title: "older finding" });
		f.signatureLine(2);
		f.commit("Stop the older (#2)", FIXED - 2);
		const sha = fixedFinding(f);
		const other = f.commit("Another change", FIXED + 1);
		afterFix(f, 5, 0);
		const finding = f.issues.findIndex((i) => i.number === 1);
		f.issues[finding] = {
			...f.issues[finding],
			labels: ["bug"],
			comments: [`**Caused by:** ${sha}`],
			createdAt: d(FIXED + 2),
		};
		f.issues.push(
			{
				number: 9,
				title: "lander hangs",
				labels: ["bug"],
				body: `**Caused by:** ${sha.slice(0, 7)}`,
				createdAt: new Date(Date.parse(d(FIXED)) + 3_600_000).toISOString(),
			},
			{
				number: 10,
				title: "queue stalls",
				labels: ["bug"],
				body: `**Caused by:** ${other.slice(0, 9)}`,
				createdAt: d(FIXED + 2),
			},
			{
				number: 11,
				title: "older",
				labels: ["bug"],
				body: "Seen before the fix.",
				comments: [`**Caused by:** ${sha}`],
				createdAt: d(FIXED - 1),
			},
		);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "unwind",
			guardrails: { reverts: [], followOns: [`${TRACKER}#9`] },
		});
	});

	it("reads no follow-on past search's result cap, saying so (#5782)", () => {
		const f = scratch();
		baselineOfOne(f);
		fixedFinding(f);
		afterFix(f, 5, 0);
		for (let n = 100; n < 100 + SEARCH_CAP; n++)
			f.issues.push({
				number: n,
				title: "noise",
				labels: ["bug"],
				createdAt: d(FIXED + 1),
			});
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "waiting",
			why: `follow-ons unread: ${TRACKER}: bug issues unread: ${SEARCH_CAP} created since ${d(FIXED)} reach search's ${SEARCH_CAP}-result cap`,
		});
	});

	function callFinding() {
		const f = scratch();
		const callSession = (
			id: string,
			day: number,
			commands: string[],
			{ project = "-repo", cwd = f.root } = {},
		) => {
			const dir = path.join(f.seats[0], "projects", project);
			fs.mkdirSync(dir, { recursive: true });
			const r = transcriptRecords(d(day));
			writeTranscript(
				path.join(dir, `${id}.jsonl`),
				JSON.stringify({ ...JSON.parse(r.founder("go")), cwd }),
				...commands.map((c, i) => JSON.stringify(buildBashCall(c, `t${i}`))),
				r.assistant("done"),
			);
		};
		for (const [i, day] of [21, 23, 25, 27].entries())
			callSession(`b${i}`, day, ["echo BOOM"]);
		f.issues.push({ number: 1, title: "BOOM in the lander" });
		f.signatureLine(1, {
			signature: { ...SIG, scope: "main", reads: "call", tool: "Bash" },
		});
		f.commit("Stop the boom (#1)", FIXED);
		return { f, callSession };
	}

	const ClosingCall =
		"echo BOOM; node scripts/resolve-ticket.js 1 --comment-file c.md";

	it("counts no call that names the finding's own issue, such as its close quoting the fault (#5777)", () => {
		const { f, callSession } = callFinding();
		for (let i = 0; i < 5; i++)
			callSession(`a${i}`, FIXED + 1 + i, [
				"cat > c.md <<'EOF'\nStopped the BOOM (#1).\nEOF",
				`gh issue view 1 | grep BOOM; echo BOOM ${TRACKER}#1`,
				ClosingCall,
			]);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			verdict: "keep",
			baseline: { count: 4, sessions: 4 },
			observed: 0,
		});
	});

	it("still counts a call naming the same number in another tracker's session (#5777)", () => {
		const { f, callSession } = callFinding();
		const adopter = f.adopter("m", ADOPTER_TRACKER);
		callSession("a-other", FIXED + 1, [ClosingCall], {
			project: "-m",
			cwd: path.join(adopter.root, "src"),
		});
		for (let i = 0; i < 2; i++)
			callSession(`a${i}`, FIXED + 2 + i, [ClosingCall]);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({ sessions: 3, observed: 1 });
	});

	it("counts no read of a signature record whose pattern matches itself, only the fault (#7542)", () => {
		const f = scratch();
		baselineOfOne(f);
		fixedFinding(f);
		afterFix(f, 1, 0);
		const row = `{"issue":"${TRACKER}#1","signature":${JSON.stringify(SIG)},"prediction":"no BOOM"}`;
		f.session("a-log", FIXED + 2, 3, {
			word: `     3\t${row}\n+${row}\n${row.slice(0, 60)}`,
		});
		f.session("a-live", FIXED + 3, 1, { word: `${row}\nBOOM` });
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			sessions: 3,
			observed: 1,
			expected: 3,
		});
	});

	it("counts no tracker read quoting the fault, only a result holding other output (#7673)", () => {
		const f = scratch();
		baselineOfOne(f);
		fixedFinding(f);
		afterFix(f, 1, 0);
		const dir = path.join(f.seats[0], "projects", "-repo");
		const ran = (id: string, day: number, command: string) => {
			const r = transcriptRecords(d(day));
			writeTranscript(
				path.join(dir, `${id}.jsonl`),
				r.founder("go"),
				JSON.stringify(buildBashCall(command)),
				r.toolResult("BOOM again"),
				r.assistant("done"),
			);
		};
		ran("a-view", FIXED + 2, "gh issue view 1 --comments | grep BOOM");
		ran("a-live", FIXED + 3, "gh issue view 1; node scripts/check.js");
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			sessions: 3,
			observed: 1,
			expected: 3,
		});
	});

	it("grows the window until the baseline predicts 3", () => {
		const f = scratch();
		for (const [i, day] of [21, 23, 25, 27].entries())
			f.session(`b${i}`, day, i < 2 ? 1 : 0);
		fixedFinding(f);
		afterFix(f, 8, 0);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			sessions: 6,
			expected: 3,
			baseline: { count: 2, sessions: 4 },
			window: {
				start: d(FIXED),
				end: new Date(Date.parse(d(FIXED + 6)) + 1000).toISOString(),
			},
		});
	});

	it("never reads the trigger week into the baseline", () => {
		const f = scratch();
		baselineOfOne(f);
		f.session("t0", 29, 9);
		f.session("t1", 33, 9);
		f.session("t2", FILED - 7, 9);
		fixedFinding(f);
		afterFix(f, 3, 0);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			baseline: { count: 4, sessions: 4 },
		});
	});

	it("counts a session in two seats once, with its subagents folded in", () => {
		const f = scratch();
		baselineOfOne(f);
		f.session("b0", 21, 1, { seat: 1 });
		f.session("b4", 26, 0, { subHits: 2 });
		fixedFinding(f);
		afterFix(f, 5, 0);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({
			baseline: { count: 6, sessions: 5 },
		});
	});

	it("reads a finding in both records once, with the run record's baseline", () => {
		const f = scratch();
		fixedFinding(f);
		f.runLine({
			findings: [
				{
					issue: `${TRACKER}#1`,
					class: "NEW",
					cites: "#0",
					signature: SIG,
					baseline: { count: 3, sessions: 3 },
					prediction: "stops",
				},
			],
		});
		afterFix(f, 4, 0);
		const { out } = f.run();
		expect(out.outcomes).toHaveLength(1);
		expect(outcome(out)).toMatchObject({
			verdict: "keep",
			sessions: 3,
			baseline: { count: 3, sessions: 3 },
		});
	});

	it("works a rare fault's rate out from its stored counts, never as 0", () => {
		const f = scratch();
		fixedFinding(f);
		f.runLine({
			findings: [
				{
					issue: `${TRACKER}#1`,
					signature: SIG,
					baseline: { count: 1, sessions: 3000 },
				},
			],
		});
		afterFix(f, 3, 0);
		const o = outcome(f.run().out);
		expect(o).toMatchObject({ verdict: "extend", sessions: 3 });
		expect(o?.expected).toBeCloseTo(0.001, 9);
	});

	it("reports late findings apart and lists settled ones without reading them", () => {
		const f = scratch();
		baselineOfOne(f);
		fixedFinding(f);
		f.issues.push({ number: 2, title: "late one" });
		f.signatureLine(2, { late: true });
		f.commit("Stop the other (#2)", FIXED);
		f.issues.push({ number: 3, title: "kept" });
		f.signatureLine(3);
		f.runLine({ outcomes: [{ finding: `${TRACKER}#3`, verdict: "keep" }] });
		afterFix(f, 5, 0);
		const { out } = f.run();
		expect(outcome(out, 2)).toMatchObject({ verdict: "keep", late: true });
		expect(outcome(out, 1)).toMatchObject({ late: false });
		expect(outcome(out, 3)).toBeUndefined();
		expect(out.settled).toEqual([
			{ finding: `${TRACKER}#3`, verdict: "keep", late: false },
		]);
	});

	it("holds a finding whose fix took the only text its signature needs out of the tree (#7812)", () => {
		const f = scratch();
		baselineOfOne(f);
		f.issues.push({ number: 1, title: "BOOM in the lander" });
		f.signatureLine(1, { signature: REWORDED });
		const sha = f.realCommit(
			"Stop the boom (#1)",
			FIXED,
			{ "scripts/fix.js": 'say("BANG again")\n' },
			REWORD_PATCH,
		);
		afterFix(f, 5, 0);
		const { out } = f.run();
		expect(outcome(out)).toMatchObject({ verdict: "waiting", fixSha: sha });
		expect(outcome(out)?.why).toContain(
			'its fix removed "BOOM again", text the signature needs',
		);
		expect(outcome(out)?.why).toContain("--resign");
	});

	it("reads a finding whose fix removed its text from one file while another still holds it (#7812)", () => {
		const f = scratch();
		baselineOfOne(f);
		f.issues.push({ number: 1, title: "BOOM in the lander" });
		f.signatureLine(1, { signature: REWORDED });
		f.realCommit(
			"Stop the boom (#1)",
			FIXED,
			{
				"scripts/fix.js": 'say("BANG again")\n',
				"scripts/other.js": 'say("BOOM again")\n',
			},
			REWORD_PATCH,
		);
		afterFix(f, 5, 0);
		expect(outcome(f.run().out)).toMatchObject({ verdict: "keep" });
	});

	it("holds it where only a record or a test still carries the text, and lifts the hold once re-signed after the fix (#7812)", () => {
		const f = scratch();
		baselineOfOne(f);
		f.issues.push(
			{ number: 1, title: "BOOM in the lander" },
			{ number: 2, title: "BOOM in the queue" },
		);
		f.signatureLine(1, { signature: REWORDED });
		f.signatureLine(2, { signature: REWORDED, resignedAt: d(FIXED + 2) });
		const tree = {
			"scripts/fix.js": 'say("BANG again")\n',
			"docs/data/outcome-signatures.jsonl": '{"pattern":"BOOM again"}\n',
			"scripts/fix.test.ts": 'expect(out).not.toContain("BOOM again");\n',
		};
		const one = f.realCommit("Stop the boom (#1)", FIXED, tree, REWORD_PATCH);
		const two = f.realCommit(
			"Stop the queue boom (#2)",
			FIXED,
			{ ...tree, "scripts/queue.js": "drain()\n" },
			REWORD_PATCH,
		);
		afterFix(f, 5, 0);
		const { out } = f.run();
		expect(outcome(out, 1)).toMatchObject({ verdict: "waiting", fixSha: one });
		expect(outcome(out, 1)?.why).toContain("its fix removed");
		expect(outcome(out, 2)).toMatchObject({ verdict: "keep", fixSha: two });
	});

	const zeroBaseline = (f: Fixture) => {
		for (const [i, day] of [21, 23, 25, 27].entries())
			f.session(`b${i}`, day, 0);
		f.issues.push({ number: 1, title: "BOOM in the lander" });
		f.signatureLine(1, { signature: REWORDED });
	};

	it("holds a zero baseline unmeasurable, with no unwind, where its text reached main only after the window opened (#7830)", () => {
		const f = scratch();
		zeroBaseline(f);
		f.runLine({ outcomes: [{ finding: `${TRACKER}#1`, verdict: "extend" }] });
		f.realCommit("Start", 5, { "scripts/guard.js": "guard()\n" }, {});
		const sha = f.realCommit(
			"Stop the boom (#1)",
			FIXED,
			{ "scripts/fix.js": 'say("BOOM again")\n' },
			{},
		);
		afterFix(f, 5, 1);
		const { status, out } = f.run();
		expect(status).toBe(0);
		expect(outcome(out)).toMatchObject({
			verdict: "waiting",
			fixSha: sha,
			baseline: { count: 0, sessions: 4 },
		});
		expect(outcome(out)?.why).toContain("baseline unmeasurable");
		expect(outcome(out)?.why).toContain('"BOOM again"');
	});

	it("holds a zero baseline stored at filing the same way (#7830)", () => {
		const f = scratch();
		f.issues.push({ number: 1, title: "BOOM in the lander" });
		f.signatureLine(1, {
			signature: REWORDED,
			baseline: { count: 0, sessions: 605 },
		});
		f.realCommit("Start", 5, { "scripts/guard.js": "guard()\n" }, {});
		f.realCommit(
			"Stop the boom (#1)",
			FIXED,
			{ "scripts/fix.js": 'say("BOOM again")\n' },
			{},
		);
		afterFix(f, 5, 0);
		const o = outcome(f.run().out);
		expect(o).toMatchObject({ verdict: "waiting" });
		expect(o?.why).toContain("baseline unmeasurable");
	});

	it("reads a zero baseline as before where its text was on main when the window opened (#7830)", () => {
		const f = scratch();
		zeroBaseline(f);
		f.realCommit("Say it", 10, { "scripts/fix.js": 'say("BOOM again")\n' }, {});
		f.realCommit(
			"Stop the boom (#1)",
			FIXED,
			{ "scripts/guard.js": "guard()\n" },
			{},
		);
		afterFix(f, 5, 0);
		expect(outcome(f.run().out)).toMatchObject({
			verdict: "extend",
			baseline: { count: 0, sessions: 4 },
		});
	});

	it("reads a finding whose signature text was built at run time, found in neither tree (#7830)", () => {
		const f = scratch();
		zeroBaseline(f);
		f.realCommit(
			"Stop the boom (#1)",
			FIXED,
			{ "scripts/fix.js": 'say(loud + " again")\n' },
			{},
		);
		afterFix(f, 5, 0);
		expect(outcome(f.run().out)).toMatchObject({ verdict: "extend" });
	});

	it("reads a re-signed finding again, past a verdict a run line gave before the re-sign (#7812)", () => {
		const f = scratch();
		baselineOfOne(f);
		f.issues.push({ number: 1, title: "BOOM in the lander" });
		f.signatureLine(1, { resignedAt: d(50) });
		f.issues.push({ number: 2, title: "settled after its re-sign" });
		f.signatureLine(2, { resignedAt: d(20) });
		f.commit("Stop the boom (#1)", FIXED);
		f.runLine({
			outcomes: [
				{ finding: `${TRACKER}#1`, verdict: "unwind" },
				{ finding: `${TRACKER}#2`, verdict: "keep" },
			],
		});
		afterFix(f, 5, 0);
		const { out } = f.run();
		expect(outcome(out, 1)).toMatchObject({ verdict: "keep" });
		expect(out.settled).toEqual([
			{ finding: `${TRACKER}#2`, verdict: "keep", late: false },
		]);
	});

	it("files at most 5 unwinds, harm first, carrying the rest and the prior backlog", () => {
		const f = scratch();
		baselineOfOne(f);
		const fixes: Record<number, string> = {};
		for (let n = 1; n <= 7; n++) {
			f.issues.push({ number: n, title: `fault ${n}` });
			f.signatureLine(n);
			fixes[n] = f.commit(`Stop fault ${n} (#${n})`, FIXED);
		}
		f.issues.push({
			number: 30,
			title: "fault 6 again",
			labels: ["bug"],
			body: `**Caused by:** ${fixes[6]}`,
			createdAt: d(FIXED + 1),
		});
		f.runLine({
			outcomes: [
				{
					finding: `${TRACKER}#99`,
					verdict: "unwind",
					fixSha: "abc",
					observed: 9,
					expected: 3,
					guardrails: { reverts: [], followOns: [] },
				},
			],
			outcomeStep: { tokens: 1000, misses: 0, backlog: [`${TRACKER}#99`] },
		});
		afterFix(f, 3, 1);
		const { out } = f.run();
		const refs = (rows: { finding: string }[]) => rows.map((r) => r.finding);
		expect(out.unwinds.file).toHaveLength(5);
		expect(refs(out.unwinds.file)).toEqual([
			`${TRACKER}#6`,
			`${TRACKER}#99`,
			`${TRACKER}#1`,
			`${TRACKER}#2`,
			`${TRACKER}#3`,
		]);
		expect(refs(out.unwinds.carried)).toEqual([
			`${TRACKER}#4`,
			`${TRACKER}#5`,
			`${TRACKER}#7`,
		]);
		expect(out.outcomeStep.backlog).toEqual(refs(out.unwinds.carried));
		expect(out.unwinds.file[1]).toMatchObject({ carriedIn: true });
	});

	it("keeps a carried backlog entry past the cap rather than dropping it", () => {
		const f = scratch();
		f.commit("Initial", 1);
		const backlog = Array.from(
			{ length: 17 },
			(_, i) => `${TRACKER}#${100 + i}`,
		);
		f.runLine({ outcomeStep: { tokens: 1, misses: 0, backlog } });
		const { out } = f.run();
		expect(out.unwinds.file).toHaveLength(5);
		expect(out.outcomeStep.backlog).toHaveLength(12);
		expect(out.flipDue).toMatchObject({ due: true });
		expect(out.flipDue.why).toMatch(/carried backlog 12 is over 10/);
	});

	describe("the miss backstop and its confirm list (#5031)", () => {
		const closer =
			(f: Fixture) =>
			(
				n: number,
				title: string,
				day: number,
				{ labels = [] as string[], createdOn = 50 } = {},
			) =>
				f.issues.push({
					number: n,
					title,
					createdAt: d(createdOn),
					closedAt: d(day),
					labels,
				});
		const issues = (list: { issue: string }[]) => list.map((m) => m.issue);

		it("lists undeclared landed fault-shaped closes as misses, and session-declared bug closes as no-fault bugs", () => {
			const f = scratch();
			f.commit("Initial", 1);
			const closed = closer(f);
			closed(20, "Lander loses a ref", 56, { labels: ["bug"] });
			closed(21, "Add a lander dashboard", 57);
			closed(22, "Add a panel", 57);
			closed(23, "No commit for this", 57, { labels: ["bug"] });
			closed(24, "Signed already", 57, { labels: ["bug"] });
			closed(25, "Closed too long ago", 49, { labels: ["bug"] });
			closed(26, "Fix the dropped queue ref", 57, {
				labels: ["origin:lander-script"],
			});
			closed(27, "Lander drops a ref", 57, {
				labels: ["bug", "origin:triage"],
			});
			closed(28, "Fix the bump's stale pin", 57, {
				labels: ["origin:release-bump"],
			});
			closed(30, "Fix the spec's stale field", 57, {
				labels: ["origin:to-spec"],
			});
			closed(31, "Lander crashes on a ref", 57, {
				labels: ["bug"],
				createdOn: 10,
			});
			closed(32, "Lander hangs", 57, {
				labels: ["bug", "origin:triage"],
				createdOn: 10,
			});
			closed(33, "Lander stalls", 57);
			closed(34, "Queue ref stuck", 57, {
				labels: ["bug", "origin:lander-script"],
			});
			f.commit("Read refs once (#20)", 55);
			f.commit("Stop the dashboard stalling (#21)", 56);
			f.commit("Add the panel (#22)", 56);
			f.commit("Sign it (#24)", 56);
			f.commit("Old (#25)", 48);
			f.commit("Fix the dropped ref (#26)", 56);
			f.commit("Keep the ref (#27)", 56);
			f.commit("Fix the stale pin (#28)", 56);
			f.commit("Fix the stale field (#30)", 56);
			f.commit("Keep the ref (#31)", 56);
			f.commit("Read once (#33)", 56);
			f.commit("Free the ref (#34)", 56);
			f.signatureLine(24, { signature: null, why: "no trace" });
			closed(40, "no-fault bug", 57, { labels: ["bug", "origin:triage"] });
			closed(41, "signed bug", 57, { labels: ["bug", "origin:audit"] });
			closed(42, "hand-filed bug", 57, { labels: ["bug"] });
			closed(43, "no-fault bug closed long ago", 40, {
				labels: ["bug", "origin:triage"],
			});
			closed(44, "no-fault non-bug", 57, { labels: ["origin:triage"] });
			f.issues.push({
				number: 45,
				title: "open no-fault bug",
				createdAt: d(50),
				labels: ["bug", "origin:triage"],
			});
			f.signatureLine(41, { signature: null, why: "no trace" });
			const { status, out } = f.run();
			expect(status).toBe(0);
			expect(out.misses).toEqual([
				expect.objectContaining({ issue: `${TRACKER}#20`, why: ["bug"] }),
				expect.objectContaining({
					issue: `${TRACKER}#21`,
					why: ["fault-shaped commit subject"],
				}),
				expect.objectContaining({
					issue: `${TRACKER}#33`,
					why: ["fault-shaped title"],
				}),
			]);
			expect(issues(out.noFaultBug)).toEqual([
				`${TRACKER}#27`,
				`${TRACKER}#40`,
			]);
			expect(out.overCap).toEqual([]);
			expect(out.outcomeStep).toMatchObject({
				misses: 3,
				listed: 5,
				overCap: 0,
			});
		});

		it("confirms at most 6, misses first and each oldest close first, and counts the rest over the cap", () => {
			const f = scratch();
			f.commit("Initial", 1);
			f.signatureLine(90, { signature: null, why: "no trace" });
			const closed = closer(f);
			for (const [n, day] of [
				[10, 58],
				[11, 54],
				[12, 56],
			]) {
				closed(n, "Lander loses a ref", day, { labels: ["bug"] });
				f.commit(`Keep the ref (#${n})`, day - 1);
			}
			for (const [n, day] of [
				[13, 59],
				[14, 55],
				[15, 57],
				[16, 54],
				[17, 56],
			])
				closed(n, "no-fault bug", day, { labels: ["bug", "origin:triage"] });
			const { out } = f.run();
			expect(issues(out.misses)).toEqual([
				`${TRACKER}#11`,
				`${TRACKER}#12`,
				`${TRACKER}#10`,
			]);
			expect(issues(out.noFaultBug)).toEqual([
				`${TRACKER}#16`,
				`${TRACKER}#14`,
				`${TRACKER}#17`,
			]);
			expect(out.overCap).toEqual([`${TRACKER}#15`, `${TRACKER}#13`]);
			expect(out.outcomeStep).toMatchObject({
				misses: 3,
				listed: 8,
				overCap: 2,
			});
		});

		it("fills the cap with misses alone where there are more than 6, ranking them first over it", () => {
			const f = scratch();
			f.commit("Initial", 1);
			f.signatureLine(90, { signature: null, why: "no trace" });
			const closed = closer(f);
			for (let n = 10; n < 17; n++) {
				closed(n, "Lander loses a ref", 53 + (n - 10), { labels: ["bug"] });
				f.commit(`Keep the ref (#${n})`, 52);
			}
			closed(20, "no-fault bug", 53, { labels: ["bug", "origin:triage"] });
			const { out } = f.run();
			expect(issues(out.misses)).toEqual(
				[10, 11, 12, 13, 14, 15].map((n) => `${TRACKER}#${n}`),
			);
			expect(out.noFaultBug).toEqual([]);
			expect(out.overCap).toEqual([`${TRACKER}#16`, `${TRACKER}#20`]);
			expect(out.outcomeStep).toMatchObject({
				misses: 6,
				listed: 8,
				overCap: 2,
			});
		});

		it("lists neither for a tracker with no signature line yet, and notes it", () => {
			const f = scratch();
			f.commit("Initial", 1);
			closer(f)(20, "Lander loses a ref", 56, { labels: ["bug"] });
			closer(f)(21, "no-fault bug", 57, { labels: ["bug", "origin:triage"] });
			f.commit("Keep the ref (#20)", 55);
			const { out } = f.run();
			expect(out.misses).toEqual([]);
			expect(out.noFaultBug).toEqual([]);
			expect(out.notes).toContain(
				`${TRACKER}: no signature line in either record yet, so no ticket there is a miss or a no-fault bug`,
			);
		});
	});

	describe("a declared line lost with its worktree (#4861)", () => {
		const lostLine = {
			filedAt: d(FILED),
			signature: SIG,
			prediction: "the boom stops",
			case: { session: "s", line: 1 },
		};
		const section = (line: unknown) =>
			`Body.\n\n## Fault signature\n\n\`\`\`json\n${JSON.stringify(line)}\n\`\`\`\n`;

		it("lists a closed labelled ticket with no line, with the line its body records, apart from the no-fault bugs", () => {
			const f = scratch();
			f.commit("Initial", 1);
			f.commit("Stop the boom (#50)", 56);
			f.issues.push(
				{
					number: 50,
					title: "Fix the boom",
					closedAt: d(57),
					labels: ["bug", "origin:triage", "fault-signature"],
					body: section(lostLine),
				},
				{
					number: 51,
					title: "Closed months ago",
					closedAt: d(2),
					labels: ["origin:triage", "fault-signature"],
					body: section(lostLine),
				},
				{
					number: 52,
					title: "Still open",
					labels: ["origin:triage", "fault-signature"],
					body: section(lostLine),
				},
				{
					number: 53,
					title: "Landed fine",
					closedAt: d(57),
					labels: ["origin:triage", "fault-signature"],
					body: section(lostLine),
				},
			);
			f.signatureLine(53);
			const { status, out } = f.run();
			expect(status).toBe(0);
			expect(out.lostLines).toEqual([
				{
					issue: `${TRACKER}#50`,
					title: "Fix the boom",
					line: { issue: `${TRACKER}#50`, ...lostLine },
				},
				expect.objectContaining({ issue: `${TRACKER}#51` }),
			]);
			expect(out.noFaultBug).toEqual([]);
			expect(out.misses).toEqual([]);
		});

		it("lists a lost late line, which carries no origin label, as lost and not as a miss", () => {
			const f = scratch();
			f.commit("Initial", 1);
			f.commit("Stop the boom (#50)", 56);
			f.issues.push({
				number: 50,
				title: "Fix the boom",
				closedAt: d(57),
				labels: ["bug", "fault-signature"],
				body: section({ ...lostLine, late: true }),
			});
			const { out } = f.run();
			expect(out.misses).toEqual([]);
			expect(out.lostLines).toEqual([
				expect.objectContaining({
					issue: `${TRACKER}#50`,
					line: expect.objectContaining({ late: true }),
				}),
			]);
		});

		it("lists it UNRECOVERABLE where the body section is gone", () => {
			const f = scratch();
			f.commit("Initial", 1);
			f.issues.push({
				number: 50,
				title: "Fix the boom",
				closedAt: d(57),
				labels: ["origin:triage", "fault-signature"],
				body: "Body, its section edited away.",
			});
			const { status, out } = f.run();
			expect(status).toBe(0);
			expect(out.lostLines).toEqual([
				expect.objectContaining({ issue: `${TRACKER}#50`, line: null }),
			]);
		});

		it("reads two identical lines for one issue as one finding, and names two differing ones a conflict", () => {
			const f = scratch();
			baselineOfOne(f);
			fixedFinding(f);
			f.signatureLine(1);
			f.issues.push({ number: 2, title: "Another boom" });
			f.signatureLine(2);
			f.signatureLine(2, { prediction: "a different prediction" });
			const { out } = f.run();
			expect(
				out.outcomes.filter((o: { finding: string }) =>
					o.finding.startsWith(TRACKER),
				),
			).toHaveLength(1);
			expect(outcome(out, 1)).toBeDefined();
			expect(outcome(out, 2)).toBeUndefined();
			expect(out.conflicts).toEqual([
				{
					issue: `${TRACKER}#2`,
					lines: [
						expect.objectContaining({ prediction: "the boom stops" }),
						expect.objectContaining({ prediction: "a different prediction" }),
					],
				},
			]);
		});
	});

	it("is due its flip check at the 4th run to reach a verdict, or 2 over budget", () => {
		const f = scratch();
		baselineOfOne(f);
		fixedFinding(f);
		afterFix(f, 5, 0);
		const verdictLine = {
			outcomes: [{ finding: `${TRACKER}#77`, verdict: "keep" }],
			outcomeStep: { tokens: 1000, misses: 0, backlog: [] },
		};
		f.runLine(verdictLine);
		f.runLine(verdictLine);
		f.runLine({ outcomes: [{ finding: `${TRACKER}#78`, verdict: "waiting" }] });
		expect(f.run().out.flipDue).toMatchObject({ due: false });
		f.runLine(verdictLine);
		expect(f.run().out.flipDue).toEqual({
			due: true,
			bars: [
				"fewer than half of the closed unwind tickets landed a revert that held 14 days",
				"any unwound change was landed again",
				"fewer than 5 verdicts were reached",
			],
			why: "4 runs reached a verdict (due at 4)",
		});
	});

	it("reads a tracker with no signature log as no lines, and main's tip past an empty window (#4872)", () => {
		const f = scratch();
		const sha = f.commit("Initial", 1);
		const { status, out } = f.run();
		expect(status).toBe(0);
		expect(out.outcomes).toEqual([]);
		expect(out.failures).toEqual([]);
		expect(out.repos[0].main).toBe(sha);
	});

	it("is due its flip check early on two runs over the token budget", () => {
		const f = scratch();
		f.commit("Initial", 1);
		f.runLine({ outcomeStep: { tokens: 31_000, misses: 0, backlog: [] } });
		expect(f.run().out.flipDue).toMatchObject({ due: false });
		f.runLine({ outcomeStep: { tokens: 45_000, misses: 0, backlog: [] } });
		expect(f.run().out.flipDue).toMatchObject({ due: true });
	});

	it("names a logged signature that does not compile, and reads no finding from it", () => {
		const f = scratch();
		f.commit("Initial", 1);
		f.issues.push({ number: 5, title: "bad pattern" });
		f.signatureLine(5, {
			signature: { kind: "regex", pattern: "(", scope: "both" },
		});
		const { status, out } = f.run();
		expect(status).toBe(1);
		expect(out.outcomes).toEqual([]);
		expect(out.failures.join("\n")).toMatch(
			/signature log line for "o\/t#5": the pattern does not compile/,
		);
	});

	it("names a log that will not read, and exits 1", () => {
		const f = scratch();
		f.commit("Initial", 1);
		fs.mkdirSync(path.join(f.root, "docs", "data", "retro-runs.jsonl"));
		const { status, out } = f.run();
		expect(status).toBe(1);
		expect(out.failures.join("\n")).toMatch(
			/docs\/data\/retro-runs\.jsonl will not read \(EISDIR\)/,
		);
	});

	it("names a run record a crash zeroed, and exits 1 (#5775)", () => {
		const f = scratch();
		f.commit("Initial", 1);
		f.runLine({});
		fs.appendFileSync(
			path.join(f.root, "docs", "data", "retro-runs.jsonl"),
			`\0\0\0${JSON.stringify({ mode: "weekly", date: "2026-06-08" })}\n`,
		);
		const { status, out } = f.run();
		expect(status).toBe(1);
		expect(out.failures.join("\n")).toMatch(
			/docs\/data\/retro-runs\.jsonl line 2 holds a record zeroed by a crash/,
		);
	});

	it("names a failed issue read, gives no verdict on it, and exits 1", () => {
		const f = scratch();
		baselineOfOne(f);
		fixedFinding(f);
		afterFix(f, 5, 0);
		const { status, out } = f.run({ failingView: true, cli: true });
		expect(status).toBe(1);
		expect(outcome(out)).toMatchObject({ verdict: "waiting" });
		expect(outcome(out)?.why).toMatch(/could not read o\/t#1: .*HTTP 404/);
		expect(out.failures.join("\n")).toMatch(/HTTP 404/);
	});

	describe("a second repo, found by its sessions (#4858)", () => {
		const ref = (n: number) => `${ADOPTER_TRACKER}#${n}`;
		const outcomeOf = (
			out: { outcomes: { finding: string; why?: string }[] },
			n: number,
		) => out.outcomes.find((o) => o.finding === ref(n));

		function adopterFinding() {
			const f = scratch();
			f.commit("Initial", 1);
			baselineOfOne(f);
			const a = f.adopter("adopter", ADOPTER_TRACKER);
			f.issues.push(
				{ number: 5, repo: ADOPTER_TRACKER, title: "BOOM in the adopter" },
				{ number: 5, title: "host five", state: "OPEN" },
				{
					number: 20,
					repo: ADOPTER_TRACKER,
					title: "Lander loses a ref",
					createdAt: d(50),
					closedAt: d(57),
					labels: ["bug"],
				},
			);
			a.signatureLine(5);
			const sha = a.commit("Stop the boom (#5)", FIXED);
			a.commit("Read refs once (#20)", 56);
			afterFix(f, 5, 0);
			return { f, a, sha };
		}

		it("judges a finding filed and fixed in the second repo, and lists its misses", () => {
			const { f, sha } = adopterFinding();
			f.adopter("adopter-clone", ADOPTER_TRACKER);
			const { status, out } = f.run();
			expect(status).toBe(0);
			expect(out.failures).toEqual([]);
			expect(outcomeOf(out, 5)).toMatchObject({
				verdict: "keep",
				fixSha: sha,
				observed: 0,
			});
			expect(out.misses.map((m: { issue: string }) => m.issue)).toEqual([
				ref(20),
			]);
			expect(out.outcomeStep.misses).toBe(1);
			expect(
				out.repos.map((r: { tracker: string; root: string }) => [
					r.tracker,
					r.root,
				]),
			).toEqual([
				[TRACKER, f.root],
				[ADOPTER_TRACKER, path.join(home, "adopter")],
			]);
		});

		it("takes the second repo's code fix over a later test-only commit in the first that cites it (#7532)", () => {
			const { f, sha } = adopterFinding();
			f.commit(`Assert the adopter's boom wording (${ref(5)})`, FIXED + 5, [
				"scripts/boom.test.ts",
			]);
			const { out } = f.run();
			expect(outcomeOf(out, 5)).toMatchObject({ fixSha: sha });
		});

		it("keeps the first log's line for a ref two logs hold, with a note", () => {
			const { f } = adopterFinding();
			f.signatureLine(5, { issue: ref(5), signature: null, why: "x" });
			const { out } = f.run();
			expect(outcomeOf(out, 5)).toBeUndefined();
			expect(out.notes).toContain(
				`${ref(5)} is in the signature logs of ${TRACKER} and ${ADOPTER_TRACKER}: read ${TRACKER}'s`,
			);
		});

		it("reads an adopter whose local origin/main is days old, and exits 0 (#4872)", () => {
			const { f, a, sha } = adopterFinding();
			a.localRef(10);
			const { status, out } = f.run();
			expect(status).toBe(0);
			expect(out.failures).toEqual([]);
			expect(outcomeOf(out, 5)).toMatchObject({ verdict: "keep", fixSha: sha });
			expect(out.repos[1]).toEqual({
				tracker: ADOPTER_TRACKER,
				codeRepo: ADOPTER_TRACKER,
				root: path.join(home, "adopter"),
				main: expect.any(String),
			});
		});

		it("unwinds on a revert only upstream, which the local ref never saw (#4872)", () => {
			const { f, a, sha } = adopterFinding();
			a.localRef(FIXED + 1);
			const revert = a.commit(
				`Revert "Stop the boom (#5)"\n\nThis reverts commit ${sha}.`,
				FIXED + 3,
			);
			const { out } = f.run();
			expect(outcomeOf(out, 5)).toMatchObject({
				verdict: "unwind",
				why: "guardrail harm",
				guardrails: { reverts: [revert] },
			});
		});

		it("holds the adopter's findings and misses where its main will not read, and exits 1", () => {
			const { f } = adopterFinding();
			const { status, out } = f.run({ failingCommits: ADOPTER_TRACKER });
			expect(status).toBe(1);
			expect(outcomeOf(out, 5)).toMatchObject({ verdict: "waiting" });
			expect(outcomeOf(out, 5)?.why).toMatch(/^o\/m main unread: .*HTTP 404/);
			expect(out.missesUnread).toEqual([ADOPTER_TRACKER]);
			expect(out.noFaultBugUnread).toEqual([ADOPTER_TRACKER]);
			expect(out.outcomeStep).toMatchObject({
				misses: null,
				listed: null,
				overCap: null,
			});
		});

		it("reads each main from the earliest createdAt of a closed finding or a miss candidate (#4872)", () => {
			const { f, a } = adopterFinding();
			const created = (repo: string, n: number, day: number) => {
				const i = f.issues.findIndex(
					(x) => (x.repo ?? TRACKER) === repo && x.number === n,
				);
				f.issues[i] = { ...(f.issues[i] as Issue), createdAt: d(day) };
			};
			created(ADOPTER_TRACKER, 5, 30);
			created(ADOPTER_TRACKER, 20, 33);
			created(TRACKER, 5, 20);
			f.issues.push({
				number: 6,
				repo: ADOPTER_TRACKER,
				title: "BOOM still",
				state: "OPEN",
				createdAt: d(10),
			});
			a.signatureLine(6);
			f.run();
			expect(f.sinces()).toEqual([
				`${TRACKER} ${d(30)}`,
				`${ADOPTER_TRACKER} ${d(30)}`,
			]);
		});

		it("reads main and the signature log from a code repo apart from its tracker (#4796)", () => {
			const f = scratch();
			f.commit("Initial", 1);
			baselineOfOne(f);
			const a = f.adopter("adopter", ADOPTER_TRACKER, "o/m-code");
			f.issues.push({
				number: 5,
				repo: ADOPTER_TRACKER,
				title: "BOOM in the adopter",
			});
			a.signatureLine(5);
			const sha = a.commit("Stop the boom (#5)", FIXED);
			afterFix(f, 5, 0);
			const { status, out } = f.run();
			expect(status).toBe(0);
			expect(outcomeOf(out, 5)).toMatchObject({ verdict: "keep", fixSha: sha });
			expect(out.repos[1]).toMatchObject({
				tracker: ADOPTER_TRACKER,
				codeRepo: "o/m-code",
			});
		});

		it("holds a tracker's findings, misses and lost lines where its signature log will not read, and exits 1 (#4796)", () => {
			const { f } = adopterFinding();
			f.runLine({ outcomes: [{ finding: ref(5), verdict: "waiting" }] });
			f.issues.push({
				number: 30,
				repo: ADOPTER_TRACKER,
				title: "Signed and closed",
				closedAt: d(57),
				labels: ["fault-signature"],
			});
			const { status, out } = f.run({ failingLog: ADOPTER_TRACKER });
			expect(status).toBe(1);
			expect(out.failures.join("\n")).toMatch(/o\/m main:.*HTTP 403/);
			expect(out.lostLines).toEqual([]);
			expect(out.lostLinesUnread).toEqual([ADOPTER_TRACKER]);
			expect(out.missesUnread).toEqual([ADOPTER_TRACKER]);
			expect(outcomeOf(out, 5)).toMatchObject({ verdict: "waiting" });
			expect(outcomeOf(out, 5)?.why).toMatch(/o\/m main:.*HTTP 403/);
		});

		it("names the tracker whose issue list failed, holding the finding on it", () => {
			const { f } = adopterFinding();
			const { status, out } = f.run({ failingList: ADOPTER_TRACKER });
			expect(status).toBe(1);
			expect(outcomeOf(out, 5)?.why).toMatch(
				/^follow-ons unread: o\/m: bug issues unread: .*HTTP 404/,
			);
			expect(out.missesUnread).toEqual([ADOPTER_TRACKER]);
		});

		it("holds a finding whose tracker has no checkout, and exits 1", () => {
			const f = scratch();
			f.commit("Initial", 1);
			f.issues.push({ number: 7, repo: "o/x", title: "elsewhere" });
			f.signatureLine(7, { issue: "o/x#7" });
			const { status, out } = f.run();
			expect(status).toBe(1);
			expect(
				out.outcomes.find((o: { finding: string }) => o.finding === "o/x#7"),
			).toMatchObject({
				verdict: "waiting",
				why: "no checkout of o/x on this machine",
			});
		});
	});

	describe("a fix in a plugin, read in an adopter that runs its releases (#7721)", () => {
		function pluginFix() {
			const f = scratch();
			const initial = f.commit("Initial", 1);
			baselineOfOne(f);
			f.plugin("wfc");
			f.release("v1.0.0", 30, initial);
			fixedFinding(f);
			f.adopter("adopter", ADOPTER_TRACKER);
			f.adopterSession("adopter", "old", 41, { hits: 1, installed: "1.0.0" });
			f.adopterSession("adopter", "unknown-before", 42, { hits: 1 });
			return { f, initial };
		}

		it("counts an adopter session only once it runs a release carrying the fix, before or after its tag, else from the release's time", () => {
			const { f } = pluginFix();
			f.release("v1.1.0", 45, f.commit("Later", 44));
			f.adopterSession("adopter", "stale", 45.5, {
				hits: 1,
				installed: "1.0.0",
			});
			f.adopterSession("adopter", "new", 46, { installed: "1.1.0" });
			f.adopterSession("adopter", "unknown-after", 47);
			f.adopterSession("adopter", "newer", 48, { installed: "1.1.0" });
			const { status, out } = f.run();
			expect(status).toBe(0);
			expect(outcome(out)).toMatchObject({
				verdict: "keep",
				release: { tag: "v1.1.0", at: d(45) },
				sessions: 3,
				observed: 0,
			});
		});

		it("keeps the fix commit's time for a session in the plugin's own repo", () => {
			const { f } = pluginFix();
			f.release("v1.1.0", 45, f.commit("Later", 44));
			afterFix(f, 3, 1);
			const { out } = f.run();
			expect(outcome(out)).toMatchObject({ sessions: 3, observed: 3 });
		});

		it("holds the finding waiting, and exits 1, where the plugin's release tags will not read", () => {
			const { f } = pluginFix();
			const { status, out } = f.run({ failingTags: true });
			expect(status).toBe(1);
			expect(outcome(out)?.why).toMatch(
				/^o\/t release tags unread: .*HTTP 404/,
			);
		});

		it("waits while no release carries the fix, one tagged after it from an older tree included", () => {
			const { f, initial } = pluginFix();
			f.release("v1.0.1", 43, initial);
			afterFix(f, 3, 0);
			const { status, out } = f.run();
			expect(status).toBe(0);
			expect(outcome(out)).toMatchObject({
				verdict: "waiting",
				why: "no wfc release carries the fix yet",
			});
		});
	});
});

describe("the review's command line", () => {
	const runCli = (args: string[]) =>
		runInProcess(SCRIPT, args, { env: { ...process.env } });

	it("refuses a --now that is not a date, exit 2", () => {
		const f = scratch();
		const r = runCli(["--now", "not-a-date", "--root", f.root]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/--now is not a date/);
	});

	it("refuses a root that declares no tracker, exit 2", () => {
		scratch();
		const bare = path.join(home, "bare");
		fs.mkdirSync(bare);
		const r = runCli(["--now", NOW, "--root", bare]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/declares no "tracker"/);
	});
});

describe("--baseline, a finding's baseline at filing", () => {
	function runBaseline(f: Fixture, content: unknown) {
		const file = path.join(home, "sig.json");
		fs.writeFileSync(file, JSON.stringify(content));
		const r = runInProcess(
			SCRIPT,
			[
				"--baseline",
				file,
				"--filed-at",
				d(FILED),
				"--json",
				"--root",
				f.root,
				...f.seats.flatMap((s) => ["--config-dir", s]),
			],
			{ env: { ...process.env, CLAUDE_PROJECT_DIR: f.root } },
		);
		return {
			status: r.status,
			stderr: r.stderr,
			out: r.status === 2 ? null : JSON.parse(r.stdout),
		};
	}
	const declared = {
		signature: SIG,
		prediction: "the boom stops",
		case: { session: "trig", line: 2 },
	};

	it("counts the week before the trigger week as a per-session rate", () => {
		const f = scratch();
		baselineOfOne(f);
		f.session("trig", 30, 5);
		const { status, out } = runBaseline(f, declared);
		expect(status).toBe(0);
		expect(out).toMatchObject({
			filedAt: d(FILED),
			window: { start: d(21), end: d(28) },
			baseline: { count: 4, sessions: 4 },
			failures: [],
		});
	});

	it("gives a null baseline for a null signature", () => {
		const f = scratch();
		const { status, out } = runBaseline(f, {
			signature: null,
			why: "no trace",
		});
		expect(status).toBe(0);
		expect(out.baseline).toBeNull();
	});

	it("refuses a signature that misses its case, exit 2, as a filing is refused", () => {
		const f = scratch();
		f.session("trig", 30, 0);
		const { status, stderr } = runBaseline(f, declared);
		expect(status).toBe(2);
		expect(stderr).toMatch(/does not match its case/);
	});
});
