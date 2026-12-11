// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decide } from "./anthropic-report.js";
import { buildHostPorts } from "./anthropic-report-host.js";
import { freshSandbox } from "./arbiter-testkit.ts";
import { denyOf } from "./decision-testkit.ts";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { buildToolCall, runCore, splitCheckout } from "./guard-core-testkit.ts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { readRuleText } from "./rule-text.js";
import { resolveScriptPaths } from "./script-path.js";

const RULE = readRuleText("anthropic-report");

let dir: string;
let shared: string;
let faults: string[];

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "anthropic-report-"));
	shared = path.join(dir, "shared");
	fs.mkdirSync(shared);
	faults = [];
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const { GH_REPO: _, ...ENV } = process.env;

const run = (
	command: string,
	cwd: string,
	vars: Record<string, string> = {},
	ruleText: (id: string) => string = readRuleText,
) =>
	decide(
		command,
		fakeKitContext({
			cwd,
			fallbackCwd: cwd,
			vars: { ...ENV, ...vars },
			isDir: (p: string) =>
				fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
			log: (what: string) => faults.push(what),
			ruleText,
			corePaths: resolveScriptPaths,
			remotes: buildHostPorts().remotes,
		}),
	);

const verdict = (
	command: string,
	cwd = shared,
	vars: Record<string, string> = {},
) => (run(command, cwd, vars) ? "deny" : "allow");

const readDenyReason = (command: string, cwd = shared) => {
	const deny = denyOf(run(command, cwd));
	if (deny === undefined) throw new Error(`expected a deny for: ${command}`);
	return deny;
};

const emptyRepo = defineTemplate(emptyRepoTemplate);

const clone = (url: string) => {
	const at = emptyRepo.instantiate(path.join(dir, "clone"));
	spawnSync("git", ["-C", at, "remote", "add", "upstream", url]);
	return at;
};

