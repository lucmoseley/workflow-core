// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	addedCheckVerdict,
	parseVerdict,
	runCheckCommand,
} from "./gate-check.js";
import { judgeBound, readHistory, recordReading } from "./gate-projection.js";
import { hostRoot } from "./host-root.js";
import { qualifyProse } from "./qualify-citations.js";
import { readHostTracker } from "./refill-repos.js";
import { shellQuote } from "./sh-quote.mts";

// guess, #3487
const TIMEOUT_MS = 5000;
const DAY_MS = 864e5;
const NOW = Date.parse("2026-11-28T00:00:00Z");
const COMMAND = 'echo "1 of 15 commits"';
const gate = (check: string) =>
	`**Gated on:** it lands — check: ${check} — abandon if: it is dropped\n`;
const verdictOf = (before: string, after: string, run = true) =>
	addedCheckVerdict(before, after, { run, timeoutMs: TIMEOUT_MS });

function inAdopter<T>(judge: () => T): T {
	const adopter = fs.mkdtempSync(path.join(os.tmpdir(), "gate-adopter-"));
	try {
		execFileSync("git", ["init", "-q", adopter]);
		vi.stubEnv("GIT_DIR", path.join(adopter, ".git"));
		return judge();
	} finally {
		fs.rmSync(adopter, { recursive: true, force: true });
	}
}

describe("a check the write adds", () => {
	it.each([
		["true", "NO-OUTPUT"],
		["false", "DEAD"],
		["`echo `x``", "NOT-A-COMMAND"],
	])("refuses `%s` as %s, naming the printing fix", (check, state) => {
		const { refusals } = verdictOf("", gate(check));
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain(`reads as ${state}`);
		expect(refusals[0]).toContain(
			'&& echo "met: on main" || echo "unmet: not on main"',
		);
	});

	it("runs a check written after the abort clause (#8586)", () => {
		const late = (check: string) =>
			`**Gated on:** it lands — abandon if: it is dropped — check: ${check}\n`;
		const { refusals } = verdictOf("", late("`true`"));
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain("reads as NO-OUTPUT");
		expect(verdictOf("", late("`echo met: on main`"))).toEqual({
			refusals: [],
			warnings: [],
		});
	});

	it.each([
		"it lands — check: echo met: a — abandon if: it is dropped — check: echo met: b",
		"it lands — abandon if: — check: echo met: a",
		"it lands — abandon if: a — check: echo met: a — abandon if: b",
	])(
		"refuses `%s`, whose late check cannot be tested, naming the order to write (#8586)",
		(tail) => {
			for (const run of [true, false]) {
				const { refusals } = verdictOf("", `**Gated on:** ${tail}\n`, run);
				expect(refusals).toHaveLength(1);
				expect(refusals[0]).toContain(
					"`**Gated on:** <condition> — check: <command> — abandon if: <clause>`",
				);
			}
		},
	);

	it("passes a check that prints a verdict, whatever its exit code", () => {
		for (const check of ["`echo met: on main`", "echo unmet: nothing; false"])
			expect(verdictOf("", gate(check))).toEqual({
				refusals: [],
				warnings: [],
			});
		expect(verdictOf("", gate('`echo "8 of 8 verdicts"`'))).toEqual({
			refusals: [],
			warnings: [],
		});
	});

	it.each([
		["`echo 7`", "`7`"],
		["`echo round-log rows: 0`", "`round-log rows: 0`"],
	])(
		"refuses %s, whose reading %s carries no verdict, naming both fixes, where a check printing a verdict passes (#5756)",
		(check, shown) => {
			const { refusals } = verdictOf("", gate(check));
			expect(refusals).toHaveLength(1);
			expect(refusals[0]).toContain(
				`prints ${shown}, which carries no verdict`,
			);
			expect(refusals[0]).toContain('echo "met: on main"');
			expect(refusals[0]).toContain("of 25 rows");
		},
	);

	it("warns a check that runs past its budget, and refuses nothing", () => {
		const { refusals, warnings } = addedCheckVerdict("", gate("sleep 5"), {
			run: true,
			timeoutMs: 200,
		});
		expect(refusals).toEqual([]);
		expect(warnings.join("\n")).toContain("OVER-BUDGET");
	});

	it.each([124, 137])(
		"reads exit %i inside the budget as the command's own, not as the budget's kill (#5568)",
		(status) => {
			expect(
				runCheckCommand(`exit ${status}`, TIMEOUT_MS, os.tmpdir()).state,
			).toBe("DEAD");
		},
	);

	it("judges only the parse where the route cannot run it", () => {
		expect(verdictOf("", gate("true"), false).refusals).toEqual([]);
		const [warning] = verdictOf("", gate("true"), false).warnings;
		expect(warning).toContain("was not run here");
		expect(warning).toContain("of 25 rows");
		expect(verdictOf("", gate("`echo `x``"), false).refusals).toHaveLength(1);
	});
});

