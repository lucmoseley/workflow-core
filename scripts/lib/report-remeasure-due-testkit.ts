import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect } from "vitest";
import { coreFile } from "./core-path-testkit.ts";
import { installGhStubServer, readGhLog } from "./gh-stub.ts";
import { defineTemplate, initGitRepo } from "./git-fixture.ts";
import { fakeIssueBody } from "./issue-body-testkit.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.join(__dirname, "..", "report-remeasure-due.js");
export const TITLE = "Re-measure focused against identical review runs";
export const LABEL = "takes:wayfinder";
export const FLOOR = "2026-10-14";
export const NOW = "2026-11-20T09:00:00Z";
export const OWN = "o/wfc";
export const CORPUS = [OWN, "o/fleet", "o/manta", "o/books"];

export const DATA_FILE = "data.json";
export const ARGV_LOG = "gh-argv.log";
export const HANDLER = [
	"const fs = require('node:fs');",
	"const path = require('node:path');",
	"const a = argv;",
	`fs.appendFileSync(path.join(env.GH_STUB_DIR, ${JSON.stringify(ARGV_LOG)}), JSON.stringify(a) + '\\n');`,
	`const d = JSON.parse(fs.readFileSync(path.join(env.GH_STUB_DIR, ${JSON.stringify(DATA_FILE)}), 'utf8'));`,
	"const field = (k) => a.find((x) => x.startsWith(k + '='))?.slice(k.length + 1);",
	"const print = (v) => out(JSON.stringify(v));",
	"if (a[0] === 'api' && a[1] === 'graphql') {",
	"  const q = field('q');",
	"  const repo = /repo:(\\S+)/.exec(q)[1];",
	"  const [, from, to] = /updated:(\\S+)\\.\\.(\\S+)/.exec(q);",
	"  const days = (Date.parse(to) - Date.parse(from)) / 86400000;",
	"  const search = (s) => print({ data: { search: s } });",
	"  if (d.wideDays !== null && days > d.wideDays) search({ issueCount: 1001, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] });",
	"  else {",
	"    const all = (d.hits[repo] ?? []).filter((h) => h.updated >= from && h.updated <= to);",
	"    const start = Number(field('after') ?? 0);",
	"    const nodes = all.slice(start, start + 100).map((h) => ({ number: h.number, comments: { totalCount: h.comments.length, nodes: h.comments.slice(0, 100).map((body) => ({ body, createdAt: h.updated + 'T12:00:00Z' })) } }));",
	"    search({ issueCount: all.length + (d.short ? 1 : 0), pageInfo: { hasNextPage: start + 100 < all.length, endCursor: String(start + 100) }, nodes });",
	"  }",
	"} else if (a[0] === 'api' && a[1].startsWith('search/commits?')) {",
	"  if (d.commitsFail) { err('HTTP 502: Bad Gateway\\n'); exit(1); }",
	"  const repo = / repo:(\\S+)/.exec(new URL(a[1], 'https://x/').searchParams.get('q'))[1];",
	"  const items = (d.commits[repo] ?? []).map(({ sha, message }) => ({ sha, commit: { message } }));",
	"  print([{ total_count: items.length + (d.commitsShort ? 1 : 0), items }]);",
	"} else if (a[0] === 'api') {",
	"  const [, repo, n] = /^repos\\/(.+)\\/issues\\/(\\d+)\\/comments$/.exec(a[1]);",
	"  const hit = d.hits[repo].find((h) => h.number === Number(n));",
	"  print([hit.comments.map((body) => ({ body, created_at: hit.updated + 'T12:00:00Z' }))]);",
	"} else if (a[1] === 'list') print(d.issues);",
	"else if (a[1] === 'view') out(fs.readFileSync(d.bodyFile, 'utf8'));",
	"else if (a[1] === 'create' && d.createFails) { err('HTTP 403: Resource not accessible\\n'); exit(1); }",
	"else if (a[1] === 'create') out('https://github.com/o/fleet/issues/999\\n');",
].join("\n");
export const stubGh = installGhStubServer(HANDLER);

export const temps: string[] = [];
afterEach(() => {
	for (const t of temps.splice(0))
		fs.rmSync(t, { recursive: true, force: true });
});

export const sha = (kind: string, n: number) =>
	`${kind}${String(n).padStart(8, "0")}`;