describe("a write it refuses", () => {
	it.each([
		'gh issue create --repo anthropics/claude-code --title "A bug" --body "x"',
		'gh issue create --repo anthropics/claude-code --title "A bug" --body "x" --label takes:triage',
		'gh api repos/anthropics/claude-code/issues -f title="A bug" -f "labels[]=takes:triage"',
		'gh issue create -R github.com/anthropics/claude-code --title "A bug" --body "x"',
		'gh issue create --repo https://github.com/Anthropics/claude-code/ --title "A bug" --body "x"',
		'gh issue create --repo git@github.com:anthropics/claude-code.git --title "A bug" --body "x"',
		'gh api repos/anthropics/claude-code/issues -f title="A bug" -F body=@report.md',
		'gh api --method POST /repos/anthropics/claude-code/issues -f title="A bug" -f body=x',
		'gh issue comment 5 --repo anthropics/claude-code --body "x"',
		'gh issue comment https://github.com/anthropics/claude-code/issues/12 --body "x"',
		'gh pr create -R anthropics/claude-code --title "x" --body "y"',
		'gh pr create -Ranthropics/claude-code --title "x" --body "y"',
		'gh pr comment https://github.com/anthropics/claude-code/pull/7 -b "x"',
		"gh issue edit 5 --repo=anthropics/claude-code --add-label bug",
		'gh api repos/anthropics/claude-code/issues/5/comments -f body="x"',
		'gh api -X PATCH repos/anthropics/claude-code/issues/5 -f body="x"',
		"gh api https://api.github.com/repos/anthropics/claude-code/issues/5/comments -f body=x",
		'gh api graphql -f query="mutation { addComment(input:{subjectId:$id, body:\\"y\\"}) { clientMutationId } }" -f id=X -f repo=anthropics/claude-code',
		'gh api graphql -f query="mutation { createDiscussion(input:{repositoryId:\\"R\\"}) { clientMutationId } }" -f owner=anthropics',
		'timeout 30 gh issue comment 3 --repo anthropics/claude-code --body "y"',
		'GH_REPO=anthropics/claude-code gh issue create --title "x" --body "y"',
		'GH_REPO=anthropics/claude-code gh --repo= issue create --title "x" --body "y"',
		'GH_REPO=anthropics/claude-code gh issue comment 5 --repo= --body "y"',
		'GH_REPO=anthropics/claude-code gh issue comment 5 -R "" --body "y"',
		'env GH_REPO=anthropics/claude-code gh issue create --title "x" --body "y"',
		'GH_REPO=anthropics/claude-code gh api repos/{owner}/{repo}/issues -f title="x"',
		'export GH_REPO=anthropics/claude-code && gh issue create --title "x" --body "y"',
		'export GH_REPO=anthropics/claude-code; gh issue create --title "x" --body "y"',
		'flock /l -c "export GH_REPO=anthropics/claude-code; gh issue create --title x --body y"',
		'flock /l -c "GH_REPO=anthropics/claude-code gh issue create --title x --body y"',
		'flock /l -c "export GH_REPO=anthropics/claude-code; export GH_REPO; gh issue create --title x --body y"',
		'flock /l -c "GH_REPO=anthropics/claude-code; export GH_REPO; gh issue create --title x --body y"',
		"GH_REPO=anthropics/claude-code; gh issue create --title x",
		'gh -R anthropics/claude-code issue create --title "x" --body "y"',
		'gh --repo=anthropics/claude-code pr create --title "x" --body "y"',
		'gh "--repo=anthropics/claude-code" issue create --title "x" --body "y"',
		'gh "-Ranthropics/claude-code" issue comment 5 --body "x"',
		'gh \\-Ranthropics/claude-code issue comment 5 --body "x"',
		'gh -R someone/tool issue create --repo anthropics/claude-code --title "x" --body "y"',
	])("refuses it, printing the rule: %s", (call) => {
		const reason = readDenyReason(call);
		expect(reason).toContain("This writes to an Anthropic repo");
		expect(reason).toContain(RULE);
		expect(faults).toEqual([]);
	});

	it("names the repo it read, and the command as a human reads it", () => {
		expect(
			readDenyReason(
				'gh pr create -R anthropics/claude-code --title "x" --body "y"',
			),
		).toBe(
			`This writes to an Anthropic repo (anthropics/claude-code): gh pr create -R anthropics/claude-code --title "…" --body "…"\n\n${RULE}`,
		);
	});

	it("echoes a held command substitution as one, never as a quoted string (#6496)", () => {
		expect(
			readDenyReason(
				"g$(true)h -R anthropics/claude-code issue create -t x -b y",
			),
		).toBe(
			`This writes to an Anthropic repo (anthropics/claude-code): g$(…)h -R anthropics/claude-code issue create -t x -b y\n\n${RULE}`,
		);
		expect(
			readDenyReason(
				"g`true`h -R anthropics/claude-code issue create -t x -b y",
			),
		).toContain("): g`…`h -R anthropics/claude-code issue create");
	});

	it("names the repo a URL or a GraphQL call spells, lowercased", () => {
		expect(
			readDenyReason(
				'gh issue comment https://github.com/Anthropics/Claude-Code/issues/12 --body "x"',
			),
		).toContain("(anthropics/claude-code)");
		expect(
			readDenyReason(
				'gh api graphql -f query="mutation { addComment(input:{subjectId:$id}) { clientMutationId } }" -f repo=Anthropics/Claude-Code',
			),
		).toContain("(anthropics/claude-code)");
	});

	it("still refuses, naming the fragment, where the rule store cannot give it", () => {
		const d = run(
			"gh issue comment 5 --repo anthropics/claude-code",
			shared,
			{},
			() => {
				throw new Error("no store");
			},
		);
		expect(denyOf(d)).toContain(
			"the rule could not be read from docs/agents/rules/anthropic-report.txt",
		);
	});

	it("refuses an unknown issue subcommand, a verb gh may add later", () => {
		expect(verdict("gh issue frobnicate 5 --repo anthropics/claude-code")).toBe(
			"deny",
		);
	});

	it("refuses a gh api call whose method it cannot read", () => {
		expect(
			verdict('gh api -X "$M" repos/anthropics/claude-code/issues/5'),
		).toBe("deny");
	});

	it("refuses a GH_REPO carried in the environment", () => {
		expect(
			verdict('gh issue create --title "x" --body "y"', shared, {
				GH_REPO: "anthropics/claude-code",
			}),
		).toBe("deny");
	});

	it("refuses on the first segment that writes, past a read", () => {
		expect(
			verdict(
				"gh issue view 5 --repo anthropics/claude-code && gh issue comment 5 --repo anthropics/claude-code",
			),
		).toBe("deny");
	});
});