describe("a check on another repo's issue", () => {
	const readsTheirTree = "`cat their-file.txt`";
	const theirs = "owner/theirs";
	let home: string;

	const homeHolding = (tracker: string) => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "gate-check-home-"));
		const root = path.join(home, "theirs");
		fs.mkdirSync(path.join(root, ".git"), { recursive: true });
		fs.mkdirSync(path.join(root, ".claude"));
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify({ tracker }),
		);
		fs.writeFileSync(
			path.join(root, "their-file.txt"),
			"unmet: their reading\n",
		);
		vi.stubEnv("HOME", home);
		return root;
	};
	const verdictOn = (repo: string, check: string) =>
		addedCheckVerdict("", gate(check), {
			run: true,
			repo,
			timeoutMs: TIMEOUT_MS,
		});

	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(home, { recursive: true, force: true });
	});

	it("runs in that repo's checkout, so a check its tree answers passes", () => {
		homeHolding(theirs);
		expect(verdictOn(theirs, readsTheirTree)).toEqual({
			refusals: [],
			warnings: [],
		});
	});

	it("hands the check that checkout's environment, not this session's", () => {
		const root = homeHolding(theirs);
		vi.stubEnv("WFC_REPO_ROOT", os.tmpdir());
		const printed = path.join(root, "seen");
		expect(
			verdictOn(
				theirs,
				`\`echo "unmet: $WFC_REPO_ROOT" | tee ${shellQuote(printed)}\``,
			).refusals,
		).toEqual([]);
		expect(fs.readFileSync(printed, "utf8").trim()).toBe(`unmet: ${root}`);
	});

	it("refuses, naming the missing checkout, and never runs it in this tree", () => {
		homeHolding("owner/someone-else");
		const canary = path.join(home, "ran");
		const { refusals } = verdictOn(
			"owner/nobody",
			`\`echo ran > ${shellQuote(canary)}; echo reading\``,
		);
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain(
			`no checkout under ${home} tracks owner/nobody`,
		);
		expect(fs.existsSync(canary)).toBe(false);
	});

	it("still judges the parse with no checkout, and adds no refusal for a line with no check", () => {
		homeHolding("owner/someone-else");
		expect(verdictOn("owner/nobody", "`echo `x``").refusals[0]).toContain(
			"reads as NOT-A-COMMAND",
		);
		expect(
			addedCheckVerdict(
				"",
				"**Gated on:** it lands — abandon if: it is dropped\n",
				{ run: true, repo: "owner/nobody" },
			),
		).toEqual({ refusals: [], warnings: [] });
	});
});

