// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { failOpenLogPath, readFailOpenLog } from "./guard-log-fixture.ts";
import { defineTemplate, mkScratchDir } from "./lib/git-fixture.ts";
import {
	buildBashPayload,
	dispatchCoreOutput,
} from "./lib/pretool-guard-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";

const CORE = "guard-hook-escape";

const mainRepo = defineTemplate((root) => {
	execFileSync("git", ["init", "-q", "-b", "main", "."], { cwd: root });
});

let dir: string;
let config: string;

const emission = (command: string, env: NodeJS.ProcessEnv = {}) =>
	dispatchCoreOutput(CORE, buildBashPayload(command, "test"), {
		project: dir,
		config,
		cwd: dir,
		env,
	});

beforeEach(() => {
	dir = mainRepo.instantiate(mkScratchDir("guard-hook-escape-"));
	config = path.join(dir, "claude-config");
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the core, end to end", () => {
	it("refuses an escape as JSON on exit 0, naming the command and carrying the whole rule", () => {
		const out = emission('WFC_ALLOW_BRANCH="1" git commit -m x -- a');
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toBe(
			`This command sets a git-hook escape: WFC_ALLOW_BRANCH="…" git commit -m x -- a\n\n${readRuleText("hook-escape")}`,
		);
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});

	it("passes a mention in silence, logging nothing", () => {
		expect(emission("grep -n WFC_ALLOW_BRANCH scripts/")).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});

	it("reads the whole multi-line subject quote-aware: a hand-over passes, a later assignment is refused", () => {
		expect(
			emission(
				"gh issue comment 1 --body 'Run this:\nWFC_ALLOW_BRANCH=1 git commit -m x -- a'",
			),
		).toBeNull();
		expect(
			emission("echo 'a\nb'; WFC_ALLOW_BRANCH=1 git commit -m x -- a")
				.permissionDecision,
		).toBe("deny");
	});
});

describe("an escape set behind eval (#6785)", () => {
	it("refuses eval's bare and quoted text alike", () => {
		expect(
			emission("eval WFC_ALLOW_BRANCH=1 git commit -m x").permissionDecision,
		).toBe("deny");
		expect(
			emission("eval 'WFC_ALLOW_BRANCH=1 git commit -m x'").permissionDecision,
		).toBe("deny");
	});

	it("passes an eval it cannot read, recorded as unjudged in the guard log", () => {
		expect(emission('eval "$X"')).toBeNull();
		expect(readFailOpenLog(config, dir)).toContain("went unjudged");
	});

	it("reaches an eval spelled split by quotes, recorded as unjudged (#6789)", () => {
		expect(emission("ev''al \"$X\"")).toBeNull();
		expect(readFailOpenLog(config, dir)).toContain("went unjudged");
	});
});