describe("a write naming no repo, run inside a clone", () => {
	it("refuses it where any remote is an Anthropic repo", () => {
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(verdict('gh issue create --title "x" --body "y"', at)).toBe("deny");
		expect(verdict('gh api repos/{owner}/{repo}/issues -f title="x"', at)).toBe(
			"deny",
		);
		expect(readDenyReason('gh pr create --title "x" --body "y"', at)).toContain(
			"(anthropics/claude-code)",
		);
	});

	it.each([
		"unset GH_REPO; gh issue create --title x",
		'GH_REPO="$X"; gh issue create --title x',
		"export GH_REPO=me/x; unset GH_REPO; gh issue create --title x",
	])("refuses it where GH_REPO is unset or unreadable: %s", (call) => {
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(verdict(call, at)).toBe("deny");
	});

	it("refuses it where GH_REPO is assigned but never exported (#7355)", () => {
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(
			readDenyReason("GH_REPO=me/x; gh issue create --title x", at),
		).toContain("(anthropics/claude-code)");
	});

	it("refuses it where GH_REPO's export is taken back by declare +x (#7355)", () => {
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(
			verdict(
				"export GH_REPO=me/x; declare +x GH_REPO; gh issue create --title x",
				at,
			),
		).toBe("deny");
	});

	it.each([
		"if false; then export GH_REPO=me/x; fi; gh issue create --title x",
		"false && export GH_REPO=me/x; gh issue create --title x",
		"if false; then export GH_REPO=me/x; fi; bash -c 'gh issue create --title x'",
		"GH_REPO=me/x; false && export GH_REPO; gh issue create --title x",
		"false && export GH_REPO=me/x; GH_REPO=me/x; gh issue create --title x",
		"true || export GH_REPO; GH_REPO=me/x; gh issue create --title x",
		"false && export GH_REPO; GH_REPO=me/x; bash -c 'gh issue create --title x'",
		'[ -n "$Y" ] && export GH_REPO; GH_REPO=me/x; gh issue create --title x',
		"eval 'false && export GH_REPO=me/x'; GH_REPO=me/x; gh issue create --title x",
		"export GH_REPO=me/x; eval 'export -n GH_REPO'; gh issue create --title x",
	])(
		"refuses it where GH_REPO's export may not have run (#7523): %s",
		(call) => {
			const at = clone("https://github.com/anthropics/claude-code.git");
			expect(readDenyReason(call, at)).toContain("(anthropics/claude-code)");
		},
	);

	it.each([
		"if false; then :; fi; export GH_REPO=me/x; gh issue create --title x",
		"false && export GH_REPO=a/b; export GH_REPO=me/x; gh issue create --title x",
		"false && export GH_REPO; export GH_REPO; GH_REPO=me/x; gh issue create --title x",
		"false && export GH_REPO; set -a; GH_REPO=me/x; gh issue create --title x",
		"eval 'export GH_REPO=me/x'; gh issue create --title x",
		"false && export GH_REPO; eval 'export GH_REPO=me/x'; gh issue create --title x",
		"false && export GH_REPO; GH_REPO=me/x bash -c 'gh issue create --title x'",
	])(
		"lets a GH_REPO exported for sure after a doubted one override the clone (#7523): %s",
		(call) => {
			const at = clone("https://github.com/anthropics/claude-code.git");
			expect(verdict(call, at)).toBe("allow");
		},
	);

	it("lets an exported GH_REPO override the clone (#7355)", () => {
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(verdict("export GH_REPO=me/x; gh issue create --title x", at)).toBe(
			"allow",
		);
		expect(faults).toEqual([]);
	});

	it.each([
		"export GH_REPO=me/x; env -u GH_REPO gh issue create --title x",
		"export GH_REPO=me/x; env --unset=GH_REPO gh issue create --title x",
		"export GH_REPO=me/x; env -i gh issue create --title x",
		"GH_REPO=me/x env -i gh issue create --title x",
		"env GH_REPO=me/x env -u GH_REPO gh issue create --title x",
		"export GH_REPO=me/x; env -u GH_REPO bash -c 'gh issue create --title x'",
	])("refuses it where an env wrapper clears GH_REPO (#7525): %s", (call) => {
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(readDenyReason(call, at)).toContain("(anthropics/claude-code)");
	});

	it.each([
		"env -i GH_REPO=me/x gh issue create --title x",
		"export GH_REPO=me/x; env -u OTHER gh issue create --title x",
		"export GH_REPO=me/x; sudo -E gh issue create --title x",
		"export GH_REPO=me/x; sudo --preserve-env=GH_REPO gh issue create --title x",
		"sudo GH_REPO=me/x gh issue create --title x",
	])(
		"lets a GH_REPO the env wrapper leaves set override the clone (#7525): %s",
		(call) => {
			const at = clone("https://github.com/anthropics/claude-code.git");
			expect(verdict(call, at)).toBe("allow");
			expect(faults).toEqual([]);
		},
	);

	it.each([
		'export GH_REPO=anthropics/claude-code; env -u "$X" gh issue create --title x',
		"export GH_REPO=anthropics/claude-code; sudo gh issue create --title x",
	])(
		"still reads the shell's GH_REPO past a clear that may not reach it (#7525): %s",
		(call) => {
			expect(readDenyReason(call)).toContain("(anthropics/claude-code)");
		},
	);

	it.each([
		'export GH_REPO=me/x; env -u "$X" gh issue create --title x',
		"export GH_REPO=me/x; sudo gh issue create --title x",
	])(
		"checks the clone past a clear that may reach GH_REPO (#7525): %s",
		(call) => {
			const at = clone("https://github.com/anthropics/claude-code.git");
			expect(readDenyReason(call, at)).toContain("(anthropics/claude-code)");
		},
	);

	it("follows a cd into the clone", () => {
		const at = clone("git@github.com:anthropics/claude-code.git");
		expect(verdict(`cd ${at} && gh issue comment 5 --body "x"`)).toBe("deny");
	});

	it("lets a named repo override the clone, as gh does", () => {
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(
			verdict('gh issue create --repo someone/tool --title "x" --body "y"', at),
		).toBe("allow");
		expect(
			verdict(
				'GH_REPO=someone/tool gh issue create --title "x" --body "y"',
				at,
			),
		).toBe("allow");
	});

	it("allows it in a clone of any other repo", () => {
		const at = clone("https://github.com/someone/tool.git");
		expect(verdict('gh issue create --title "x" --body "y"', at)).toBe("allow");
		expect(faults).toEqual([]);
	});
});