describe("a check reading an unfetched origin ref (#5697)", () => {
	const pinRead =
		"git -C ~/x show origin/main:.claude/settings.json | grep v3.2.0";

	it.each([true, false])(
		"refuses it, naming the live reads, whether or not the route runs it (run: %s)",
		(run) => {
			const { refusals } = verdictOf("", gate(`\`${pinRead}\``), run);
			expect(refusals).toHaveLength(1);
			expect(refusals[0]).toContain("reads an `origin/` ref in ~/x");
			expect(refusals[0]).toContain(
				"release-contains.js <sha> --pinned-by <owner/repo>",
			);
			expect(refusals[0]).toContain("gh api");
		},
	);

	it("names only the gh api read in an adopter, which ships no release-contains.js, where the case above names both (#5757)", () => {
		const { refusals } = inAdopter(() =>
			verdictOf("", gate(`\`${pinRead}\``), false),
		);
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain("gh api");
		expect(refusals[0]).not.toContain("release-contains");
	});

	it("passes one that fetches that checkout first, and a read of the host's own origin", () => {
		for (const check of [
			`git -C ~/x fetch -q origin && ${pinRead}`,
			`git -C "$HOME/x" fetch -q && ${pinRead}`,
			"git merge-base --is-ancestor HEAD origin/main && echo on || echo off",
		])
			expect(verdictOf("", gate(check), false).refusals).toEqual([]);
	});

	it("refuses one whose fetch comes after the read, or fetches another checkout", () => {
		for (const check of [
			`${pinRead}; git -C ~/x fetch`,
			`git -C ~/y fetch && ${pinRead}`,
		])
			expect(verdictOf("", gate(check), false).refusals).toHaveLength(1);
	});

	const cdRead = "cd ~/x && git show origin/main:.claude/settings.json";
	const gitDirRead =
		"git --git-dir ~/x/.git show origin/main:.claude/settings.json";

	it.each([
		cdRead,
		gitDirRead,
		"git --git-dir=~/x/.git show origin/main:a",
		"git --work-tree ~/x show origin/main:a",
		"(cd ~/x; git log -1 origin/main)",
		"cd -- ~/x && git show origin/main:a",
		"if cd ~/x; then git show origin/main:a; fi",
		"GIT_DIR=~/x/.git git show origin/main:a",
		"git --namespace foo -C ~/x show origin/main:a",
		"git -c k=v -C ~/x show origin/main:a",
		"/usr/bin/git -C ~/x show origin/main:a",
		"echo `git -C ~/x show origin/main:a`",
		'[ "$(git -C ~/x rev-parse origin/main)" = abc ] && echo met',
		"git -C ~/y fetch & git -C ~/x show origin/main:a",
		"git -C ~/x log --format='%h;%s' origin/main",
		'echo "a\\"b"; git -C ~/x show origin/main:a',
		"git -C ~ fetch && git -C ~/x show origin/main:a",
		"bash -c 'git -C ~/x show origin/main:a'",
		'eval "git -C ~/x show origin/main:a"',
		'eval -- "git -C ~/x show origin/main:a"',
		'"eval" "git -C ~/x show origin/main:a"',
		"eval git -C ~/x show origin/main:a '$x'",
		'sudo eval "git -C ~/x show origin/main:a"',
		`bash -c 'git -C ~/x show origin/main:a; eval "$X"'`,
		"$SUDO git -C ~/x show origin/main:a",
		"bash -c 'eval true; git -C ~/x show origin/main:a'",
		"sudo -u git git -C ~/x show origin/main:a",
	])(
		"refuses one reading another checkout's origin through %s (#5755)",
		(check) => {
			const { refusals } = verdictOf("", gate(check), false);
			expect(refusals).toHaveLength(1);
			expect(refusals[0]).toContain("reads an `origin/` ref in ~/x");
			expect(refusals[0]).toContain("gh api");
		},
	);

	it.each([
		"cd -P ~/x && git show origin/main:a",
		"cd $Y; cd ~/x; git show origin/main:a",
		"cd ~/y; eval 'cd ~/x'; git show origin/main:a",
		"cd ~/x; pushd ~/y; git show origin/main:a",
		"cd ~/x; git fetch; cd / && git show origin/main:a",
	])(
		"refuses %s, where the walk loses or leaves the cwd it seeded (#7420)",
		(check) => {
			expect(verdictOf("", gate(check), false).refusals).toHaveLength(1);
		},
	);

	it("passes each spelling with a fetch of that checkout before it (#5755)", () => {
		for (const check of [
			"cd ~/x && git fetch -q && git show origin/main:a",
			"git -C ~/x fetch && cd ~/x && git show origin/main:a",
			"git --git-dir ~/x/.git fetch && git --git-dir ~/x/.git show origin/main:a",
			`git -C ~/x fetch && ${gitDirRead}`,
			"cd ~/x && git -C . fetch && git show origin/main:a",
			"git -C ~/x remote update && cd ~/x && cd scripts && git show origin/main:a",
			'git -C "$REPO" fetch && git -C "$REPO" show origin/main:a',
			"cd ~/x && git pull -q && git show origin/main:a 2>&1",
		])
			expect(verdictOf("", gate(check), false).refusals).toEqual([]);
	});

	it("passes a read of the host's own origin (#5755)", () => {
		for (const check of [
			"cd scripts && git log -1 origin/main",
			'cd "$(git rev-parse --show-toplevel)" && git show origin/main:a',
			"(cd ~/x && make) && git merge-base --is-ancestor X origin/main && echo met",
			"cd ~/x && ls; cd - && git show origin/main:a",
			"git --git-dir .git show origin/main:a",
			"git -C . show origin/main:a",
			"cd ~/x | true; git show origin/main:a",
			"cd .. && git show origin/main:a",
		])
			expect(verdictOf("", gate(check), false).refusals).toEqual([]);
	});

	it("passes an eval whose unread words hold no origin ref (#6790)", () => {
		for (const check of ['eval "$CHECK"', 'eval "git -C ~/x show $REF"'])
			expect(verdictOf("", gate(check), false).refusals).toEqual([]);
	});

	it("reads a command word it cannot read as no eval, judging the words after it (#6790)", () => {
		expect(
			verdictOf("", gate('$e "git -C ~/x show origin/main:a"'), false).refusals,
		).toEqual([]);
	});

	it("refuses a git -C or --git-dir it cannot place, naming what it read (#5755)", () => {
		for (const [check, dir] of [
			['git -C "$REPO" show origin/main:a', "$REPO"],
			["for d in ~/x; do git -C $d show origin/main:a; done", "$d"],
			["git --git-dir $(echo ~/x)/.git show origin/main:a", "$(…)"],
		]) {
			const { refusals } = verdictOf("", gate(check), false);
			expect(refusals).toHaveLength(1);
			expect(refusals[0]).toContain(`reads an \`origin/\` ref in ${dir}`);
		}
	});

	it("refuses a cd read whose fetch was of another checkout (#5755)", () => {
		expect(
			verdictOf("", gate(`git -C ~/y fetch && ${cdRead}`), false).refusals,
		).toHaveLength(1);
	});
});

