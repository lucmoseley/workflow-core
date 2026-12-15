// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { failOpenLogPath } from "./guard-log-fixture.ts";
import { defineTemplate, mkScratchDir } from "./lib/git-fixture.ts";
import {
	buildBashPayload,
	dispatchCoreOutput,
} from "./lib/pretool-guard-testkit.ts";

const CORE = "guard-chrome-merge";
const LAUNCH =
	"node scripts/claude-child.js chrome --config-dir X --pages 1 --prompt-file f";

const mainRepo = defineTemplate((root) => {
	execFileSync("git", ["init", "-q", "-b", "main", "."], { cwd: root });
});

let dir: string;
let config: string;

const emission = (command: string) =>
	dispatchCoreOutput(CORE, buildBashPayload(command, "test"), {
		project: dir,
		config,
		cwd: dir,
	});

beforeEach(() => {
	dir = mainRepo.instantiate(mkScratchDir("guard-chrome-merge-"));
	config = path.join(dir, "claude-config");
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a launch with stderr merged", () => {
	it("is refused, naming the command and saying to read stdout alone", () => {
		const out = emission(`${LAUNCH} 2>&1`);
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toBe(
			`This launches a Chrome child with its stderr merged into stdout: ${LAUNCH} 2>&1\n\nRead the launcher's stdout alone: it is exactly one JSON line on every end path, and its \`claude-child:\` notes are mirrored inside that line under \`notes\`, so stderr need not be merged (#5381). Merged, the notes reach the JSON reader as extra lines and the parse fails. Run it again without the \`2>&1\`, \`&>\` or \`|&\`.`,
		);
		expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
	});

	it.each([
		["&>", `${LAUNCH} &>out.json`],
		["&>>", `${LAUNCH} &>>out.json`],
		["|&", `${LAUNCH} |& cat`],
		[
			"2>&1 into a python3 -c reader",
			`${LAUNCH} 2>&1 | python3 -c 'import json,sys; print(json.load(sys.stdin))'`,
		],
		["|& into a python3 -c reader", `${LAUNCH} |& python3 -c 'import json'`],
		["behind a wrapper", `timeout 900 ${LAUNCH} 2>&1`],
		[
			"from a subshell holding a case arm (#6386)",
			`( case x in x) ${LAUNCH};; esac ) 2>&1`,
		],
		[
			"from a function body merged at its call (#6385)",
			`function f { ${LAUNCH}; } 2>&1; f`,
		],
		[
			"from a brace group after a function definition (#6385)",
			`function g { :; }; { ${LAUNCH}; } 2>&1`,
		],
		[
			"by absolute path",
			"node /home/u/repo/scripts/claude-child.js chrome --pages 1 2>&1",
		],
		[
			"by the plugin path",
			`node "\${CLAUDE_PLUGIN_ROOT}"/../scripts/claude-child.js chrome --pages 1 2>&1`,
		],
		["2>&1 on an enclosing group", `{ ${LAUNCH}; } 2>&1 | jq .`],
		["&> on an enclosing if", `if true; then ${LAUNCH}; fi &> out`],
		["|& after an enclosing loop", `while true; do ${LAUNCH}; done |& cat`],
		["2>&1 on an enclosing subshell", `( ${LAUNCH} ) 2>&1 | jq .`],
		["|& after an enclosing subshell", `( ${LAUNCH} ) |& cat`],
		["|& after an array prefix (#6787)", `a=(1) ${LAUNCH} |& cat`],
		["|& after a substitution prefix (#6787)", `x=$(y) ${LAUNCH} |& cat`],
		["on the outer of two groups", `{ { ${LAUNCH}; } > out; } 2>&1`],
		[
			"2>&1 on a call to a function NAME (#6409)",
			`function f { ${LAUNCH}; }; f 2>&1`,
		],
		["|& after a call to a NAME() (#6409)", `f() { ${LAUNCH}; }; f |& jq .`],
		["&> on a call to a subshell body (#6409)", `f() ( ${LAUNCH} ); f &> out`],
		[
			"2>&1 on a call on the next line (#6409)",
			`function f { ${LAUNCH}; }\nf 2>&1`,
		],
		[
			"2>&1 on a group around a call (#6409)",
			`f() { ${LAUNCH}; }; { f; } 2>&1`,
		],
		[
			"2>&1 on a call to a function calling it (#6409)",
			`f() { ${LAUNCH}; }; g() { f; }; g 2>&1`,
		],
		[
			"2>&1 on a call inside a function's body (#6409)",
			`f() { ${LAUNCH}; }; g() { f 2>&1; }; g`,
		],
		["2>&1 inside a bash -c script (#7780)", `bash -c '${LAUNCH} 2>&1'`],
		["2>&1 inside an eval (#7780)", `eval '${LAUNCH} 2>&1'`],
		["2>&1 inside a here-string script (#7780)", `bash <<< '${LAUNCH} 2>&1'`],
		["2>&1 inside a heredoc script (#7780)", `bash <<'E'\n${LAUNCH} 2>&1\nE`],
		["|& inside a bash -c script (#7780)", `bash -c '${LAUNCH} |& cat'`],
		["2>&1 on the bash -c (#7780)", `bash -c '${LAUNCH}' 2>&1`],
		["2>&1 on the eval (#7780)", `eval '${LAUNCH}' 2>&1`],
		["2>&1 on the here-string's bash (#7780)", `bash <<< '${LAUNCH}' 2>&1`],
		["|& after the eval (#7780)", `eval '${LAUNCH}' |& cat`],
		["2>&1 on a group around the eval (#7780)", `{ eval '${LAUNCH}'; } 2>&1`],
		[
			"2>&1 on a call to a function running the eval (#7780)",
			`f() { eval '${LAUNCH}'; }; f 2>&1`,
		],
		[
			"2>&1 on a bash -c around an eval (#7780)",
			`bash -c "eval '${LAUNCH}'" 2>&1`,
		],
		[
			"2>&1 on a call inside a bash -c script (#7780)",
			`bash -c 'f() { ${LAUNCH}; }; f 2>&1'`,
		],
		[
			"2>&1 inside an eval on a call to a function defined before it (#7858)",
			`f() { ${LAUNCH}; }; eval 'f 2>&1'`,
		],
		[
			"2>&1 on an eval calling a function defined before it (#7858)",
			`f() { ${LAUNCH}; }; eval 'f' 2>&1`,
		],
		[
			"2>&1 inside an eval on a call before it redefines the function (#7858)",
			`f() { ${LAUNCH}; }; eval 'f 2>&1; f() { :; }'`,
		],
		[
			"2>&1 in a trap action on a call to a function defined before it (#7858)",
			`f() { ${LAUNCH}; }; trap 'f 2>&1' INT`,
		],
		[
			"2>&1 in an alias body on a call to a function defined before it (#7858)",
			`f() { ${LAUNCH}; }; alias a='f 2>&1'; a`,
		],
		[
			"2>&1 on a call to a function an eval defined (#7858)",
			`eval 'f() { ${LAUNCH}; }'; f 2>&1`,
		],
	])("is refused: %s", (_label, command) => {
		expect(emission(command).permissionDecision).toBe("deny");
	});
});