describe("a write naming no repo, from a directory a wrapper moves it to (#5067)", () => {
	const movedVerdict = (command: string) =>
		decide(
			command,
			fakeKitContext({
				cwd: "/srv/tool",
				vars: ENV,
				log: (what: string) => faults.push(what),
				remotes: (cwd: string) =>
					cwd === "/srv/cc"
						? "upstream\thttps://github.com/anthropics/claude-code.git (push)\n"
						: "origin\thttps://github.com/someone/tool.git (push)\n",
			}),
		)
			? "deny"
			: "allow";

	it.each([
		'cd /srv/cc && gh issue create --title "x" --body "y"',
		'env -C /srv/cc gh issue create --title "x" --body "y"',
		'sudo -D /srv/cc gh issue create --title "x" --body "y"',
		`flock /tmp/l -c 'cd /srv/cc && gh issue create --title "x" --body "y"'`,
		`flock /tmp/l -c 'cd /srv/cc; gh issue create --title "x" --body "y"'`,
		`flock /tmp/l -c 'cd /srv/cc; cd /srv/other; gh issue create --title "x"'`,
		`flock /tmp/l -c 'cd "$D" || cd /srv/cc; gh issue create --title "x"'`,
	])("refuses %s, from the clone its wrapper moves it to", (command) => {
		expect(movedVerdict(command)).toBe("deny");
	});

	it.each([
		'env -C "$D" gh issue create -t x; gh issue create --repo anthropics/claude-code -t y',
		`flock /tmp/l -c 'cd "$D"; gh issue create -t x'; gh issue create -R anthropics/claude-code -t y`,
	])(
		"still refuses a later write naming an Anthropic repo, past one from a directory it cannot name: %s",
		(command) => {
			expect(movedVerdict(command)).toBe("deny");
		},
	);

	it.each([
		'eval "cd /srv/cc; gh issue create $y"',
		"eval 'cd /srv/cc; gh issue create $y'",
		'eval "d=/srv/cc; cd \\$d; gh issue create $y"',
		'eval "cd $y; cd /srv/cc; gh issue create -t x"',
		'eval cd /srv/cc ";" gh issue create $y',
		'eval "cd /srv/cc; $y issue create -t x"',
		'D="/srv/cc; gh"; eval "cd $D issue create $y"',
	])(
		"refuses %s, an eval that moves into the clone beside an outer name it cannot settle (#6998)",
		(command) => {
			expect(movedVerdict(command)).toBe("deny");
			expect(faults).toEqual([]);
		},
	);

	it("allows eval text that moves to another repo's clone before an outer name it cannot settle (#6998)", () => {
		expect(movedVerdict('eval "cd /srv/other; gh issue create $y"')).toBe(
			"allow",
		);
		expect(faults).toEqual([]);
	});

	it("fails open, recorded, on eval text whose cd reads a name its own prefix assigns, as bash expands it before the assignment (#6998)", () => {
		expect(movedVerdict('D=/srv/cc eval "cd $D; gh issue create $y"')).toBe(
			"allow",
		);
		expect(faults).toEqual([
			"could not tell which directory a gh write runs in — its clone's remotes unchecked for an Anthropic repo",
		]);
	});

	it("allows it where every directory it may stand in is another repo's clone", () => {
		expect(movedVerdict('gh issue create --title "x" --body "y"')).toBe(
			"allow",
		);
		expect(movedVerdict('env -C /srv/other gh issue create --title "x"')).toBe(
			"allow",
		);
		expect(faults).toEqual([]);
	});

	it("fails open, recorded, on a move to a directory it cannot read", () => {
		expect(movedVerdict('env -C "$D" gh issue create --title "x"')).toBe(
			"allow",
		);
		expect(faults).toEqual([
			"could not tell which directory a gh write runs in — its clone's remotes unchecked for an Anthropic repo",
		]);
	});
});