describe("a check that tests a release by git ancestry (#6616)", () => {
	it.each([
		"git merge-base --is-ancestor 5f045060d v4.3.1 && echo met || echo unmet",
		"git tag --contains 5f045060d | grep -q . && echo met || echo unmet",
		"git -C ~/workflow-core merge-base --is-ancestor X refs/tags/v4.3.1^{commit} && echo met",
		"git branch -a --contains=X v4.3.1 | grep -q . && echo met",
		'p=$(gh api repos/o/r/contents/.claude/settings.json | jq -r .ref); git merge-base --is-ancestor X "$p" && echo met',
		'git merge-base --is-ancestor X "$(jq -r .ref .claude/settings.json)" && echo met',
		"tag=v4.3.1; git merge-base --is-ancestor X $tag && echo met",
		"bash -c 'git merge-base --is-ancestor X v4.3.1' && echo met",
		'sudo eval "git merge-base --is-ancestor X v4.3.1" && echo met',
		"$SUDO git merge-base --is-ancestor X v4.3.1 && echo met",
		"git merge-base --is-ancestor X tags/v4.3.1 && echo met",
		'export pin=$(jq -r .ref .claude/settings.json); git merge-base --is-ancestor X "$pin" && echo met',
		"readonly T=v4.3.1; git merge-base --is-ancestor X $T && echo met",
	])("refuses `%s`, naming release-contains.js", (check) => {
		const { refusals } = verdictOf("", gate(`\`${check}\``), false);
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain("tests a release by git ancestry");
		expect(refusals[0]).toContain(
			"release-contains.js <sha> --pinned-by <owner/repo>",
		);
	});

	it("names the git command it read", () => {
		const { refusals } = verdictOf(
			"",
			gate("`git log -1 && git merge-base --is-ancestor X v4.3.1`"),
			false,
		);
		expect(refusals[0]).toContain("(`git merge-base --is-ancestor X v4.3.1`)");
	});

	it.each([
		'git merge-base --is-ancestor X origin/main && echo "met: on main" || echo "unmet: not on main"',
		"node scripts/release-contains.js 5f045060d --pinned-by o/r",
		'p=$(jq -r .ref .claude/settings.json); echo "unmet: pin $p"',
		'(echo .claude/settings.json); x=$(echo a); git merge-base --is-ancestor HEAD "$x" && echo met',
		"git log -1 v4.3.1 && echo met",
		"git merge-base X v4.3.1 && echo met",
		'pin=$(jq -r .ref .claude/settings.json); pin=origin/main; git merge-base --is-ancestor X "$pin" && echo met',
	])("passes `%s`", (check) => {
		expect(verdictOf("", gate(`\`${check}\``), false).refusals).toEqual([]);
	});

	it("points an adopter's check at the workflow-core issue that ships the commit", () => {
		const { refusals } = inAdopter(() =>
			verdictOf(
				"",
				gate("`git tag --contains X | grep -q . && echo met`"),
				false,
			),
		);
		expect(refusals[0]).toContain(
			"a gate on the workflow-core issue that ships the commit, whose check is `node scripts/release-contains.js <sha> --pinned-by <owner/repo>`",
		);
	});
});

