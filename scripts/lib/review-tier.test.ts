// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { core, freshSandbox, store } from "./arbiter-testkit.ts";
import { writeFaultyGit } from "./git-fault-fake.ts";
import {
	defineTemplate,
	initGitRepo,
	mkDirOutsideRepo,
} from "./git-fixture.ts";
import { runCore } from "./guard-core-testkit.ts";
import type { TreePorts } from "./guard-host-ports.js";
import { fakeKitContext } from "./kit-context-fake.ts";
import { noop } from "./noop.js";
import { requiredGroup } from "./regex-group.mts";
import { decide, type TierContext } from "./review-tier.js";
import { emissionMatches, RULE_ARG_RE } from "./rule-emission-calls.js";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";
import type { SensitivePath } from "./workflow-core-config.js";

const CORE = path.resolve(__dirname, "review-tier.js");
const COMMIT_PATHS = path.resolve(__dirname, "..", "commit-paths.js");
const RULE_TEXT = path.resolve(__dirname, "rule-text.sh");

import { injectRulesOf, preludeOf } from "./decision-testkit.ts";
import { RULE_CAP } from "./hook-limits.js";
import { buildHostPorts } from "./review-tier-host.js";

const ME = "abcdef12-3456";
const MAX_INSTALL_ROOT = `/Users/${"u".repeat(32)}/.claude-exp-b/plugins/cache/workflow-core/workflow-core/1.10.100`;
const OTHER = "99999999-0000";

const plainRepo = (dir: string) => initGitRepo(dir, path.join(dir, "no-hooks"));

const repos = defineTemplate({
	plain: plainRepo,
	skilled: (dir) => {
		fs.mkdirSync(path.join(dir, "docs"));
		plainRepo(dir);
		const skill = path.join(dir, ".claude", "skills", "code-review");
		fs.mkdirSync(skill, { recursive: true });
		fs.writeFileSync(
			path.join(skill, "SKILL.md"),
			"---\nname: code-review\n---\n",
		);
		execFileSync("git", ["add", "."], { cwd: dir });
		execFileSync("git", ["commit", "-qm", "skill"], { cwd: dir });
	},
});

const repoAt = (dest: string, variant: "plain" | "skilled", hooks: string) => {
	repos.instantiate(dest, variant);
	execFileSync("git", ["config", "core.hooksPath", hooks], { cwd: dest });
	return dest;
};

const sb = freshSandbox((fresh) => {
	repoAt(fresh.repo, "skilled", path.join(fresh.dir, "no-hooks"));
});

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" }).trim();

const declare = (sensitivePaths?: unknown[], tree = sb.repo) => {
	fs.mkdirSync(path.join(tree, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(tree, ".claude", "workflow-core.json"),
		JSON.stringify(sensitivePaths === undefined ? {} : { sensitivePaths }),
	);
};

const write = (rel: string, body = "x\n", tree = sb.repo) => {
	fs.mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true });
	fs.writeFileSync(path.join(tree, rel), body);
};

const stage = (rel: string, tree = sb.repo) => {
	write(rel, "x\n", tree);
	execFileSync("git", ["add", "--", rel], { cwd: tree });
};

interface SkillCall {
	skill?: string;
	sid?: string;
	cwd?: string;
	project?: string;
}

let logs: string[] = [];

const envelope = ({
	skill = "code-review",
	sid = ME,
	cwd,
	project = sb.repo,
}: SkillCall = {}): string | null => {
	const run = runCore(
		"inject-review-tier",
		{
			hook_event_name: "PreToolUse",
			tool_name: "Skill",
			tool_input: { skill },
			session_id: sid,
			cwd,
		},
		{ root: project },
	);
	logs = run.logs;
	if (!run.output) return null;
	expect(run.output.permissionDecision).toBeUndefined();
	return run.output.additionalContext ?? null;
};

const readFragment = (id: string) =>
	fs
		.readFileSync(
			path.resolve(
				__dirname,
				"..",
				"..",
				"docs",
				"agents",
				"rules",
				`${id}.txt`,
			),
			"utf8",
		)
		.trim();

const RLS = {
	name: "RLS and auth boundaries",
	description: "who may read or write what",
	globs: ["supabase/migrations/**"],
	focus: "who can read or write what",
	examples: ["an RLS policy", "a grant", "a role check"],
};

const MONEY = {
	name: "money paths",
	description: "what a guest pays and what a hostel is paid",
};

const SQL = "supabase/migrations/001.sql";

describe("an ordinary review", () => {
	it("says nothing where no area matches and none is globless", () => {
		declare([RLS]);
		stage("app/page.tsx");
		expect(envelope()).toBeNull();
	});

	it("says nothing at a declared none", () => {
		declare([]);
		stage(SQL);
		expect(envelope()).toBeNull();
	});

	it("says nothing to any other skill", () => {
		declare(undefined);
		expect(envelope({ skill: "diagnosing-bugs" })).toBeNull();
		expect(envelope({ skill: "code-review:code-review" })).toBeNull();
	});
});