describe("what it lets through", () => {
	it.each([
		"gh issue view 5 --repo anthropics/claude-code",
		"gh issue list -R anthropics/claude-code --search compaction",
		"gh pr view https://github.com/anthropics/claude-code/pull/7",
		"gh pr diff 7 --repo anthropics/claude-code",
		"gh api repos/anthropics/claude-code/issues/5",
		"gh api --method GET repos/anthropics/claude-code/issues -f state=closed",
		'gh api graphql -f query="query { repository(owner:\\"anthropics\\", name:\\"claude-code\\") { id } }"',
		'gh issue create --repo someone/tool --title "x" --body "y"',
		'gh -R someone/tool issue create --title "x" --body "y"',
		'gh -R anthropics/claude-code issue create --repo someone/tool --title "x" --body "y"',
		'gh issue create --repo anthropics-fan/tool --title "x" --body "y"',
		'gh issue create --repo ghe.example.com/anthropics/tool --title "x" --body "y"',
		'gh api repos/someone/tool/issues -f title="x"',
		'gh issue comment 5 --body "https://github.com/anthropics/claude-code/issues/12"',
		'gh issue comment 5 --body "see https://github.com/anthropics/claude-code/issues/12"',
		'gh api graphql -f query="mutation { addComment(input:{subjectId:\\"X\\", body:\\"y\\"}) { clientMutationId } }"',
		'echo "gh issue create --repo anthropics/claude-code"',
		"gh issue create --repo anthropics/claude-code --help",
		"gh release create v1 --repo anthropics/claude-code",
	])("lets it through: %s", (call) => {
		expect(verdict(call)).toBe("allow");
		expect(faults).toEqual([]);
	});
});