describe("what passes", () => {
	it.each([
		["the launch alone", LAUNCH],
		["stderr discarded", `${LAUNCH} 2>/dev/null`],
		["stdout piped alone", `${LAUNCH} | python3 -c 'import json'`],
		["chrome-close", "node scripts/claude-child.js chrome-close --sweep 2>&1"],
		["another mode", "node scripts/claude-child.js usage --seat a 2>&1"],
		["a merge in an earlier segment", `ls 2>&1; ${LAUNCH}`],
		["a |& in a later segment", `${LAUNCH}; ls |& cat`],
		["a mention", `echo ${LAUNCH} |& cat`],
		["stdout alone off an enclosing group", `{ ${LAUNCH}; } > out`],
		["a merge on an earlier group", `{ ls; } 2>&1; ${LAUNCH}`],
		["a merge on a later group", `${LAUNCH}; { ls; } 2>&1`],
		[
			"a merge on a subshell after one holding the launch's case arm (#6386)",
			`( case x in x) ${LAUNCH};; esac ); ( ls ) 2>&1`,
		],
		["a merge on a substitution's holder", `x=$( ${LAUNCH} ) 2>&1`],
		["a merge on an array assignment", `a=( $(${LAUNCH}) ) 2>&1`],
		["stdout alone off a call (#6409)", `function f { ${LAUNCH}; }; f > out`],
		["a merge on another call (#6409)", `function f { ${LAUNCH}; }; g 2>&1`],
		[
			"a merge on a call before the definition (#6409)",
			`f 2>&1; f() { ${LAUNCH}; }`,
		],
		[
			"a merge on a call to a quiet function (#6409)",
			`f() { ls; }; f 2>&1; ${LAUNCH}`,
		],
		[
			"a merge on a call to a quiet redefinition (#6409)",
			`f() { ${LAUNCH}; }; f() { ls; }; f 2>&1`,
		],
		["a bash -c script alone (#7780)", `bash -c '${LAUNCH}'`],
		["a here-string script alone (#7780)", `bash <<< '${LAUNCH}'`],
		["a merge on an earlier bash -c (#7780)", `bash -c 'ls' 2>&1; ${LAUNCH}`],
		[
			"a merge in a bash -c script before the launch (#7780)",
			`bash -c 'ls 2>&1; ${LAUNCH}'`,
		],
		["a merge on a later eval (#7780)", `eval '${LAUNCH}'; eval 'ls' 2>&1`],
		[
			"a merge in a bash -c script on a call to a function defined outside it (#7858)",
			`f() { ${LAUNCH}; }; bash -c 'f 2>&1'`,
		],
		[
			"a merge in an eval inside a bash -c script on a function defined outside it (#7858)",
			`f() { ${LAUNCH}; }; bash -c 'eval "f 2>&1"'`,
		],
		[
			"a merge in an eval inside a stdin-fed shell on a function defined outside it (#7858)",
			`f() { ${LAUNCH}; }; echo 'eval "f 2>&1"' | bash`,
		],
		[
			"a merge on a function that evals a call to itself (#7858)",
			`f() { eval f; }; f 2>&1; ${LAUNCH}`,
		],
		[
			"a merge on a call to a function an eval in a subshell defined (#7858)",
			`( eval 'f() { ${LAUNCH}; }' ); f 2>&1`,
		],
	])("passes %s", (_label, command) => {
		expect(emission(command)).toBeNull();
	});
});