describe("an escalated review", () => {
	it("names the tier, the area, its paths, focus and examples", () => {
		declare([RLS]);
		stage(SQL);
		const text = envelope() ?? "";
		expect(text).toContain("Tier owed: escalated.");
		expect(text).toContain(
			"- `RLS and auth boundaries` (supabase/migrations/001.sql), not live. Focus: who can read or write what. Examples: an RLS policy; a grant; a role check.",
		);
	});

	it("hands over the mission-critical test and the staged-review mode", () => {
		declare([RLS]);
		stage(SQL);
		const text = envelope() ?? "";
		expect(text).toContain(readFragment("review-tier-escalated"));
		expect(text).toContain("`mission-critical: yes|no, because …`");
		expect(text).toContain("`git diff HEAD $t -- <commit paths>`");
		expect(text).not.toContain(readFragment("review-tier-globless"));
	});

	it("hands over both run briefs, the records and their session-suffixed Artefact paths (#1621)", () => {
		declare([RLS]);
		stage(SQL);
		const text = envelope() ?? "";
		for (const id of [
			"review-focused-run",
			"review-attacker-run",
			"review-tier-records",
		]) {
			expect(text).toContain(readFragment(id));
		}
		expect(text).toContain(
			"Focus and attack Artefact paths: `.claude/tmp/review-focus-abcdef12.md`, `.claude/tmp/review-attack-abcdef12.md`.",
		);
	});

	it("matches a namespaced code-review too (#201)", () => {
		declare([RLS]);
		stage(SQL);
		expect(envelope({ skill: "workflow-core:code-review" })).toContain(
			"Tier owed",
		);
	});

	it("tells a non-live area's session that no ultrareview will be raised", () => {
		declare([RLS]);
		stage(SQL);
		expect(envelope()).toContain(readFragment("review-tier-not-live"));
	});

	it("leaves the non-live line out where every area is live", () => {
		declare([{ ...RLS, live: true }]);
		stage(SQL);
		const text = envelope() ?? "";
		expect(text).toContain(", live. Focus:");
		expect(text).not.toContain(readFragment("review-tier-not-live"));
	});

	it("names the default focus where the area gives none", () => {
		declare([{ ...RLS, focus: undefined }]);
		stage(SQL);
		expect(envelope()).toContain("Focus: access control and money logic.");
	});

	it("restates the areas at a second review in the session, and not the rules", () => {
		declare([RLS]);
		stage(SQL);
		envelope();
		const second = envelope() ?? "";
		expect(second).toContain("`RLS and auth boundaries`");
		expect(second).not.toContain(readFragment("review-tier-escalated"));
	});
});

const recordBase = (sid = ME, sha = git("rev-parse", "HEAD")) => {
	const markers = path.join(sb.repo, ".claude", "tmp", "markers");
	fs.mkdirSync(markers, { recursive: true });
	fs.writeFileSync(path.join(markers, `.concision-base-${sid}`), sha);
};

const record = (file: string, sid = ME, tree = sb.repo) =>
	core.inRecordTree({ tree }, () =>
		store.recordWrite(path.resolve(tree, file), sid),
	);

describe("a session's own change since its base", () => {
	it("escalates on an unstaged file this session wrote", () => {
		declare([RLS]);
		recordBase(ME);
		write(SQL);
		record(SQL, ME);
		expect(envelope()).toContain("Tier owed: escalated.");
	});

	it("stays silent on a file a neighbour session wrote", () => {
		declare([RLS]);
		recordBase(ME);
		write(SQL);
		record(SQL, OTHER);
		expect(envelope()).toBeNull();
	});
});