describe("a repo it cannot read", () => {
	it("fails open, recorded, on an exported GH_REPO it cannot resolve", () => {
		expect(
			verdict('export GH_REPO="$X" && gh issue create --title "x" --body "y"'),
		).toBe("allow");
		expect(faults).toEqual([
			"could not read GH_REPO on a gh write — allowed unchecked for an Anthropic repo",
		]);
	});

	it("fails open, recorded, on a GH_REPO it carries but cannot read", () => {
		expect(
			verdict('GH_REPO="$(pick)" gh issue create --title "x" --body "y"'),
		).toBe("allow");
		expect(faults).toEqual([
			"could not read GH_REPO on a gh write — allowed unchecked for an Anthropic repo",
		]);
	});

	it("fails open, recorded, on a GraphQL query read from a file", () => {
		expect(
			verdict(
				"gh api graphql -F repo=anthropics/claude-code -f query=@q.graphql",
			),
		).toBe("allow");
		expect(faults).toEqual([
			"a gh api graphql call naming anthropics carries a query the guard cannot read — allowed unchecked",
		]);
	});

	it("fails open, recorded, on an unresolvable --repo", () => {
		expect(verdict('gh issue create --repo "$R" --title "x" --body "y"')).toBe(
			"allow",
		);
		expect(faults).toEqual([
			"could not read the --repo of a gh issue create — allowed unchecked for an Anthropic repo",
		]);
	});

	it("fails open, recorded, on a gh api endpoint it cannot read", () => {
		expect(verdict('gh api -X POST "$EP" -f body=x')).toBe("allow");
		expect(faults).toEqual([
			"could not read a gh api endpoint — allowed unchecked for an Anthropic repo",
		]);
	});

	it("fails open, recorded, where it cannot tell which directory the write runs in, and judges the clone where it can", () => {
		expect(
			verdict(`cd "$(mktemp -d)" && gh issue create --title "x" --body "y"`),
		).toBe("allow");
		expect(faults).toEqual([
			"could not tell which directory a gh write runs in — its clone's remotes unchecked for an Anthropic repo",
		]);
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(
			verdict(`cd "${at}" && gh issue create --title "x" --body "y"`),
		).toBe("deny");
	});
});

describe("a write naming no repo, from a session in its own worktree (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	it("refuses it on a remote the main checkout added", () => {
		spawnSync("git", [
			"-C",
			at.main,
			"remote",
			"add",
			"upstream",
			"https://github.com/anthropics/claude-code.git",
		]);
		const out = runCore(
			"guard-anthropic-report",
			buildToolCall("Bash", {
				command: 'gh issue create --title "x" --body "y"',
			}),
			{ root: at.main, worktree: at.worktree },
		).output;
		expect(out?.permissionDecision).toBe("deny");
	});
});

describe("a -c script's argument the session environment may run (#7054)", () => {
	const held =
		'bash -c true x "a\ngh issue create --repo anthropics/claude-code --title t"';

	it.each([
		[{ BASH_ENV: "./s.sh" }, "deny"],
		[{}, "allow"],
	])(
		"denies the held gh write where the session's vars carry BASH_ENV and allows it where they do not, %o",
		(vars, decision) => {
			expect(ENV.BASH_ENV).toBeUndefined();
			expect(verdict(held, shared, vars)).toBe(decision);
		},
	);
});

describe("a repo the caller's shell state supplies (#7345, #7346)", () => {
	it.each([
		"export GH_REPO=me/x; GH_REPO=anthropics/claude-code; gh issue create --title x",
		"export R=anthropics/claude-code; bash -c 'gh issue create --repo \"$R\" --title t'",
		"export R=anthropics/claude-code; bash -c 'bash -c \"gh issue create --repo \\$R --title t\"'",
		"export R=anthropics/claude-code; bash -c 'eval \"gh issue create --repo \\$R\"'",
		"export GH_REPO=me/x; bash -c 'GH_REPO=anthropics/claude-code; gh issue create --title t'",
	])("refuses it: %s", (call) => {
		expect(readDenyReason(call)).toContain("(anthropics/claude-code)");
		expect(faults).toEqual([]);
	});

	it.each([
		"export GH_REPO=anthropics/claude-code; GH_REPO=me/x; gh issue create --title x",
		"export R=me/x; bash -c 'gh issue create --repo \"$R\" --title t'",
	])("lets it through: %s", (call) => {
		expect(verdict(call)).toBe("allow");
		expect(faults).toEqual([]);
	});

	it.each([
		'GH_REPO="$X"; export GH_REPO; gh issue create --title x',
		"export GH_REPO=anthropics/claude-code; unset GH_REPO; gh issue create --title x",
	])("fails open, recorded, on a GH_REPO it cannot read: %s", (call) => {
		expect(verdict(call)).toBe("allow");
		expect(faults).toEqual([
			"could not read GH_REPO on a gh write — allowed unchecked for an Anthropic repo",
		]);
	});
});