describe("a check reading Actions runs with no repo (#7851)", () => {
	let root: string;
	const hostWith = (config: object) => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "gate-split-"));
		fs.mkdirSync(path.join(root, ".git"));
		fs.mkdirSync(path.join(root, ".claude"));
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify(config),
		);
		vi.stubEnv("CLAUDE_PROJECT_DIR", root);
	};
	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(root, { recursive: true, force: true });
	});

	it.each([
		"gh run list -w ci.yml --json headSha | grep -q abc && echo met || echo unmet",
		'n=$(gh workflow view ci.yml | wc -l); echo "$n of 3"',
		"timeout 30 gh run list && echo met",
		"bash -c 'gh run list --limit 5' && echo met",
	])("refuses `%s` where the tracker sits apart, naming -R", (check) => {
		hostWith({ tracker: "o/tracker", codeRepo: "o/code" });
		const { refusals } = verdictOf("", gate(`\`${check}\``), false);
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain("reads o/tracker's Actions runs");
		expect(refusals[0]).toContain("Add `-R o/code`");
	});

	it.each([
		"gh run list -R o/code --limit 5 && echo met",
		"gh run list --repo=o/code && echo met",
		"GH_REPO=o/code gh run list && echo met",
		"export GH_REPO=o/code; gh run list && echo met",
		"env GH_REPO=o/code gh run list && echo met",
		"GH_REPO=o/code; export GH_REPO; gh run list && echo met",
		"declare -x GH_REPO=o/code; gh run list && echo met",
		"echo gh run list && echo met",
		"grep -c gh run && echo met",
		"gh issue view 7 --json state | grep -q CLOSED && echo met || echo unmet",
		"gh api repos/o/code/actions/runs && echo met",
	])("passes `%s`", (check) => {
		hostWith({ tracker: "o/tracker", codeRepo: "o/code" });
		expect(verdictOf("", gate(`\`${check}\``), false).refusals).toEqual([]);
	});

	it("refuses a bare GH_REPO assignment, which gh never sees", () => {
		hostWith({ tracker: "o/tracker", codeRepo: "o/code" });
		const { refusals } = verdictOf(
			"",
			gate("`GH_REPO=o/code; gh run list && echo met`"),
			false,
		);
		expect(refusals).toHaveLength(1);
	});

	it("passes it where the code repo is the tracker", () => {
		hostWith({ tracker: "o/code", codeRepo: "o/code" });
		expect(
			verdictOf("", gate("`gh run list && echo met`"), false).refusals,
		).toEqual([]);
	});
});

describe("a check the write does not add", () => {
	it("leaves an unchanged gate line and a gate with no check alone", () => {
		const held = gate("true");
		expect(verdictOf(held, `${held}more prose\n`)).toEqual({
			refusals: [],
			warnings: [],
		});
		expect(
			verdictOf("", "**Gated on:** it lands — abandon if: it is dropped\n"),
		).toEqual({ refusals: [], warnings: [] });
	});
});