describe("a session in a linked worktree (#2386)", () => {
	const worktree = (at: string) => {
		git("worktree", "add", "-q", "--detach", at);
		return at;
	};
	const inRoot = () => path.join(sb.repo, ".claude", "worktrees", "wt");

	it("escalates on a path staged in a worktree under the root", () => {
		declare([RLS]);
		const tree = worktree(inRoot());
		declare([RLS], tree);
		stage(SQL, tree);
		const text = envelope({ cwd: path.join(tree, "supabase") }) ?? "";
		expect(text).toContain(`- \`RLS and auth boundaries\` (${SQL})`);
		expect(text).toContain(readFragment("review-tier-escalated"));
	});

	it("escalates on a path staged in a worktree outside the root", () => {
		declare([RLS]);
		const tree = worktree(path.join(sb.dir, "elsewhere"));
		declare([RLS], tree);
		stage(SQL, tree);
		expect(envelope({ cwd: tree })).toContain("Tier owed: escalated.");
	});

	it("escalates on an unstaged file this session wrote in the worktree", () => {
		declare([RLS]);
		const tree = worktree(inRoot());
		declare([RLS], tree);
		recordBase();
		write(SQL, "x\n", tree);
		record(SQL, ME, tree);
		expect(envelope({ cwd: tree })).toContain("Tier owed: escalated.");
	});

	it("judges a worktree session by the worktree's declaration, not the root's (#4304)", () => {
		declare([RLS]);
		const tree = worktree(inRoot());
		stage(SQL, tree);
		expect(envelope({ cwd: tree })).toBe(
			readFragment("review-sensitive-undeclared"),
		);
		declare([], sb.repo);
		declare([RLS], tree);
		expect(envelope({ cwd: tree })).toContain("Tier owed: escalated.");
	});

	it("leaves a path staged in the shared tree unmatched, from a worktree (#4242)", () => {
		declare([RLS]);
		stage(SQL);
		const tree = worktree(inRoot());
		declare([RLS], tree);
		expect(envelope({ cwd: tree })).toBeNull();
	});

	it("leaves a file this session wrote in the shared tree unmatched, from a worktree (#4242)", () => {
		declare([RLS]);
		const tree = worktree(inRoot());
		declare([RLS], tree);
		recordBase();
		write(SQL);
		record(SQL);
		expect(envelope({ cwd: tree })).toBeNull();
	});

	const oldGitAt = (at: string) => {
		vi.stubEnv(
			"WFC_GIT",
			writeFaultyGit(
				{ argPrefix: "--path-format=" },
				{ script: `[ "$(pwd -P)" = ${shellQuote(at)} ] && exit 129` },
				{ under: sb.dir },
			).git,
		);
	};

	it("logs a failed common-dir read in the worktree, and matches the root alone (#2529)", () => {
		declare([RLS]);
		const tree = worktree(inRoot());
		stage(SQL, tree);
		const inShared = "supabase/migrations/002.sql";
		stage(inShared);
		oldGitAt(tree);
		expect(envelope({ cwd: tree })).toContain(
			`- \`RLS and auth boundaries\` (${inShared}),`,
		);
		expect(logs.join("\n")).toMatch(
			/--git-common-dir failed in .* — worktree paths left unmatched/,
		);
	});

	it("logs a failed common-dir read in the root, and matches the root alone (#2581)", () => {
		declare([RLS]);
		const tree = worktree(inRoot());
		stage(SQL, tree);
		const inShared = "supabase/migrations/002.sql";
		stage(inShared);
		oldGitAt(sb.repo);
		expect(envelope({ cwd: tree })).toContain(
			`- \`RLS and auth boundaries\` (${inShared}),`,
		);
		expect(logs.join("\n")).toMatch(
			/--git-common-dir failed in .* — worktree paths left unmatched/,
		);
	});

	it("escalates on a path staged in a host root that is itself a linked worktree", () => {
		const tree = worktree(path.join(sb.dir, "elsewhere"));
		fs.mkdirSync(path.join(tree, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(tree, ".claude", "workflow-core.json"),
			JSON.stringify({ sensitivePaths: [RLS] }),
		);
		stage(SQL, tree);
		expect(envelope({ cwd: tree, project: tree })).toContain(
			"Tier owed: escalated.",
		);
	});

	it("stays on the root, logging nothing, where the cwd is another repository", () => {
		declare([RLS]);
		const other = repoAt(
			path.join(sb.dir, "other"),
			"plain",
			path.join(sb.dir, "no-hooks"),
		);
		stage(SQL, other);
		expect(envelope({ cwd: other })).toBeNull();
		expect(logs.join("\n")).not.toContain("worktree paths left unmatched");
	});
});

describe("a globless area", () => {
	it("is named for the session to judge, with the add-globs instruction", () => {
		declare([RLS, MONEY]);
		stage("app/page.tsx");
		const text = envelope() ?? "";
		expect(text).not.toContain("Tier owed");
		expect(text).toContain(
			"Sensitive areas declared with no globs:\n- `money paths`: what a guest pays and what a hostel is paid, not live.",
		);
		expect(text).toContain(readFragment("review-tier-globless"));
		expect(text).toContain(readFragment("review-tier-escalated"));
		expect(text).toContain(readFragment("review-focused-run"));
	});
});

describe("the rollout line", () => {
	it("tells an adopter with no `sensitivePaths` key that nothing can escalate", () => {
		declare(undefined);
		stage(SQL);
		expect(envelope()).toBe(readFragment("review-sensitive-undeclared"));
	});

	it("says it again at a second review in the session", () => {
		declare(undefined);
		envelope();
		expect(envelope()).toBe(readFragment("review-sensitive-undeclared"));
	});
});

describe("the byte budget (#1619)", () => {
	it("lists three of an area's paths and counts the rest", () => {
		declare([RLS]);
		for (let i = 0; i < 30; i++) stage(`supabase/migrations/${100 + i}.sql`);
		const text = envelope() ?? "";
		expect(text).toContain(
			"(supabase/migrations/100.sql, supabase/migrations/101.sql, supabase/migrations/102.sql, and 27 more)",
		);
		expect(text).toContain(readFragment("review-tier-escalated"));
	});

	it("fits every rule under the cap on Manta's four areas, deferring none", () => {
		declare([
			RLS,
			{
				name: "availability fan-out",
				description: "the parallel availability queries across hostels",
				globs: ["lib/availability/**"],
				focus: "consistency and partial failure",
				examples: ["a retry that double-books", "a timeout read as sold out"],
			},
			{
				...MONEY,
				globs: ["lib/pricing/**"],
				focus: "amounts and double spending",
				examples: ["a price calculation", "a refund", "a currency rounding"],
			},
			{
				name: "reward codes",
				description: "reward-code generation and redemption",
				examples: ["a redemption state change", "a code generator"],
			},
		]);
		stage("supabase/migrations/001_policies.sql");
		stage("lib/availability/fan-out.ts");
		stage("lib/pricing/quote.ts");
		const temp = mkDirOutsideRepo("install-");
		const pad = MAX_INSTALL_ROOT.length - temp.length - 1;
		const root = path.join(temp, "i".repeat(Math.max(pad, 0)));
		let installed: string;
		try {
			expect(pad, `temp dir ${temp} too long to pad`).toBeGreaterThan(0);
			fs.mkdirSync(root);
			for (const sub of ["scripts", "docs"])
				fs.symlinkSync(
					path.resolve(__dirname, "..", "..", sub),
					path.join(root, sub),
				);
			vi.stubEnv("WFC_SCRIPT_ROOT", root);
			installed = envelope() ?? "";
		} finally {
			vi.stubEnv("WFC_SCRIPT_ROOT", undefined);
			fs.rmSync(temp, { recursive: true, force: true });
		}
		expect(installed).toContain(`${root}/`);
		expect(Buffer.byteLength(installed)).toBeLessThanOrEqual(RULE_CAP);
		const checkout = envelope({ sid: `${ME}-2` }) ?? "";
		expect(checkout).toContain(readFragment("review-tier-not-live"));
		expect(installed.replaceAll(`${root}/`, "")).toBe(checkout);
	});
});

describe("the fragments", () => {
	it("state the glossary's mission-critical test as the glossary words it", () => {
		const glossary = fs.readFileSync(
			path.resolve(__dirname, "..", "..", "GLOSSARY.md"),
			"utf8",
		);
		const definition = /\*\*Mission-critical change\*\*:\n(.+)\n/.exec(
			glossary,
		)?.[1];
		expect(definition).toBeDefined();
		expect(readFragment("review-tier-escalated")).toContain(definition);
	});

	it("say the commit adding a globless area's globs is held", () => {
		expect(readFragment("review-tier-globless")).toContain(
			"That commit is held",
		);
	});

	it("ask a yes to name the rule or calculation, and areas= to name the globless areas judged touched (#2082, #2254)", () => {
		expect(readFragment("review-tier-escalated")).toContain(
			"a yes names the rule or calculation",
		);
		expect(readFragment("review-hold")).toContain(
			"--areas <every area the refusal or `Tier owed:` names, and any globless area you judged touched,",
		);
	});

	it("hand a staged review a command printing the marker command with every flag, in a worktree too", () => {
		expect(readFragment("review-tier-escalated")).toContain(
			"Record it with the marker script, worktree too: `scripts/lib/rule-text.sh review-hold`.",
		);
		const hold = execFileSync("bash", [RULE_TEXT, "review-hold"], {
			encoding: "utf8",
		});
		expect(hold.trim()).toBe(readFragment("review-hold"));
		expect(hold).toMatch(
			/^ {2}node scripts\/write-review-marker\.js .*--paths /m,
		);
	});

	it("name the record formats and the pin exactly as the re-measure checker reads them", () => {
		const records = readFragment("review-tier-records");
		for (const format of [
			"`**Review tier:** <tier>`",
			"`**Review findings:** base <marker base=>, reviewed <tree-sha>, landed <sha>, paths <marker paths=>`",
			"`- FIXED|TICKETED #<n>|DECLINED: <defect> (<runs>)`",
			"`**Escaped defect:** <landed sha> — <one line>`",
			"git update-ref refs/reviewed/$t $t",
		]) {
			expect(records).toContain(format);
		}
	});

	it("spell the pin's path list apart from the diff's", () => {
		const pinned =
			"`t=$(node scripts/commit-paths.js --tree [--patch <file>] -- <unpatched paths>)";
		expect(readFragment("review-tier-records")).toContain(pinned);
		expect(readFragment("review-hold")).toContain(pinned);
		expect(readFragment("review-hold")).toContain(
			"`git diff HEAD $t -- <commit paths>`",
		);
	});
	const readSpelled = (
		id: string,
		lead: RegExp,
		fill: Record<string, string>,
	): string => {
		const cmd = new RegExp(`${lead.source}\`git (.+?)\``).exec(
			readFragment(id),
		);
		expect(cmd).not.toBeNull();
		return git(
			...Object.entries(fill)
				.reduce((c, [hole, value]) => c.replace(hole, value), cmd?.[1] ?? "")
				.split(" "),
		);
	};
	const replay = (base: string, tree: string, paths: string) =>
		readSpelled("review-tier-records", /Replay: /, {
			"<base>": base,
			"<tree-sha>": tree,
			"<marker paths=>": paths.replaceAll(",", " "),
		});
	const pin = (args: string[]) =>
		runInProcess(COMMIT_PATHS, ["--tree", ...args], {
			cwd: sb.repo,
			env: { ...process.env },
		}).stdout.trim();

	it("replay a start-point review to the runs' diff, not a neighbour's file committed since", () => {
		write("quote.ts", "price = 1\n");
		write("tax.ts", "rate = 1\n");
		git("add", "quote.ts", "tax.ts");
		git("commit", "-qm", "seed");
		const start = git("rev-parse", "HEAD");
		write("quote.ts", "price = 2\n");
		git("commit", "-qam", "own earlier commit");
		write("app/neighbour.ts", "theirs\n");
		git("add", "app/neighbour.ts");
		git("commit", "-qm", "neighbour");
		write("quote.ts", "price = 3\n");
		write("tax.ts", "rate = 2\n");
		const reviewedDiff = git("diff", start, "--", "quote.ts", "tax.ts");
		const tree = pin(["--", "quote.ts", "tax.ts"]);
		expect(replay(start, tree, "quote.ts,tax.ts")).toBe(reviewedDiff);
		expect(git("diff", "--stat", start, tree)).toContain("app/neighbour.ts");
	});

	const writeQuote = (mid: string, end: string) =>
		write("quote.ts", ["a", mid, ..."bcdefgh", end].join("\n"));
	const seed = () => {
		writeQuote("1", "2");
		write("tax.ts", "rate = 1\n");
		git("add", "quote.ts", "tax.ts");
		git("commit", "-qm", "seed");
		return git("rev-parse", "HEAD");
	};
	const writeFirstHunkPatch = () => {
		writeQuote("10", "2");
		const patch = path.join(sb.dir, "hunk.patch");
		fs.writeFileSync(patch, `${git("diff", "--", "quote.ts")}\n`);
		writeQuote("10", "20");
		return patch;
	};

	it("replay a staged --patch review to the runs' diff the tier block gives (#2081)", () => {
		const head = seed();
		write("tax.ts", "rate = 2\n");
		const tree = pin(["--patch", writeFirstHunkPatch(), "--", "tax.ts"]);
		const runs = readSpelled("review-tier-escalated", /diff /, {
			$t: tree,
			"<commit paths>": "quote.ts tax.ts",
		});
		expect(runs).not.toContain("+20");
		expect(replay(head, tree, "quote.ts,tax.ts")).toBe(runs);
		expect(
			readSpelled("review-hold", /fixed point `HEAD`, diff /, {
				$t: tree,
				"<commit paths>": "quote.ts tax.ts",
			}),
		).toBe(runs);
	});

	it("replay a start-point --patch review to the runs' diff the hold gives (#2081)", () => {
		const start = seed();
		write("tax.ts", "rate = 2\n");
		git("commit", "-qam", "own earlier commit");
		write("tax.ts", "rate = 3\n");
		const tree = pin(["--patch", writeFirstHunkPatch(), "--", "tax.ts"]);
		const runs = readSpelled("review-hold", /fixed point that sha, diff /, {
			"<that sha>": start,
			$t: tree,
			"<commit paths>": "quote.ts tax.ts",
		});
		expect(runs).not.toContain("+20");
		expect(replay(start, tree, "quote.ts,tax.ts")).toBe(runs);
	});
});

describe("the tier block's injectRules branches", () => {
	it("are the shared ids plus each subset of the optional ones", () => {
		const lists = emissionMatches(fs.readFileSync(CORE, "utf8")).map((m) =>
			[...(m[1] ?? "").matchAll(RULE_ARG_RE)].map((a) => a[1]),
		);
		expect(lists.length).toBeGreaterThan(1);
		const shared = lists.reduce((a, b) => (a.length <= b.length ? a : b));
		const tails = lists.map((ids) => {
			expect(ids.slice(0, shared.length)).toEqual(shared);
			return ids.slice(shared.length);
		});
		const optional = [...new Set(tails.flat())];
		expect(optional.length).toBeGreaterThan(0);
		const subsets: string[][] = [[]];
		for (const id of optional)
			for (const s of subsets.slice()) subsets.push([...s, id]);
		expect(tails.map((t) => t.join(" ")).sort()).toEqual(
			subsets.map((s) => s.join(" ")).sort(),
		);
	});
});

describe("the cases a mutant must not survive (#2792)", () => {
	const Escalated = readFragment("review-tier-escalated");

	it("says nothing to a bare code-review where the host has no local skill (#1165)", () => {
		declare([RLS]);
		stage(SQL);
		fs.rmSync(path.join(sb.repo, ".claude", "skills"), {
			recursive: true,
		});
		expect(envelope()).toBeNull();
		expect(envelope({ skill: "workflow-core:code-review" })).toContain(
			"Tier owed: escalated.",
		);
	});

	it("lists exactly three paths without a count", () => {
		declare([RLS]);
		for (let i = 0; i < 3; i++) stage(`supabase/migrations/${100 + i}.sql`);
		expect(envelope()).toContain(
			"(supabase/migrations/100.sql, supabase/migrations/101.sql, supabase/migrations/102.sql), not live.",
		);
	});

	it("leaves the Examples clause off an area that gives none", () => {
		declare([{ ...RLS, examples: [] }]);
		stage(SQL);
		expect(envelope()).toContain(
			"- `RLS and auth boundaries` (supabase/migrations/001.sql), not live. Focus: who can read or write what.\n",
		);
	});

	it("leaves the non-live line out where a globless area is live too", () => {
		declare([
			{ ...RLS, live: true },
			{ ...MONEY, live: true },
		]);
		stage(SQL);
		const text = envelope() ?? "";
		expect(text).toContain(
			"- `money paths`: what a guest pays and what a hostel is paid, live.",
		);
		expect(text).toContain(readFragment("review-tier-globless"));
		expect(text).not.toContain(readFragment("review-tier-not-live"));
	});

	it("tells a non-live globless area's session no ultrareview will be raised", () => {
		declare([{ ...RLS, live: true }, MONEY]);
		stage(SQL);
		expect(envelope()).toContain(readFragment("review-tier-not-live"));
	});

	it("orders the tier's areas ahead of the globless ones", () => {
		declare([RLS, MONEY]);
		stage(SQL);
		const text = envelope() ?? "";
		expect(text.indexOf("Tier owed: escalated.")).toBeLessThan(
			text.indexOf("Sensitive areas declared with no globs:"),
		);
		expect(
			text.startsWith(
				"Sensitive paths declared in `.claude/workflow-core.json`:\nTier owed: escalated.",
			),
		).toBe(true);
		expect(text).toContain(Escalated);
	});

	it("bills nothing since the base to a session with no recorded base", () => {
		declare([RLS]);
		write(SQL);
		record(SQL);
		expect(envelope()).toBeNull();
	});

	it("falls back to the merge base where a rebase moved the base off HEAD's line (mantahostels#114)", () => {
		declare([RLS]);
		const fork = git("rev-parse", "HEAD");
		write("side.md", "side\n");
		git("add", "side.md");
		git("commit", "-qm", "rewritten away");
		const offLine = git("rev-parse", "HEAD");
		git("reset", "-q", "--hard", fork);
		recordBase(ME, offLine);
		write(SQL);
		record(SQL);
		expect(envelope()).toContain("Tier owed: escalated.");
	});

	it("escalates on a tracked file this session changed since a base recorded with its newline", () => {
		declare([RLS]);
		stage(SQL);
		git("commit", "-qm", "seed");
		recordBase(ME, `${git("rev-parse", "HEAD")}\n`);
		write(SQL, "changed\n");
		record(SQL);
		expect(envelope()).toContain("Tier owed: escalated.");
	});

	it("bills nothing to a base git cannot place", () => {
		declare([RLS]);
		recordBase(ME, "0".repeat(40));
		write(SQL);
		record(SQL);
		expect(envelope()).toBeNull();
	});

	it("logs a write ledger that will not read, and bills nothing since the base", () => {
		declare([RLS]);
		recordBase(ME);
		write(SQL);
		fs.mkdirSync(core.paths.ledger(ME), { recursive: true });
		expect(envelope()).toBeNull();
		expect(logs).toContain(
			"the write ledger did not read — this session's unstaged changes left unmatched",
		);
	});

	it("bills a worktree outside the root none of the root's ledger (#4457)", () => {
		declare([RLS]);
		write(SQL);
		record(SQL);
		git("add", "--", SQL);
		git("commit", "-qm", "own");
		recordBase(ME);
		const tree = path.join(sb.dir, "elsewhere");
		git("worktree", "add", "-q", "--detach", tree);
		declare([RLS], tree);
		fs.rmSync(path.join(tree, SQL));
		expect(envelope({ cwd: tree })).toBeNull();
	});

	it("logs a staged listing git fails, and states no tier (#3446)", () => {
		declare([RLS]);
		stage(SQL);
		vi.stubEnv(
			"WFC_GIT",
			writeFaultyGit(
				{ words: ["diff", "--cached"] },
				{ exit: 128 },
				{ under: sb.dir },
			).git,
		);
		expect(envelope()).toBeNull();
		expect(logs).toContain(
			`git diff --cached failed in ${sb.repo} — its staged paths left unmatched`,
		);
	});

	it("answers git overrunning as the core logs it, in the host ports (#3446)", () => {
		recordBase(ME);
		const fresh = [
			"./hook-deadline.js",
			"./git.js",
			"./host-root.js",
			"./review-tier-host.js",
		];
		const drop = () => {
			for (const m of fresh) delete require.cache[require.resolve(m)];
		};
		drop();
		try {
			const deadline: typeof import("./hook-deadline.js") = require("./hook-deadline.js");
			deadline.startEntryClock(
				"PostToolUse",
				Date.now() - process.uptime() * 1000 - 7500,
			);
			const host: typeof import("./review-tier-host.js") = require("./review-tier-host.js");
			const ports = host.buildHostPorts({ root: sb.repo });
			expect(() => ports.sessionBase(ME, sb.repo)).toThrow(
				"git merge-base overran its timeout",
			);
			expect(ports.staged(sb.repo)).toBeNull();
			expect(ports.changedSince(sb.repo, "HEAD")).toBeNull();
		} finally {
			drop();
		}
	});

	it("logs a HEAD declaration that will not read, and stays at the tier the staged paths owe", () => {
		write(".claude/workflow-core.json", "{ not json");
		git("add", ".claude/workflow-core.json");
		git("commit", "-qm", "broken declaration");
		declare([]);
		git("add", ".claude/workflow-core.json");
		expect(envelope()).toBeNull();
		expect(logs.join("\n")).toMatch(
			/^the declaration at HEAD did not read — a narrowing of it not checked: /m,
		);
	});

	describe("the host port's declaration at a revision", () => {
		const unbornRepo = () => {
			const unborn = path.join(sb.dir, "unborn");
			fs.mkdirSync(unborn);
			execFileSync("git", ["init", "-q", unborn]);
			execFileSync("git", ["config", "user.email", "t@example.com"], {
				cwd: unborn,
			});
			execFileSync("git", ["config", "user.name", "t"], { cwd: unborn });
			return unborn;
		};
		const portAt = (tree: string) =>
			buildHostPorts({ root: tree }).declaredAt(tree, "HEAD");

		it("reads an unborn HEAD as declaring nothing", () => {
			expect(portAt(unbornRepo())).toBeUndefined();
		});

		it("throws on an unborn HEAD where git will not run", () => {
			const unborn = unbornRepo();
			vi.stubEnv(
				"WFC_GIT",
				writeFaultyGit(
					{ words: ["rev-parse"] },
					{ exit: 128 },
					{ under: sb.dir },
				).git,
			);
			expect(() => portAt(unborn)).toThrow();
		});
	});

	it("logs a config that will not read, and says nothing", () => {
		fs.writeFileSync(
			path.join(sb.repo, ".claude", "workflow-core.json"),
			"{ not json",
		);
		stage(SQL);
		expect(envelope()).toBeNull();
		expect(logs.join("\n")).toMatch(
			/^the workflow-core config did not read — review tier not stated: /m,
		);
	});

	const buildStubTree = (root: string): TreePorts => ({
		root,
		git: () => ({ ok: false, why: "stub tree" }),
		read: () => ({ state: "absent" }),
		repoRel: () => null,
	});
	const buildStubCtx = (over: Partial<TierContext>): TierContext => ({
		...fakeKitContext(),
		...buildStubTree("/r"),
		exists: () => true,
		isFile: () => true,
		env: {},
		session: "",
		tree: () => buildStubTree("/r"),
		commonDir: () => null,
		staged: () => [SQL],
		sessionBase: () => null,
		changedSince: () => [],
		billed: () => [],
		declared: () => [{ ...RLS, live: false }],
		declaredAt: () => [{ ...RLS, live: false }],
		ruleText: () => {
			throw new Error("store down");
		},
		corePaths: (t: string) => t,
		docPath: (name: string) => `docs/${name}`,
		log: noop,
		...over,
	});

	it("leaves the Artefact paths unsuffixed for a payload with no session", () => {
		const d = decide("code-review", buildStubCtx({}));
		expect(preludeOf(d)).toContain(
			"`.claude/tmp/review-focus.md`, `.claude/tmp/review-attack.md`.",
		);
	});

	it("reads no common dir where the session's tree is the root itself", () => {
		const said: string[] = [];
		decide(
			"code-review",
			buildStubCtx({
				commonDir: () => {
					throw new Error("common dir read");
				},
				log: (what: string) => said.push(what),
			}),
		);
		expect(said).toEqual([]);
	});

	it("bills nothing since a base to a payload with no session", () => {
		expect(
			decide(
				"code-review",
				buildStubCtx({
					staged: () => [],
					sessionBase: () => "b",
					billed: () => [SQL],
					changedSince: () => [SQL],
				}),
			),
		).toBeNull();
	});

	it("bills a worktree under the root only the ledger paths under its place", () => {
		expect(
			decide(
				"code-review",
				buildStubCtx({
					session: ME,
					tree: () => buildStubTree("/r/wt"),
					commonDir: () => "/c",
					staged: () => [],
					sessionBase: () => "b",
					billed: () => [`ab/${SQL}`],
					changedSince: (t: string) => (t === "/r/wt" ? [SQL] : []),
				}),
			),
		).toBeNull();
	});

	const logged = (over: Partial<TierContext>) => {
		const said: string[] = [];
		decide(
			"code-review",
			buildStubCtx({
				...over,
				log: (what: string) => said.push(what),
			}),
		);
		return said;
	};
	const overran = () => {
		throw new Error("git overran its timeout");
	};

	it("logs a staged listing git will not give (#3446)", () => {
		expect(logged({ staged: () => null })).toEqual([
			"git diff --cached failed in /r — its staged paths left unmatched",
		]);
	});

	it("logs a session base that overran (#3446)", () => {
		expect(logged({ session: ME, sessionBase: overran })).toEqual([
			"this session's base did not place — its unstaged changes left unmatched: git overran its timeout",
		]);
	});

	it("logs a changed-path listing git will not give (#3446)", () => {
		expect(
			logged({ session: ME, sessionBase: () => "b", changedSince: () => null }),
		).toEqual([
			"git diff or ls-files failed in /r — this session's unstaged changes there left unmatched",
		]);
	});

	it("spells the undeclared line's core paths as an install reaches them", () => {
		expect(
			decide(
				"code-review",
				buildStubCtx({
					declared: () => undefined,
					ruleText: () => "see docs/x.txt",
					corePaths: (t: string) => `${t} [resolved]`,
				}),
			),
		).toEqual({ context: "see docs/x.txt [resolved]" });
	});

	describe("a change to the declaration that narrows it (#3905)", () => {
		const DeclarationPath = ".claude/workflow-core.json";
		const narrowing = (declared: SensitivePath[] | undefined) =>
			decide(
				"code-review",
				buildStubCtx({
					staged: () => [DeclarationPath],
					declared: () => declared,
					declaredAt: () => [{ ...RLS, live: false }],
				}),
			);

		it.each([
			["emptying it", undefined],
			["declaring none", []],
			["dropping the area's globs", [{ ...RLS, globs: [], live: false }]],
		])(
			"states the escalated tier and the area's focus on %s",
			(_, declared) => {
				const decision = narrowing(declared);
				expect(String(preludeOf(decision))).toContain("Tier owed: escalated.");
				expect(String(preludeOf(decision))).toContain(RLS.name);
				expect(injectRulesOf(decision)).toContain("review-focused-run");
			},
		);

		it("states the escalated tier on a narrowing committed since the session base", () => {
			const decision = decide(
				"code-review",
				buildStubCtx({
					session: ME,
					staged: () => [],
					sessionBase: () => "BASE",
					changedSince: () => [DeclarationPath],
					billed: () => [DeclarationPath],
					declared: () => [],
					declaredAt: (_: string, rev: string) =>
						rev === "BASE" ? [{ ...RLS, live: false }] : [],
				}),
			);
			expect(String(preludeOf(decision))).toContain("Tier owed: escalated.");
			expect(String(preludeOf(decision))).toContain(RLS.name);
		});

		it("adds nothing where the declaration keeps every glob", () => {
			const decision = decide(
				"code-review",
				buildStubCtx({
					staged: () => [DeclarationPath],
					declared: () => [{ ...RLS, live: false }],
					declaredAt: () => [{ ...RLS, live: false }],
				}),
			);
			expect(String(preludeOf(decision) ?? "")).not.toContain("Tier owed");
		});

		it("adds nothing where the change does not touch the declaration", () => {
			const decision = decide(
				"code-review",
				buildStubCtx({
					staged: () => ["app/page.tsx"],
					declared: () => [],
					declaredAt: () => [{ ...RLS, live: false }],
				}),
			);
			expect(decision).toBeNull();
		});
	});

	it("states the undeclared line's fallback where the store cannot give it", () => {
		expect(
			decide("code-review", buildStubCtx({ declared: () => undefined })),
		).toEqual({
			context:
				"No sensitive paths are declared, so no review here can escalate; the rule could not be read from docs/agents/rules/review-sensitive-undeclared.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		});
	});
});

describe("the session base and billed paths, in both twins (#2971)", () => {
	const libs = ["concision-marker.sh", "code-signal.sh"].map((f) =>
		path.resolve(__dirname, f),
	);
	const arbiter = path.resolve(__dirname, "..", "session-arbiter.js");
	const markers = () => path.join(sb.repo, ".claude", "tmp", "markers");

	const commit = (rel: string, sid?: string) => {
		stage(rel);
		git("commit", "-qm", rel);
		if (sid) store.recordCommit(git("rev-parse", "HEAD"), sid);
	};

	const bashTwin = () => {
		const out = execFileSync(
			"bash",
			[
				"-c",
				`source "$1" && source "$2" || exit 9
base="$(concision_session_base "$3" "$4")" || exit 0
printf '%s\\n' "$base"
mine="$(mktemp)" && node "$5" writes "$4" --committed >"$mine" || exit 8
written_paths "$base" "$mine" | LC_ALL=C sort
rm -f "$mine"`,
				"twin",
				...libs,
				markers(),
				ME,
				arbiter,
			],
			{ cwd: sb.repo, encoding: "utf8" },
		);
		const [base = "", ...billed] = out.split("\n").filter(Boolean);
		return { base, billed };
	};

	const nodeTwin = (paths: string[]) => {
		declare(paths.map((p) => ({ name: p, description: "d", globs: [p] })));
		const text = envelope() ?? "";
		const billedLine = /^- `([^`]+)` \(/gm;
		const billed = [...text.matchAll(billedLine)]
			.map((m) => requiredGroup(m, 1, billedLine))
			.sort();
		return {
			base: buildHostPorts({ root: sb.repo }).sessionBase(ME, sb.repo),
			billed,
		};
	};

	const fixture = () => {
		write(".gitignore", ".claude/tmp/\nignored.js\n");
		git("add", ".gitignore");
		commit("tracked-mine.js");
		commit("tracked-theirs.js");
		const fork = git("rev-parse", "HEAD");
		commit("dropped.js");
		recordBase(ME, git("rev-parse", "HEAD"));
		git("reset", "-q", "--hard", fork);
		commit("theirs-committed.js", OTHER);
		commit("mine-committed.js", ME);
		for (const [rel, sid] of [
			["tracked-mine.js", ME],
			["new-mine.js", ME],
			["café-mine.js", ME],
			["ignored.js", ME],
			["tracked-theirs.js", OTHER],
			["new-theirs.js", OTHER],
		] as const) {
			write(rel, "y\n");
			record(rel, sid);
		}
		return fork;
	};

	const fixturePaths = [
		"café-mine.js",
		"ignored.js",
		"mine-committed.js",
		"new-mine.js",
		"new-theirs.js",
		"theirs-committed.js",
		"tracked-mine.js",
		"tracked-theirs.js",
	];
	const ownPaths = [
		"café-mine.js",
		"mine-committed.js",
		"new-mine.js",
		"tracked-mine.js",
	].sort();

	it("place a base rebased off HEAD at its merge base", () => {
		const fork = fixture();
		expect(bashTwin().base).toBe(fork);
		expect(nodeTwin(fixturePaths).base).toBe(fork);
	});

	it("bill the session's own tracked, new and committed paths and no neighbour's", () => {
		fixture();
		expect(bashTwin().billed).toEqual(ownPaths);
		expect(nodeTwin(fixturePaths).billed).toEqual(ownPaths);
	});

	it("keep a base behind HEAD on its line as recorded", () => {
		recordBase(ME);
		const base = git("rev-parse", "HEAD");
		commit("later.js");
		expect(bashTwin().base).toBe(base);
		expect(nodeTwin(fixturePaths).base).toBe(base);
	});
});