export const TIER_LINE =
	"**Review tier:** escalated — secret handling; not mission-critical, because no scan rule changed.";
export const record = (
	n: number,
	disposed = ["FIXED: a leak in the log line"],
	landed = sha("c", n),
	paths?: string,
) =>
	[
		`**Review findings:** base ${sha("b", n)}, reviewed ${sha("e", n)}, landed ${landed}${paths === undefined ? "" : `, paths ${paths}`}`,
		...disposed.map((d) => `- ${d} (Standards)`),
		"Standards 1, Spec 0, Focus 0. 0 raised by more than one run.",
	].join("\n");
export const range = (from: number, count: number) =>
	Array.from({ length: count }, (_, i) => from + i);

export interface Hit {
	number: number;
	updated: string;
	comments: string[];
}

export function fixture(opts: {
	hits: Record<string, Hit[]>;
	issues?: unknown[];
	wideDays?: number | null;
	short?: boolean;
	commits?: Record<string, { sha: string; message: string }[]>;
	commitsFail?: boolean;
	commitsShort?: boolean;
	createFails?: boolean;
	body?: string;
}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "remeasure-"));
	temps.push(root);
	fs.mkdirSync(path.join(root, ".claude"));
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({
			contract: 1,
			founder: "F",
			tracker: OWN,
			corpus: CORPUS,
		}),
	);
	const issueBody = fakeIssueBody(root, opts.body);
	const data = path.join(root, DATA_FILE);
	fs.writeFileSync(
		data,
		JSON.stringify({
			hits: opts.hits,
			issues: opts.issues ?? [],
			wideDays: opts.wideDays ?? null,
			short: opts.short ?? false,
			commits: opts.commits ?? {},
			commitsFail: opts.commitsFail ?? false,
			commitsShort: opts.commitsShort ?? false,
			createFails: opts.createFails ?? false,
			bodyFile: issueBody.bodyFile,
		}),
	);
	const writeData = (fields: object) =>
		fs.writeFileSync(
			data,
			JSON.stringify({
				...JSON.parse(fs.readFileSync(data, "utf8")),
				...fields,
			}),
		);
	const argvLog = path.join(root, ARGV_LOG);
	const { gh } = stubGh(root);
	return {
		root,
		gh,
		issueBody,
		config: path.join(root, "config"),
		setHits: (hits: Record<string, Hit[]>) => writeData({ hits }),
		setCommits: (commits: Record<string, { sha: string; message: string }[]>) =>
			writeData({ commits }),
		calls: (): string[][] =>
			readGhLog(argvLog)
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l)),
	};
}

export function run(
	fx: ReturnType<typeof fixture>,
	env: Record<string, string> = {},
) {
	const r = runInProcess(SCRIPT, [], {
		cwd: fx.root,
		env: {
			...process.env,
			WFC_GH: fx.gh,
			WFC_ISSUE_BODY: fx.issueBody.script,
			WFC_NOW: NOW,
			HOME: fx.root,
			CLAUDE_PROJECT_DIR: fx.root,
			CLAUDE_CONFIG_DIR: fx.config,
			...env,
		},
	});
	return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

export const creates = (fx: ReturnType<typeof fixture>) =>
	fx.calls().filter((c) => c[0] === "issue" && c[1] === "create");
export const flag = (call: string[], f: string) => call[call.indexOf(f) + 1];
export const searches = (fx: ReturnType<typeof fixture>) =>
	fx
		.calls()
		.filter((c) => c[1] === "graphql")
		.map((c) => c.find((x) => x.startsWith("q=")) ?? "");

export const buildTicket = (
	number: number,
	ns: number[],
	extra: string[] = [],
): Hit => ({
	number,
	updated: "2026-11-01",
	comments: [TIER_LINE, ...ns.map((n) => record(n)), ...extra],
});

export const checkoutTemplate = defineTemplate((root) => {
	const dir = path.join(root, "code");
	const hooks = path.join(dir, ".hooks");
	fs.mkdirSync(hooks, { recursive: true });
	initGitRepo(dir, hooks);
	const git = (...a: string[]) =>
		execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
	const stage = (text: string) => {
		fs.writeFileSync(path.join(dir, "quote.ts"), text);
		git("add", "quote.ts");
	};
	stage("price = 0\n");
	git("commit", "-qm", "seed");
	git("tag", "base");
	stage("price = 1 // leak\n");
	git("update-ref", "refs/pre-fix", git("write-tree"));
	for (const n of [1, 2, 3, 4, 5]) {
		stage(`price = ${n}\n`);
		git("commit", "-qm", `price = ${n}`);
		git("tag", `l${n}`);
	}
	fs.mkdirSync(path.join(dir, ".claude"));
	fs.writeFileSync(
		path.join(dir, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "F", tracker: OWN }),
	);
	git("add", ".claude");
	git("commit", "-qm", "config");
	addNewOrigin(dir);
	pushToOrigin(dir);
});

