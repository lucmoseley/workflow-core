// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { failOpenLogPath, readFailOpenRecords } from "./guard-log-fixture.ts";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import {
	buildBashPayload,
	dispatchCoreOutput,
	guardDirs,
} from "./lib/pretool-guard-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";
import { dollarBrace } from "./lib/sh-quote.mts";

const CORE = "guard-anthropic-report";

let dir: string;
let config: string;

beforeEach(() => {
	({ dir, config } = guardDirs("anthropic-report-entry-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const emptyRepo = defineTemplate(emptyRepoTemplate);

const NO_GH_REPO = { GH_REPO: undefined };

const emission = (
	command: string,
	{ cwd = dir, env = {} }: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) =>
	dispatchCoreOutput(
		CORE,
		{ ...buildBashPayload(command, "s1"), cwd },
		{ project: dir, config, cwd: dir, env: { ...NO_GH_REPO, ...env } },
	);

const clone = (url: string) => {
	const at = emptyRepo.instantiate(path.join(dir, "clone"));
	spawnSync("git", ["-C", at, "remote", "add", "upstream", url]);
	return at;
};

describe("each exit", () => {
	it("refuses as permissionDecision JSON on exit 0, splicing the stored rule", () => {
		const out = emission(
			'gh pr create -R anthropics/claude-code --title "x" --body "y"',
		);
		expect(out.hookEventName).toBe("PreToolUse");
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toBe(
			`This writes to an Anthropic repo (anthropics/claude-code): gh pr create -R anthropics/claude-code --title "…" --body "…"\n\n${readRuleText("anthropic-report")}`,
		);
		expect(readFailOpenRecords(config, dir)).toEqual([]);
	});

	it("still refuses, naming the fragment, where the rule store cannot give it", () => {
		const out = emission("gh issue comment 5 --repo anthropics/claude-code", {
			env: { WFC_RULES_DIR: fs.mkdtempSync(path.join(dir, "store-")) },
		});
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			"docs/agents/rules/anthropic-report.txt",
		);
	});

	it("says nothing, and records nothing, about a command it judged and passed", () => {
		expect(emission("git status")).toBeNull();
		expect(
			emission("gh issue view 5 --repo anthropics/claude-code"),
		).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});

	it("fails open on a repo it cannot read, one record naming itself in three tab-separated fields", () => {
		expect(
			emission('gh issue create --repo "$R" --title "x" --body "y"'),
		).toBeNull();
		expect(readFailOpenRecords(config, dir)).toEqual([
			[
				expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
				CORE,
				"could not read the --repo of a gh issue create — allowed unchecked for an Anthropic repo",
			],
		]);
	});
});

describe("a command word typed quoted, past the dispatcher's gate (#5976)", () => {
	it.each([
		'"gh" -R anthropics/claude-code issue create',
		'g"h" -R anthropics/claude-code issue create',
		"$'gh' -R anthropics/claude-code issue create",
	])("refuses %s", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("still passes a read", () => {
		expect(
			emission('"gh" issue view 5 --repo anthropics/claude-code'),
		).toBeNull();
	});
});

describe("a command word built by parameter expansion (#5979)", () => {
	it.each([
		`g${dollarBrace("x")}h -R anthropics/claude-code issue create`,
		"gh$IFS-R anthropics/claude-code issue create",
		"$X gh -R anthropics/claude-code issue create",
	])("refuses %s", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("still passes a read", () => {
		expect(
			emission(
				`g${dollarBrace("x")}h issue view 5 --repo anthropics/claude-code`,
			),
		).toBeNull();
	});
});

describe("a command word an assigned name, default or substitution builds (#5980)", () => {
	it.each([
		`x=g; ${dollarBrace("x")}h -R anthropics/claude-code issue create`,
		"x=gh; $x -R anthropics/claude-code issue create",
		`${dollarBrace("x:-gh")} -R anthropics/claude-code issue create`,
		`g${dollarBrace(`x:-${dollarBrace("y")}`)}h -R anthropics/claude-code issue create`,
		`g${dollarBrace('x-"}"')}h -R anthropics/claude-code issue create`,
		"g$(true)h -R anthropics/claude-code issue create",
		"g`true`h -R anthropics/claude-code issue create",
		'g"$(true)"h -R anthropics/claude-code issue create',
		"g$(a)$(b)h -R anthropics/claude-code issue create",
	])("refuses %s", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("refuses a glued word whose tail follows a lifted quoted substitution, #6162", () => {
		expect(
			emission(
				'g$(true)h -R anthropics/claude-code issue create --title "$(echo x)"',
			).permissionDecision,
		).toBe("deny");
	});

	it("refuses an assigned word naming the repo in another case", () => {
		expect(
			emission("x=gh; $x -R Anthropics/claude-code issue create")
				.permissionDecision,
		).toBe("deny");
	});

	it("refuses an assigned word whose repo an assigned name builds, #6827", () => {
		expect(
			emission(
				`x=gh; a=anthro; $x -R ${dollarBrace("a")}pics/claude-code issue create`,
			).permissionDecision,
		).toBe("deny");
	});

	it("logs an assigned word whose repo a substitution builds as allowed unchecked", () => {
		expect(
			emission("x=gh; $x -R $(cat f)pics/claude-code issue create"),
		).toBeNull();
		expect(readFailOpenRecords(config, dir).map((r) => r[2])).toEqual([
			"could not read the --repo of a gh issue create — allowed unchecked for an Anthropic repo",
		]);
	});

	it("refuses an assigned word whose repo is GH_REPO in the hook's environment", () => {
		expect(
			emission("x=gh; $x issue create", {
				env: { GH_REPO: "anthropics/claude-code" },
			}).permissionDecision,
		).toBe("deny");
	});

	it("still passes a read, and a word that settles as some other command", () => {
		expect(
			emission("g$(true)h issue view 5 --repo anthropics/claude-code"),
		).toBeNull();
		expect(
			emission("x=vi; $x -R anthropics/claude-code issue create"),
		).toBeNull();
	});
});

describe("a command word holding an expansion the reader cannot settle, read as gh (#5981)", () => {
	it.each([
		"$(echo gh) -R anthropics/claude-code issue create",
		"`echo gh` -R anthropics/claude-code issue create",
		`x=g; ${dollarBrace("x")}$(true)h -R anthropics/claude-code issue create`,
		`x=gh; ${dollarBrace("x:-vi")} -R anthropics/claude-code issue create`,
		`x=h; g${dollarBrace("y:-$x")} -R anthropics/claude-code issue create`,
		`x=gh; ${dollarBrace("x:0:2")} -R anthropics/claude-code issue create`,
		"x=$(echo gh); $x -R anthropics/claude-code issue create",
		"declare x=gh; $x -R anthropics/claude-code issue create",
		"echo gh; $_ -R anthropics/claude-code issue create",
		`g${"${a:-".repeat(9)}${"}".repeat(9)}h -R anthropics/claude-code issue create`,
	])("refuses %s", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("refuses a name unset in the hook's environment, which the shell's may set", () => {
		expect(
			emission("$EDITOR -R anthropics/claude-code issue create", {
				env: { EDITOR: undefined },
			}).permissionDecision,
		).toBe("deny");
	});

	it("refuses a brace expansion that spells gh and its group", () => {
		expect(
			emission("{gh,issue} -R anthropics/claude-code create")
				.permissionDecision,
		).toBe("deny");
	});

	it("still passes a read, another repo, a quoted brace and a brace that spells no gh call", () => {
		expect(
			emission("$(echo gh) issue view 5 -R anthropics/claude-code"),
		).toBeNull();
		expect(emission("$(echo gh) -R o/r issue create")).toBeNull();
		expect(
			emission('"{gh,issue}" -R anthropics/claude-code create'),
		).toBeNull();
		expect(
			emission("g{h,x} -R anthropics/claude-code issue create"),
		).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});
});

describe("an unsettled command word that splits into gh and its group (#6006)", () => {
	const Presumed =
		"could not read whether an unsettled word supplies a gh group or subcommand — allowed unchecked for anthropics/claude-code";

	it.each([
		"$(echo gh issue) -R anthropics/claude-code create",
		"$(echo gh api) -X POST repos/anthropics/claude-code/issues",
		'x="gh issue"; $x -R anthropics/claude-code create',
		'IFS=,; x="gh,issue"; $x create -R anthropics/claude-code',
		"{gh,{issue,create}} -R anthropics/claude-code",
		"{{gh,issue},create} -R anthropics/claude-code",
	])("refuses %s", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it.each([
		"$(echo gh issue create) -R anthropics/claude-code",
		"$(echo gh pr comment) 5 --repo anthropics/claude-code -b x",
		"$(echo gh issue create -R) anthropics/claude-code",
		"$(echo gh api -X POST) repos/anthropics/claude-code/issues",
		"$(which grep) -R anthropics/claude-code .",
		"$(which xdg-open) https://github.com/anthropics/claude-code/issues/5",
	])(
		"logs %s, whose output may hold the write, as allowed unchecked",
		(command) => {
			expect(emission(command)).toBeNull();
			expect(readFailOpenRecords(config, dir).map((r) => r[2])).toEqual([
				Presumed,
			]);
		},
	);

	it.each([
		"$(echo gh issue) create",
		"$(echo gh issue create) --title x --body y",
		"$(echo gh pr create) --fill",
	])(
		"logs %s as allowed unchecked where only the clone names an Anthropic repo",
		(command) => {
			const at = clone("https://github.com/anthropics/claude-code.git");
			expect(emission(command, { cwd: at })).toBeNull();
			expect(readFailOpenRecords(config, dir).map((r) => r[2])).toEqual([
				Presumed,
			]);
		},
	);

	it("passes an ordinary command run in an Anthropic clone silent", () => {
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(emission("$(which python) script.py", { cwd: at })).toBeNull();
		expect(emission("$(which python) -m pytest", { cwd: at })).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});

	it("still passes a presumed read, another repo, a quoted blank-holding value and one that splits into another command", () => {
		expect(
			emission("$(echo gh issue) view 5 -R anthropics/claude-code"),
		).toBeNull();
		expect(emission("$(echo gh issue) -R o/r create")).toBeNull();
		expect(
			emission('x="gh issue"; "$x" -R anthropics/claude-code create'),
		).toBeNull();
		expect(
			emission('x="foo bar"; $x issue create -R anthropics/claude-code'),
		).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});
});

describe("an unsettled or splitting word after a literal gh (#6032)", () => {
	it.each([
		'x="issue create"; gh $x -R anthropics/claude-code',
		"gh {issue,create} -R anthropics/claude-code",
		"gh $(echo issue) -R anthropics/claude-code create",
		'eval "$(echo gh issue) create -R anthropics/claude-code"',
		'eval "gh issue create -R anthropics/claude-code"',
		"x=create; gh issue $x -R anthropics/claude-code",
		'c="gh issue create -R anthropics/claude-code"; eval "$c"',
		'eval -- "gh issue create -R anthropics/claude-code"',
	])("refuses %s", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it.each([
		"c='a;gh issue create -R anthropics/claude-code'; eval $c",
		`x='$y'; y="gh issue create -R anthropics/claude-code"; eval $x`,
	])(
		'refuses %s, eval text held in a value that holds shell syntax, as it refuses eval "$c" (#6852)',
		(command) => {
			expect(emission(command).permissionDecision).toBe("deny");
		},
	);

	it.each([
		"gh $(echo issue create) -R anthropics/claude-code",
		"gh issue $(echo create) -R anthropics/claude-code",
		"GH_REPO=anthropics/claude-code gh $(echo issue create)",
		"export GH_REPO=anthropics/claude-code; gh issue $(echo create)",
	])(
		"logs %s, whose output may hold the write, as allowed unchecked",
		(command) => {
			expect(emission(command)).toBeNull();
			expect(readFailOpenRecords(config, dir).map((r) => r[2])).toEqual([
				"could not read whether an unsettled word supplies a gh group or subcommand — allowed unchecked for anthropics/claude-code",
			]);
		},
	);

	it("still passes a read, a presumed read and another repo", () => {
		expect(emission("gh issue view 5 -R anthropics/claude-code")).toBeNull();
		expect(
			emission("gh $(echo issue) view 5 -R anthropics/claude-code"),
		).toBeNull();
		expect(emission("gh $(echo issue) -R o/r create")).toBeNull();
		expect(emission("gh issue $(echo create) -R o/r")).toBeNull();
		expect(
			emission('eval "gh issue view 5 -R anthropics/claude-code"'),
		).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});

	it("passes a command word it cannot read as no eval, since reading every one as eval would judge every command under a fallback (#6790)", () => {
		expect(
			emission('$e "gh issue create -R anthropics/claude-code"'),
		).toBeNull();
	});
});

describe("a write inside a sh -c or bash -c string (#6047)", () => {
	it.each([
		'sh -c "gh -R anthropics/claude-code issue create"',
		'bash -c "gh issue create -R anthropics/claude-code"',
		"bash -o pipefail -ec 'cd /tmp && gh issue create -R anthropics/claude-code' argv0",
		'timeout 5 sh -c "true; gh pr comment 5 -b x -R anthropics/claude-code"',
		'sh -c "$(echo gh issue) create -R anthropics/claude-code"',
		'sh -s -c "gh -R anthropics/claude-code issue create"',
	])("refuses %s", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("passes a read, a script file and another repo's write silent", () => {
		expect(
			emission('sh -c "gh issue view 5 -R anthropics/claude-code"'),
		).toBeNull();
		expect(emission("bash gh-issue-create.sh")).toBeNull();
		expect(emission('bash -c "gh issue create -R o/r"')).toBeNull();
	});
});

describe("a write in a heredoc or here-string a shell reads as its script (#6528)", () => {
	it.each([
		"bash <<'EOF2'\ngh -R anthropics/claude-code issue create -t x -b y\nEOF2",
		"sh <<EOF\necho start\ngh issue create -R anthropics/claude-code\nEOF",
		"bash <<<'gh -R anthropics/claude-code issue create -t x -b y'",
		"sudo -u x bash -s arg <<'EOF'\ngh pr comment 5 -b x -R anthropics/claude-code\nEOF",
		"bash 3<<'A' <<'B'\nx\nA\ngh issue create -R anthropics/claude-code\nB",
	])("refuses %s", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("passes a body no shell reads as its script silent", () => {
		expect(
			emission("cat <<'EOF'\ngh issue create -R anthropics/claude-code\nEOF"),
		).toBeNull();
		expect(
			emission(
				"bash script.sh <<'EOF'\ngh issue create -R anthropics/claude-code\nEOF",
			),
		).toBeNull();
		expect(
			emission(
				"bash <<'A' 3<<'B'\ntrue\nA\ngh issue create -R anthropics/claude-code\nB",
			),
		).toBeNull();
		expect(emission("bash <<<'gh issue create -R o/r'")).toBeNull();
	});
});

describe("a write in a stdin script a shell inside another shell's script reads (#6565)", () => {
	const G = "gh issue create -R anthropics/claude-code";
	it.each([
		`bash <<OUT\nbash <<IN\n${G}\nIN\nOUT`,
		`bash <<OUT\nbash <<<'${G}'\nOUT`,
		`bash <<<"bash <<<'${G}'"`,
		`bash -c "bash <<<'${G}'"`,
		`bash -c "echo; bash <<<'${G}'"`,
	])("refuses %j, judging the innermost shell's script", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("passes a nested body no shell reads as its script silent", () => {
		expect(emission(`bash <<OUT\ncat <<IN\n${G}\nIN\nOUT`)).toBeNull();
	});
});

describe("a write in a stdin a compound or a called function hands a shell (#6660)", () => {
	const G = "gh issue create -R anthropics/claude-code";
	it.each([
		`{ bash; } <<IN\n${G}\nIN`,
		`f() { bash; }; f <<IN\n${G}\nIN`,
		`function f { bash; }; f <<IN\n${G}\nIN`,
	])("refuses %j", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});
});

describe("a repo flag between the group and its subcommand (#5981)", () => {
	it.each([
		"gh issue -R anthropics/claude-code create",
		"gh pr --repo anthropics/claude-code comment 5 -b x",
		"gh issue --repo=anthropics/claude-code close 5",
	])("refuses %s", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("still passes a read", () => {
		expect(emission("gh issue -R anthropics/claude-code view 5")).toBeNull();
	});
});

describe("each input channel", () => {
	it("reads GH_REPO from the hook's environment", () => {
		expect(
			emission('gh issue create --title "x" --body "y"', {
				env: { GH_REPO: "anthropics/claude-code" },
			}).permissionDecision,
		).toBe("deny");
	});
});

describe("the clone's remotes, read by real git in the payload's cwd", () => {
	it("refuses an unnamed write where a remote is an Anthropic repo", () => {
		const at = clone("https://github.com/anthropics/claude-code.git");
		expect(
			emission('gh issue create --title "x" --body "y"', { cwd: at })
				.permissionDecisionReason,
		).toContain("(anthropics/claude-code)");
	});

	it("allows it in a clone of any other repo, and outside any clone", () => {
		const at = clone("https://github.com/someone/tool.git");
		expect(
			emission('gh issue create --title "x" --body "y"', { cwd: at }),
		).toBeNull();
		expect(emission('gh issue create --title "x" --body "y"')).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});
});