describe("a count gate projected from its reading history (#5861)", () => {
	const repo = readHostTracker(hostRoot()) ?? "";
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-projection-"));
		vi.stubEnv("WFC_GATE_HISTORY", path.join(dir, "h.jsonl"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const seed = (days: number, reading: string, issue: number | null = 1) =>
		expect(
			recordReading({
				repo,
				issue,
				command: COMMAND,
				reading,
				at: NOW - days * DAY_MS,
			}),
		).toBeNull();
	const body = (basis: string) =>
		`**Gated on:** 15 commits — check: \`${COMMAND}\` — abandon if: it is dropped\n**Gate basis:** ${basis}\n`;
	const judge = (basis: string, run = true, issue: number | undefined = 1) =>
		addedCheckVerdict("", body(basis), {
			run,
			issue,
			now: NOW,
			timeoutMs: TIMEOUT_MS,
		});

	it("refuses a 7-day history the rate cannot carry to the floor, naming the date and the reachable floor", () => {
		seed(8, "0 of 15 commits");
		const { refusals } = judge("15 commits, #5687");
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain("1 of 15 commits");
		expect(refusals[0]).toContain("14 remaining are met on 2027-03-20");
		expect(refusals[0]).toContain("#5687 Q1");
		expect(refusals[0]).toContain("it reaches 1 within 7 days");
		expect(refusals[0]).toContain("§Gating an issue");
	});

	it("passes the same history where the basis cites the founder round that set the longer wait (#8040)", () => {
		seed(8, "0 of 15 commits");
		expect(judge("15 commits, longer wait set by #4925 Q2").refusals).toEqual(
			[],
		);
	});

	it("refuses the same history where the basis cites a round only as its window's warrant (#8040)", () => {
		seed(8, "0 of 15 commits");
		expect(
			judge("15 commits is #1556 Q4 (A)'s about 15").refusals,
		).toHaveLength(1);
	});

	it("refuses a basis citing the round its own refusal names as the bound", () => {
		seed(8, "0 of 15 commits");
		const printed = judge("15 commits, #5687", false).refusals[0]?.match(
			/#\d+ Q\d+/,
		)?.[0];
		expect(printed).toBeDefined();
		expect(
			judge(`15 commits, longer wait past ${printed}`, false).refusals,
		).toHaveLength(1);
	});

	it("prints a bound cite that an adopter's gate still reads as the bound", () => {
		seed(8, "0 of 15 commits");
		const shipped = qualifyProse(judge("15 commits, #5687", false).refusals[0]);
		const cite = shipped.match(/[\w-]+#\d+ Q\d+/)?.[0];
		expect(cite).toBe("workflow-core#5687 Q1");
		const rows = readHistory({ repo, issue: 1, command: COMMAND });
		const adopter = {
			basis: `longer wait past ${cite}`,
			repo: "o/adopter",
			now: NOW,
		};
		expect(judgeBound(rows, [{ a: 1, b: 15 }], adopter).verdict).toBe(
			"unreachable",
		);
	});

	it("refuses a stated expected time past the bound under 7 days of history", () => {
		const { refusals } = judge(
			"baseline 1/1; pass = 15 commits in n = 15 commits (about 33 days at 0.5 commits a day); fail never",
		);
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain("expects 33 days");
	});

	it("warns where there is no history and no stated time", () => {
		const { refusals, warnings } = judge("15 commits, #5687");
		expect(refusals).toEqual([]);
		expect(warnings.join(" ")).toContain(
			"the daily stale-ticket run projects it once it has a day of readings",
		);
	});

	it("passes a met count", () => {
		const met = 'echo "15 of 15 commits"';
		seed(8, "0 of 15 commits");
		expect(
			addedCheckVerdict(
				"",
				`**Gated on:** 15 commits — check: \`${met}\` — abandon if: it is dropped\n**Gate basis:** 15 commits, #5687\n`,
				{ run: true, issue: 1, now: NOW, timeoutMs: TIMEOUT_MS },
			).refusals,
		).toEqual([]);
	});

	it("refuses from the command's history alone on the run: false path, adding no row", () => {
		seed(9, "0 of 15 commits", null);
		seed(1, "1 of 15 commits", 4);
		const { refusals } = judge("15 commits, #5687", false, undefined);
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain("1 of 15");
		expect(readHistory({ repo, command: COMMAND })).toHaveLength(2);
	});

	it("judges an issue with no rows of its own on its command's history, before adding its own reading", () => {
		seed(9, "0 of 15 commits", 5);
		const { refusals } = judge("15 commits, #5687", true, 2);
		expect(refusals).toHaveLength(1);
		expect(readHistory({ repo, issue: 2 })).toHaveLength(1);
	});

	it("warns, never throws, where the history cannot be read", () => {
		fs.mkdirSync(path.join(dir, "h.jsonl"));
		const { refusals, warnings } = judge("15 commits, #5687");
		expect(refusals).toEqual([]);
		expect(warnings.join(" ")).toContain("The gate history could not be read");
	});

	it("warns where its own reading cannot be added to the history, still judging the gate", () => {
		seed(8, "0 of 15 commits");
		fs.chmodSync(path.join(dir, "h.jsonl"), 0o444);
		const { refusals, warnings } = judge("15 commits, #5687");
		expect(refusals).toHaveLength(1);
		expect(warnings.join(" ")).toContain(
			"was not added to the gate history (EACCES",
		);
	});

	it("adds its own run's reading to the issue's history", () => {
		judge("15 commits, #5687");
		expect(readHistory({ repo, issue: 1 })).toHaveLength(1);
	});
});

describe("a reading's verdict (#5924)", () => {
	it("reads a met line beside a count below its threshold as unmet", () => {
		const reading = [
			"met: lucmoseley/mantahostels pins v3.2.4, read from GitHub now, which carries 6da0d8f1",
			"2 of 7 UTC days closed since mantahostels pinned v3.2.2 (c350d2e14, 2026-11-25 20:21 UTC)",
		].join("\n");
		expect(parseVerdict(reading)).toBe("unmet");
	});

	it("reads a met line beside a reached count as met", () => {
		expect(parseVerdict("met: pins v3.2.4\n7 of 7 UTC days closed")).toBe(
			"met",
		);
	});
});

describe("a zero count whose window has not opened (#8750)", () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-unopened-"));
		vi.stubEnv("WFC_GATE_HISTORY", path.join(dir, "h.jsonl"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const counting = (reading: string, dates: string) =>
		`echo "${reading}" # ${dates}`;
	const judge = (command: string, basis = "31 days, #5687") =>
		addedCheckVerdict(
			"",
			`${gate(`\`${command}\``)}**Gate basis:** ${basis}\n`,
			{ run: true, issue: 1, now: NOW, timeoutMs: TIMEOUT_MS },
		).refusals;
	const unopened = counting("0 of 31", "2027-01-19 2027-02-18");

	it("refuses it, naming the command, reading, opening date and the unmet form", () => {
		const refusals = judge(unopened);
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toContain(unopened);
		expect(refusals[0]).toContain("reads `0 of 31`");
		expect(refusals[0]).toContain("until 2027-01-19");
		expect(refusals[0]).toContain("`unmet: <event> not yet`");
		expect(refusals[0]).toContain("`<a> of <b>`");
		expect(refusals[0]).toContain("§Gating an issue");
	});

	it("takes the earliest date, and refuses it 8 days ahead", () => {
		expect(judge(counting("0 of 31", "2027-02-18 2026-12-06"))[0]).toContain(
			"until 2026-12-06",
		);
	});

	it("is not lifted by a founder-round citation", () => {
		expect(
			judge(unopened, "31 days, longer wait set by #4925 Q2"),
		).toHaveLength(1);
	});

	it("still refuses a pass clause past the bound beside it", () => {
		const refusals = judge(unopened, "pass = 31 of 31, about 82 days");
		expect(refusals).toHaveLength(2);
		expect(refusals.join("\n")).toContain("82 days");
	});

	it.each([
		[
			"the unmet form",
			counting("unmet: day one not yet", "2027-01-19 2027-02-18"),
		],
		["a date 7 days ahead", counting("0 of 31", "2026-12-05")],
		[
			"an open window ending later",
			counting("0 of 31", "2026-11-01 2027-02-18"),
		],
		["an event reading", counting("0 of 1", "2027-01-19")],
		["a non-zero count", counting("3 of 31", "2027-01-19")],
		["a command naming no date", 'echo "0 of 31"'],
		[
			"a command whose only date is impossible",
			counting("0 of 31", "2027-02-31"),
		],
	])("passes %s", (_, command) => {
		expect(judge(command)).toEqual([]);
	});
});