describe("a call to a launching function with stderr merged", () => {
	it("is refused, naming the function and the call (#6409)", () => {
		expect(
			emission(`f() { ${LAUNCH}; }; f 2>&1`).permissionDecisionReason,
		).toMatch(
			/^This calls `f`, a function that launches a Chrome child, with its stderr merged into stdout: f 2>&1\n\nRead the launcher's stdout alone/,
		);
	});

	it("passes a call whose replay spends the step budget, logging it unjudged (#6409)", () => {
		const body = Array.from({ length: 700 }, () => "g").join("; ");
		expect(
			emission(`g() { :; }; h() { ${body}; }; h; f() { ${LAUNCH}; }; f 2>&1`),
		).toBeNull();
		expect(fs.readFileSync(failOpenLogPath(config, dir), "utf8")).toContain(
			"past the replay budget",
		);
	});
});

describe("a launch inside a nested script with stderr merged (#7780)", () => {
	it("is refused, naming the opener whose stderr is merged", () => {
		expect(emission(`eval '${LAUNCH}' 2>&1`).permissionDecisionReason).toMatch(
			/^This runs a script that launches a Chrome child, with its stderr merged into stdout: eval .* 2>&1\n\nRead the launcher's stdout alone/,
		);
	});

	it("is refused, naming the launch merged inside its script", () => {
		expect(
			emission(`bash <<< '${LAUNCH} 2>&1'`).permissionDecisionReason,
		).toMatch(
			/^This launches a Chrome child with its stderr merged into stdout: node scripts\/claude-child\.js chrome .* 2>&1\n\n/,
		);
	});
});