export function addNewOrigin(code: string) {
	const origin = `${code}-origin.git`;
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	execFileSync("git", ["remote", "add", "origin", origin], { cwd: code });
}

export function pushToOrigin(code: string) {
	execFileSync("git", ["push", "-q", "--no-verify", "origin", "HEAD:main"], {
		cwd: code,
	});
}

export function checkout(fx: ReturnType<typeof fixture>) {
	checkoutTemplate.instantiate(fx.root);
	const code = path.join(fx.root, "code");
	return (rev: string) =>
		execFileSync("git", ["rev-parse", rev], {
			cwd: code,
			encoding: "utf8",
		}).trim();
}

export const buildUnrecordedFault = (landed: string | undefined) =>
	`o/manta@${landed} changes the sensitive area secrets and carries neither a Review-Tier: trailer nor a **Review findings:** record, so nothing answers for it until a record names it as landed, or its message cites that record's ticket within the record's base..landed; \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\` gives the record's form`;

export const trailerTemplate = defineTemplate((root) => {
	const code = path.join(root, "manta");
	initGitRepo(code, path.join(root, ".hooks"));
	fs.mkdirSync(path.join(code, ".claude"));
	fs.writeFileSync(
		path.join(code, ".claude", "workflow-core.json"),
		JSON.stringify({
			contract: 1,
			founder: "F",
			tracker: "o/manta",
			sensitivePaths: [
				{
					name: "secrets",
					description: "credentials",
					globs: ["lib/secret.js"],
				},
			],
		}),
	);
	addNewOrigin(code);
});

export function trailerCheckout(
	fx: ReturnType<typeof fixture>,
	commits: {
		file: string;
		trailer?: string;
		date?: string;
		message?: string;
	}[],
) {
	trailerTemplate.instantiate(fx.root);
	const code = path.join(fx.root, "manta");
	const git = (date: string, ...a: string[]) =>
		execFileSync("git", a, {
			cwd: code,
			encoding: "utf8",
			env: {
				...process.env,
				GIT_AUTHOR_DATE: date,
				GIT_COMMITTER_DATE: date,
			},
		}).trim();
	const shas = commits.map(
		({ file, trailer, date = "2026-11-01T12:00:00Z", message }, i) => {
			fs.mkdirSync(path.join(code, path.dirname(file)), { recursive: true });
			fs.writeFileSync(path.join(code, file), `${i}\n`);
			git(date, "add", "-A");
			git(
				date,
				"commit",
				"-qm",
				`${message ?? `change ${i}`}${trailer === undefined ? "" : `\n\nReview-Tier: ${trailer}`}`,
			);
			return git(date, "rev-parse", "HEAD");
		},
	);
	pushToOrigin(code);
	return shas;
}

export const FILED = [
	{
		number: 77,
		title: TITLE,
		labels: [{ name: LABEL }],
		closedAt: null,
		createdAt: "2026-11-02T00:00:00Z",
	},
];
export const STANDARD_TIER = "**Review tier:** standard — no sensitive path.";
export const SHORT_SHA = 9;
export const buildFiledBody = (n: number) =>
	`${n} commits on adopter-declared sensitive paths, as last read.`;
export const buildEscapeTicket = (escaped: string, number = 1): Hit => ({
	number,
	updated: "2026-11-05",
	comments: [
		`**Escaped defect:** ${escaped.slice(0, SHORT_SHA)} — it missed a case`,
	],
});
export const buildMantaFindings = (
	base: string,
	landed: string,
	disposed: string[] = [],
) =>
	[
		`**Review findings:** base ${base}, reviewed ${"e".repeat(40)}, landed ${landed}, paths lib/secret.js`,
		...disposed.map((d) => `- ${d}`),
	].join("\n");