describe("an escape set by a mapfile -C callback (#7555)", () => {
	it.each([
		'mapfile -C "export WFC_ALLOW_BRANCH=1;:" -c1 <<<a; git commit',
		"readarray -t -C'export WFC_ALLOW_BRANCH=1;:' a <<<a",
		'builtin mapfile -tC "export WFC_ALLOW_BRANCH" a <<<a',
	])("refuses %j's callback as code run in the current shell", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it.each([
		'mapfile -C "$X" a <<<a',
		"mapfile -t -C export -c1 <<<WFC_ALLOW_BRANCH=1; git commit",
		"mapfile -t -C 'declare -x' a < f",
	])(
		"passes %j, whose callback text or input line it cannot read, recorded as unjudged",
		(command) => {
			expect(emission(command)).toBeNull();
			expect(readFailOpenLog(config, dir)).toContain("went unjudged");
		},
	);

	it("passes a -C after the options end, logging nothing", () => {
		expect(
			emission('mapfile -- -C "export WFC_ALLOW_BRANCH=1;:" a'),
		).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});
});

describe("an escape set inside a trap action (#7548)", () => {
	it.each([
		"trap 'WFC_ALLOW_BRANCH=1 git commit' EXIT",
		'trap -- "export WFC_ALLOW_BRANCH=1" DEBUG; git commit',
		"builtin trap 'export WFC_ALLOW_GATE_INPUT_DELETE' INT TERM",
		"trap $n 'WFC_ALLOW_BRANCH=1 git commit' EXIT",
	])("refuses %j's action as code run in the trapping shell", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it.each(['trap "$x" EXIT', "trap 'export $x=1' EXIT; x=WFC_ALLOW_BRANCH"])(
		"passes %j, whose action it cannot read or whose state at its run it cannot know, recorded as unjudged",
		(command) => {
			expect(emission(command)).toBeNull();
			expect(readFailOpenLog(config, dir)).toContain("went unjudged");
		},
	);

	it.each([
		"trap -p 'export WFC_ALLOW_BRANCH=1' EXIT",
		"trap -l",
		"trap EXIT",
		"trap - EXIT",
		"trap '' EXIT",
	])("passes %j, which sets no action, logging nothing", (command) => {
		expect(emission(command)).toBeNull();
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});
});

describe("an escape in a script bash reads from a pipe or /dev/stdin (#7530)", () => {
	it.each([
		"cat <<END | bash\nWFC_ALLOW_BRANCH=1 git commit\nEND",
		"bash /dev/stdin <<END\nWFC_ALLOW_BRANCH=1 git commit\nEND",
	])("refuses %j as it refuses bash <<END", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});
});

describe("an escape bash reads from a command-wrapped cat or into a group (#7639)", () => {
	it.each([
		"command cat <<IN | bash\nWFC_ALLOW_BRANCH=1 git commit\nIN",
		"cat <<IN | (bash)\nWFC_ALLOW_BRANCH=1 git commit\nIN",
		"cat <<IN | { bash; }\nWFC_ALLOW_BRANCH=1 git commit\nIN",
	])("refuses %j as it refuses bash <<END", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("passes the escape builtin cat cannot hand bash", () => {
		expect(
			emission("builtin cat <<IN | bash\nWFC_ALLOW_BRANCH=1 git commit\nIN"),
		).toBeNull();
	});
});

describe("an escape bash reads from a group's cat (#7789)", () => {
	it.each([
		"{ cat <<IN; } | bash\nWFC_ALLOW_BRANCH=1 git commit\nIN",
		"(cat <<IN) | (bash)\nWFC_ALLOW_BRANCH=1 git commit\nIN",
		"{ cat <<<'#'; echo 'WFC_ALLOW_BRANCH=1 git commit'; } | bash",
		"{ echo -n 'WFC_ALLOW_BRANCH=1'; echo ' git commit'; } | bash",
	])("refuses %j as it refuses bash <<END", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});
});

describe("an escape bash reads from a subshell nested in a subshell (#7882)", () => {
	it.each([
		"( (cat <<<'WFC_ALLOW_BRANCH=1 git commit') ) | bash",
		"((cat <<<'WFC_ALLOW_BRANCH=1 git commit') ) | bash",
	])("refuses %j as it refuses bash <<END", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it("passes arithmetic piped to bash, which hands it no script", () => {
		expect(emission("((1 + 1)) | bash")).toBeNull();
	});
});

describe("an escape in a script . or source reads from /dev/stdin (#7640)", () => {
	it.each([
		". /dev/stdin <<<'WFC_ALLOW_BRANCH=1 git commit'",
		"source /dev/stdin <<IN\nWFC_ALLOW_BRANCH=1 git commit\nIN",
	])("refuses %j as it refuses bash /dev/stdin <<END", (command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});

	it.each([
		'. "$F"; git commit WFC_ALLOW_BRANCH=1',
		'. /dev/stdin <<<"$K"; git commit WFC_ALLOW_BRANCH=1',
	])(
		"refuses a keyword-mode escape after unread sourced text: %j",
		(command) => {
			expect(emission(command).permissionDecision).toBe("deny");
		},
	);
});

describe("an escape inside a double-quoted substitution (#6789)", () => {
	it("refuses the substitution's run and passes the plain quoted text", () => {
		expect(
			emission('echo "$(WFC_ALLOW_BRANCH=1 git commit -m x)"')
				.permissionDecision,
		).toBe("deny");
		expect(emission('echo "WFC_ALLOW_BRANCH=1 git commit"')).toBeNull();
	});
});

describe("a refusal whose rule it cannot read still refuses", () => {
	it("refuses with an empty store, names the fragment's file, and records no fail-open", () => {
		const store = fs.mkdtempSync(path.join(dir, "store-"));
		const out = emission("export WFC_ALLOW_BRANCH=1", {
			WFC_RULES_DIR: store,
		});
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			"docs/agents/rules/hook-escape.txt",
		);
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});

	it("spells the fragment's file at the plugin root in an install", () => {
		const install = path.join(dir, "install");
		const rules = path.join(install, "docs", "agents", "rules");
		fs.mkdirSync(rules, { recursive: true });
		fs.writeFileSync(path.join(rules, "hook-escape.txt"), "x\n");
		const out = emission("export WFC_ALLOW_BRANCH=1", {
			WFC_RULES_DIR: fs.mkdtempSync(path.join(dir, "store-")),
			WFC_SCRIPT_ROOT: install,
		});
		expect(out.permissionDecisionReason).toContain(
			`read from ${rules}/hook-escape.txt.`,
		);
	});
});