export const buildMantaRecord = (
	base: string,
	landed: string,
	disposed: string[] = [],
	tier = TIER_LINE,
): Hit => ({
	number: 9,
	updated: "2026-11-05",
	comments: [tier, buildMantaFindings(base, landed, disposed)],
});
export const buildMantaRow = (
	base: string,
	landed: string,
	fixed: number,
	escaped: number,
) =>
	`- o/manta#9: landed ${landed}, base ${base}, tree ${"e".repeat(40)}, paths lib/secret.js; ${fixed} fixed, ticketed or logged, ${escaped} escaped`;
export const TWO_COMMIT_TICKET = [
	{ file: "app/page.tsx" },
	{ file: "lib/secret.js", message: "first of the ticket (#9)" },
	{ file: "lib/secret.js", message: "the tip" },
];
export const DELETE_RECORD =
	"edit the old comment to delete that record's **Review findings:** head and its list";
export const SAME_REVIEW = `Of the same review means under a counted tier, sharing its reviewed tree, or its base, paths and landed sha, and holding all its FIXED and TICKETED lines. Where none can be posted, as a standard review owes none or a correction changes its tree and its base or paths, ${DELETE_RECORD}`;
export const buildNoTierFault = (
	where: string,
	landed: string,
	under: string,
) =>
	`NO TIER: ${where} has a record, landed ${landed}, under ${under}, so its defects count nowhere until it is corrected: post a record of the same review under a \`**Review tier:**\` line of escalated or mission-critical where the review ran at one, as \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\` says. ${SAME_REVIEW}`;

export const NOTED_RECORDS = {
	3817: "**Review findings:** base fa86cc9ed7c333202bc6b4e5c4939f1934f45641, reviewed 22018e4b7e5113b0a141a9db4f82a6203cf45fe3, landed 88a44510b, paths scripts/lib/read-hidden.js scripts/lib/read-hidden.test.ts scripts/test_write_secret_tty.py scripts/write-secret.js. scripts/write-secret.test.ts and docs/test-read-edges.json joined with the fixes.",
	3826: "**Review findings:** base `88a44510be20f03e872e02ed3b05e0b496d58577`, reviewed `98f36d9c9a871ecd5c577b1f7b08856bd0e1b398`, landed `6a459da0c`, paths `scripts/lib/read-hidden.js,scripts/lib/read-hidden.test.ts,scripts/test_write_secret_tty.py`. Landed names the commit queued on `landing`, not yet on `main`.",
	2085: "**Review findings:** base 23f76f5f0305f7a3dd6768e82d27557778208484, reviewed 75982fd5ef153713a69fd079009076d5b795bde1, landed 19ba39677, paths scripts/lib/atomic-write.js, scripts/lib/atomic-write.test.ts and the 27 routed sites, tests and manifest in that commit",
};

export const readCountLine = (fx: { issueBody: { body: () => string } }) =>
	fx.issueBody.body().split("\n")[0];

export const buildCutOffRecord = (n: number, paths?: string) =>
	`${record(n, ["FIXED: a leak"], sha("c", n), paths)}\n- FIXED: a lock (Standards)\n- TICKETED #9: a race (Standards)`;
export const buildCutOffFault = (issue: number, n: number) =>
	`o/fleet#${issue} has a record, landed ${sha("c", n)}, with 2 - FIXED, - TICKETED or - LOGGED lines past a line that ends its list, so they count 0 until it is corrected: post a record of the same review with its whole list straight under it and the prose after, as \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\` says. ${SAME_REVIEW}`;
export const wholeList = [
	"FIXED: a leak",
	"FIXED: a lock",
	"TICKETED #9: a race",
];

export const buildFleetHit = (...comments: string[]): Hit => ({
	number: 9,
	updated: "2026-11-01",
	comments,
});
export const read = (...comments: string[]) => {
	const fx = fixture({
		hits: { "o/fleet": [buildFleetHit(...comments)] },
		issues: FILED,
	});
	const r = run(fx);
	expect(r.code).toBe(0);
	return {
		stderr: r.stderr,
		count: readCountLine(fx),
		body: fx.issueBody.body(),
	};
};
