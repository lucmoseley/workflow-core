// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { defineTemplate } from "./git-fixture.ts";
import {
	buildToolCall,
	runCore,
	splitCheckout,
	writeHostConfig,
} from "./guard-core-testkit.ts";
import { buildFallbackShapes } from "./parse-fallback-testkit.ts";
import { dollarBrace } from "./sh-quote.mts";
import { PARENT_WAIT } from "./wait-text.js";

let dir: string;

const run = (command: string, background?: boolean) =>
	runCore(
		"guard-suite-background",
		{
			session_id: "test",
			hook_event_name: "PreToolUse",
			tool_name: "Bash",
			tool_input:
				background === undefined
					? { command }
					: { command, run_in_background: background },
		},
		{ root: dir },
	).output;

const DEFAULTED = dollarBrace("y:-$(a)");

const FIX_OPENER =
	/^Run instead, in the foreground with the Bash tool's `timeout: (15000|600000)`: /;

const SNAPSHOT_OPENER =
	"Run instead, in the foreground with the Bash tool's `timeout: 15000`: ";
const HELD_OPENER =
	"Run instead, in the foreground with the Bash tool's `timeout: 600000`: ";

const expectFixFirst = (command: string, reason: string) => {
	const fix = reissueIn(cutFixLine(reason));
	expect(fix, `fix for: ${command}`).toMatch(
		/npm|run-vitest\.js|pytest|node --test/,
	);
	const words = command.split(/\s+/);
	let at = 0;
	for (const word of fix.split(/\s+/).filter((w) => w && w !== ";")) {
		at = words.indexOf(word, at) + 1;
		expect(at, `${word} in ${command}`).toBeGreaterThan(0);
	}
	expect(fix, `fix for: ${command}`).not.toMatch(
		/(^|[\s;|&(/])(nohup|setsid|disown)(\s|$)/,
	);
	expect(
		fix.replace(/&&|&>|\|&|>&|<&/g, ""),
		`fix for: ${command}`,
	).not.toContain("&");
};

const verdict = (command: string, background?: boolean) => {
	const out = run(command, background);
	if (out?.permissionDecision === "deny") {
		expectFixFirst(command, out.permissionDecisionReason ?? "");
		return "deny";
	}
	expect(out).toBeNull();
	return "allow";
};

const readDenyReason = (command: string) => {
	const reason = run(command)?.permissionDecisionReason;
	if (!reason) throw new Error(`no deny reason for: ${command}`);
	return reason;
};

const readLoggedDeny = (command: string) => {
	const { output, logs } = runCore(
		"guard-suite-background",
		buildToolCall("Bash", { command }),
		{ root: dir },
	);
	expect(output?.permissionDecision, command).toBe("deny");
	return { reason: output?.permissionDecisionReason ?? "", logs };
};

const cutFixLine = (reason: string) => reason.split("\nThis suite is ")[0];

const heredocWrite = (body: string) =>
	["cat > /tmp/x.sh <<'EOF'", body, "EOF"].join("\n");

const expectedFix = (opener: string, fix: string) =>
	/[\r\n]/.test(fix.trimEnd()) || fix.includes("\\\n")
		? `${opener.trimEnd()}\n\`\`\`\n${fix}\n\`\`\``
		: `${opener}${fix}`;

const FENCED_FIX = new RegExp(
	`${FIX_OPENER.source.replace(/: $/, ":")}\\n(?<fence>\`{3,})\\n(?<body>[\\s\\S]*)\\n\\k<fence>$`,
);

const reissueIn = (text: string) => {
	const fenced = FENCED_FIX.exec(text)?.groups?.body;
	if (fenced !== undefined) return fenced;
	if (!FIX_OPENER.test(text)) throw new Error(`no re-issue opener in: ${text}`);
	return text.replace(FIX_OPENER, "");
};

const readFix = (command: string) =>
	reissueIn(cutFixLine(readDenyReason(command)));

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "suite-background-"));
	const wrapped = "node scripts/run-vitest.js";
	fs.writeFileSync(
		path.join(dir, "package.json"),
		JSON.stringify({ scripts: { test: wrapped, "test:changed": wrapped } }),
	);
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("lib/suite-background.js", () => {
	it("denies a suite detached by any of the four spellings", () => {
		for (const command of [
			"npm run test &",
			"nohup npm run test",
			"setsid npm run test",
			"npm run test & disown",
			"nohup scripts/bg-run.sh run suite2 npm run test >/dev/null 2>&1 &",
			"npm run test:changed &",
			"node scripts/run-vitest.js --queue &",
		])
			expect(verdict(command), command).toBe("deny");
	});

	it("denies a detached suite even when run_in_background is set", () => {
		expect(verdict("npm run test &", true)).toBe("deny");
		expect(verdict("nohup npm run test", true)).toBe("deny");
	});

	it("allows a plain foreground suite", () => {
		for (const command of [
			"npm test",
			"npm run test",
			"npm run test:changed",
			"npm run test -- --queue",
			"node scripts/run-vitest.js",
		])
			expect(verdict(command), command).toBe("allow");
	});

	it("allows an undetached suite that is a registered background job", () => {
		expect(verdict("npm run test", true)).toBe("allow");
		expect(verdict("scripts/bg-run.sh run s1 npm run test", true)).toBe(
			"allow",
		);
	});

	it("sees through a detacher's path, an env prefix and bg-run.sh", () => {
		for (const command of [
			"/usr/bin/nohup npm run test",
			"nohup env npm run test",
			"nohup env NODE_OPTIONS=--max-old-space-size=2048 npm run test",
			"nohup scripts/bg-run.sh run s2 npm run test",
		])
			expect(verdict(command), command).toBe("deny");
	});

	it("strips every wrapper before looking for the command word", () => {
		for (const command of [
			"env -u FOO npm run test &",
			"env -C /tmp npm run test &",
			"env --unset FOO npm run test &",
			"env -uFOO npm run test &",
			"env --unset=FOO npm run test &",
			"timeout 900 npm run test &",
			"timeout -k 30 900 npm run test &",
			"timeout --signal TERM 900 npm run test &",
			"time npm run test &",
			"command npm run test &",
			"stdbuf -oL npm run test &",
			"nohup timeout 900 env -u FOO npm run test",
			"sudo npm run test &",
			"sudo -u root npm run test &",
			"nice npm run test &",
			"nice -n 5 npm run test &",
			"nice -5 npm run test &",
			"ionice -c2 npm run test &",
			"ionice -c 2 -n 0 npm run test &",
			"xargs npm run test &",
			"xargs -n 1 npm run test &",
			"xargs -I {} npm run test &",
			"nice ionice -c 2 npm run test &",
			"stdbuf -o L npm run test &",
			"stdbuf -i 0 -e L npm run test &",
			"env -S 'npm run test' &",
			"env --split-string 'npm run test' &",
			"env --split-string='npm run test' &",
			"xargs --eof npm run test &",
			"xargs --replace npm run test &",
			"sudo -h npm run test &",
			"sudo -D /tmp npm run test &",
			"sudo --user root npm run test &",
			"sudo --close-from 3 npm run test &",
		])
			expect(verdict(command), command).toBe("deny");
	});

	it("denies the escape a wrapper drops before npm runs, where `sudo -E` keeps it (#6854)", () => {
		for (const command of [
			"WFC_SUITE_DETACH=1 sudo npm run test &",
			"WFC_SUITE_DETACH=1 env -i npm run test &",
		])
			expect(verdict(command), command).toBe("deny");
	});

	it("honours the escape carried through a wrapper", () => {
		for (const command of [
			"env WFC_SUITE_DETACH=1 npm run test &",
			"nohup env WFC_SUITE_DETACH=1 npm run test",
			"env WFC_SUITE_DETACH=1 -u FOO npm run test &",
			"WFC_SUITE_DETACH=1 WFC_SUITE_TIMEOUT=1 timeout 900 npm run test &",
			"WFC_SUITE_DETACH=1 stdbuf -oL npm run test &",
			"WFC_SUITE_DETACH=1 time npm run test &",
			"WFC_SUITE_DETACH=1 command npm run test &",
			"WFC_SUITE_DETACH=1 setsid npm run test",
			"WFC_SUITE_DETACH=1 scripts/bg-run.sh run s3 npm run test &",
			"env WFC_SUITE_DETACH=1 scripts/bg-run.sh run s4 npm run test &",
			"sudo WFC_SUITE_DETACH=1 npm run test &",
			"WFC_SUITE_DETACH=1 sudo -E npm run test &",
			"WFC_SUITE_DETACH=1 nice -n 5 npm run test &",
			"WFC_SUITE_DETACH=1 ionice -c 2 npm run test &",
			"WFC_SUITE_DETACH=1 xargs -n 1 npm run test &",
			"WFC_SUITE_DETACH=1 stdbuf -o L npm run test &",
			"WFC_SUITE_DETACH=1 stdbuf -i 0 -e L npm run test &",
			"env WFC_SUITE_DETACH=1 stdbuf -o L npm run test &",
			"WFC_SUITE_DETACH=1 env -S 'npm run test' &",
			"WFC_SUITE_DETACH=1 env --split-string 'npm run test' &",
			"WFC_SUITE_DETACH=1 env --split-string='npm run test' &",
		])
			expect(verdict(command), command).toBe("allow");
	});

	it("reads the detach escape from inside the split string", () => {
		expect(verdict("env -S 'WFC_SUITE_DETACH=1 npm run test' &")).toBe("allow");
		expect(verdict("env -S 'WFC_SUITE_DETACH= npm run test' &")).toBe("deny");
	});

	it("reads an assignment as an escape only after env", () => {
		expect(verdict("nohup FOO=1 npm run test")).toBe("allow");
		expect(verdict("timeout 900 FOO=1 npm run test &")).toBe("allow");
		expect(verdict("nohup WFC_SUITE_DETACH=1 npm run test")).toBe("allow");
		expect(verdict("npm run test -- WFC_SUITE_DETACH=1 &")).toBe("deny");
	});

	it.each(["a=(1 2)nohup npm run test", "a=(1)timeout 5 npm run test"])(
		"allows a wrapper glued to an array's closing ), which bash reads into the assignment: %s (#6822)",
		(command) => {
			expect(verdict(command)).toBe("allow");
		},
	);

	it("allows a wrapper with no command left after it", () => {
		for (const command of ["nohup env -u &", "nohup timeout &", "nohup env &"])
			expect(verdict(command), command).toBe("allow");
	});

	it("covers test:py, the one deviation from the sibling recogniser", () => {
		expect(verdict("npm run test:py &")).toBe("deny");
		expect(verdict("nohup npm test:py")).toBe("deny");
		expect(verdict("npm run test:py")).toBe("allow");
	});

	it("denies a detached pytest, node --test and a quoted npm script", () => {
		for (const command of [
			"pytest &",
			"node --test &",
			"nohup python3 -m pytest",
			`npm run "test" &`,
		])
			expect(verdict(command), command).toBe("deny");
		expect(verdict("pytest")).toBe("allow");
	});

	it("denies a detached suite behind an interpreter flag's separate value (#8440)", () => {
		for (const command of [
			"nohup node --import tsx --test a.test.ts &",
			"python3 -W ignore -m pytest tests/ &",
			"nohup python3 -mpytest tests/",
		])
			expect(run(command)?.permissionDecision, command).toBe("deny");
		expect(verdict("nohup node --import tsx script.js &")).toBe("allow");
	});

	it("does not read a redirection or a pipe as a detachment", () => {
		for (const command of [
			"npm run test 2>&1",
			"npm run test >out.txt 2>&1",
			"npm run test >&2",
			"npm run test &>log",
			"npm run test 2>&1 |& cat",
			"npm run lint && npm run test",
		])
			expect(verdict(command), command).toBe("allow");
	});

	it("matches the three commands as words, not substrings", () => {
		expect(verdict("npm run test -- scripts/nohup-helper.test.ts")).toBe(
			"allow",
		);
		expect(verdict("npm run test -- --grep nohup.json")).toBe("allow");
	});

	it("opens with the command less its detachment, and nothing else changed", () => {
		for (const [command, fix] of [
			["npm run test &", "npm run test"],
			["nohup npm run test", "npm run test"],
			["/usr/bin/nohup npm run test", "npm run test"],
			["a=(1) nohup npm run test", "a=(1) npm run test"],
			["a=(1 2)z nohup npm run test", "a=(1 2)z npm run test"],
			["a=(1) bash -c 'nohup npm run test'", "a=(1) bash -c 'npm run test'"],
			["setsid -f npm run test:py", "npm run test:py"],
			["npm run test & disown", "npm run test"],
			["npm test & disown", "npm test"],
			["npm run test & disown -h %1; echo done", "npm run test ; echo done"],
			[
				"nohup scripts/bg-run.sh run s1 npm run test >/dev/null 2>&1 &",
				"scripts/bg-run.sh run s1 npm run test >/dev/null 2>&1",
			],
			["npm run test 2>&1 | tee log &", "npm run test 2>&1 | tee log"],
			["env -S 'npm run test' &", "env -S 'npm run test'"],
			[
				"npm run test -- scripts/nohup-helper.test.ts &",
				"npm run test -- scripts/nohup-helper.test.ts",
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("refuses the `&` that backgrounds the suite's own list or group, never a sibling's (#6139)", () => {
		for (const command of [
			"sleep 1 & npm run test",
			"sleep 1 & disown; npm run test",
			"npm run test; disown",
		])
			expect(verdict(command), command).toBe("allow");
		for (const [command, fix] of [
			["sleep 1 & npm run test &", "sleep 1 & npm run test"],
			["npm run test && echo ok &", "npm run test && echo ok"],
			["(npm run test) &", "(npm run test)"],
			["(npm run test)& echo x", "(npm run test); echo x"],
			["{ npm run test; } &", "{ npm run test; }"],
			["{ npm run test & }", "{ npm run test ; }"],
			["if true; then npm run test; fi &", "if true; then npm run test; fi"],
			[
				'echo "$(npm run test && echo ok &)"',
				'echo "$(npm run test && echo ok)"',
			],
			["npm run test \\\n&", "npm run test \\\n"],
			["npm run test \\\n&& echo &", "npm run test \\\n&& echo"],
			[
				'echo "$(npm run test -- -t a\\b &)"',
				'echo "$(npm run test -- -t a\\b)"',
			],
			[
				'echo "$(npm run test -- -t $(echo a) x &)"',
				'echo "$(npm run test -- -t $(echo a) x)"',
			],
			[
				'echo "$(npm run test -- -t `echo a` &)"',
				'echo "$(npm run test -- -t `echo a`)"',
			],
			[
				'echo "$(echo $(npm run test &) y)"',
				'echo "$(echo $(npm run test) y)"',
			],
			['"nohup" npm run test', "npm run test"],
			["n\\ohup npm run test", "npm run test"],
			["npm run test & (disown)", "npm run test ; ( :)"],
			["npm run test & { disown; }", "npm run test ; {  :; }"],
		]) {
			expect(readFix(command), command).toBe(fix);
			expect(verdict(fix), fix).toBe("allow");
		}
	});

	it("re-issues an operator inside a parameter expansion as typed (#6172)", () => {
		const fix = `npm run test ${dollarBrace("x//&/y")}`;
		expect(readFix(`${fix} &`)).toBe(fix);
	});

	it("reads a detacher word only where its strip removes it (#5893)", () => {
		for (const command of [
			"echo nohup; npm run test",
			'flock /l -c "echo nohup; npm run test"',
			"npm run test; echo setsid|cat",
			"echo x=nohup; npm run test",
			"npm run test; echo \\&nohup x",
			"npm run test \\&nohup",
			"npm run test; echo \\&disown",
		])
			expect(verdict(command), command).toBe("allow");
		for (const [command, fix] of [
			["nohup>log npm run test", ">log npm run test"],
			["true &&nohup npm run test", "true &&npm run test"],
			["npm run test & disown;", "npm run test"],
			["npm run test & echo disowned", "npm run test ; echo disowned"],
			["./nohup npm run test", "npm run test"],
			["bin/setsid npm run test", "npm run test"],
			["~/bin/nohup npm run test", "npm run test"],
			["$HOME/bin/nohup npm run test", "npm run test"],
			["\\nohup npm run test", "npm run test"],
			["nohup \\\n npm run test", "npm run test"],
			["nohup setsid npm run test", "npm run test"],
			["nohup -p>log npm run test", ">log npm run test"],
		]) {
			const reissue = readFix(command);
			expect(reissue, command).toBe(fix);
			expect(verdict(reissue), reissue).toBe("allow");
		}
	});

	it("strips a detacher word only where it detaches, never an argument spelling it (#5896)", () => {
		for (const command of [
			"npm run test; echo nohup x",
			"npm run test; echo setsid -f x",
			"npm run test; echo a disown b",
			"nohup sleep 1; npm run test",
			"npm run test; echo \x1dnohup x",
			"npm run test; echo \x1ddisown",
		])
			expect(verdict(command), command).toBe("allow");
		for (const [command, fix] of [
			[
				"nohup timeout 590 npm run test; echo nohup timeout 590 npm run test",
				"npm run test; echo nohup timeout 590 npm run test",
			],
			[
				"npm run test & echo disown nohup; disown",
				"npm run test ; echo disown nohup;",
			],
			[
				'flock /l -c "nohup npm run test; echo nohup x"',
				'flock /l -c "npm run test; echo nohup x"',
			],
			[
				'echo "$(nohup npm run test; echo nohup x)"',
				'echo "$(npm run test; echo nohup x)"',
			],
			["> nohup.out nohup npm run test", "> nohup.out npm run test"],
			["2> nohup.log nohup npm run test", "2> nohup.log npm run test"],
			["> nohup nohup npm run test", "> nohup npm run test"],
			["watch nohup npm run test", "watch npm run test"],
			[
				"watch -n 5 setsid npm run test; echo setsid",
				"watch -n 5 npm run test; echo setsid",
			],
			["npm run test & builtin disown", "npm run test"],
			["npm run test & command disown", "npm run test"],
			["npm run test & echo \x1dnohup x", "npm run test ; echo \x1dnohup x"],
		]) {
			const reissue = readFix(command);
			expect(reissue, command).toBe(fix);
		}
	});

	it("reads no detachment inside a quoted string, and re-issues it as typed (#5822)", () => {
		for (const command of [
			"npm run test -- -t 'a & b'",
			"echo 'a & b'; npm run test",
			'echo "a & b"; npm run test',
			"sed -i 's/a \\&\\& b/a/' f.py; npm run test",
			"echo 'run nohup later'; npm run test",
		])
			expect(verdict(command), command).toBe("allow");
		expect(
			readDenyReason("git commit -m 'a & b' && npm run test &").split("\n")[0],
		).toBe(`${SNAPSHOT_OPENER}git commit -m 'a & b' && npm run test`);
	});

	it("reads a detachment in a substitution inside double quotes (#5822)", () => {
		for (const [command, fix] of [
			['echo "$(npm run test &)"', 'echo "$(npm run test)"'],
			['echo "x `npm run test &` y"', 'echo "x `npm run test` y"'],
			[
				'echo "x `npm run test \\"a\\" &` y"',
				'echo "x `npm run test \\"a\\"` y"',
			],
		])
			expect(readDenyReason(command).split("\n")[0], command).toBe(
				expectedFix(SNAPSHOT_OPENER, fix),
			);
	});

	it("reads the script a wrapper runs as commands, quotes and all (#5822)", () => {
		for (const command of [
			`flock /l -c "echo 'a & b'; npm run test"`,
			'flock "/tmp/a & b.lock" -c "npm run test"',
			'flock /l -c "npm run test" "a & b"',
		])
			expect(verdict(command), command).toBe("allow");
		expect(
			readDenyReason('flock /l -c "cd scripts && nohup npm run test &"').split(
				"\n",
			)[0],
		).toBe(`${SNAPSHOT_OPENER}flock /l -c "cd scripts && npm run test"`);
	});

	it("reads a detachment in a wrapper script nested in another (#5885)", () => {
		for (const [command, fix] of [
			[
				`flock /l -c 'flock /m -c "npm run test &"'`,
				`flock /l -c 'flock /m -c "npm run test"'`,
			],
			[
				`flock /l -c "flock /m -c 'npm run test &'"`,
				`flock /l -c "flock /m -c 'npm run test'"`,
			],
			[
				`watch 'flock /m -c "nohup npm run test &"'`,
				`watch 'flock /m -c "npm run test"'`,
			],
			[
				`flock /k -c 'flock /l -c "flock /m -c \\"npm run test &\\""'`,
				`flock /k -c 'flock /l -c "flock /m -c \\"npm run test\\""'`,
			],
			[
				`flock /l -c "flock /m -c \\"flock /n -c 'npm run test &'\\""`,
				`flock /l -c "flock /m -c \\"flock /n -c 'npm run test'\\""`,
			],
			[
				`flock /l -c "flock /m -c 'flock /n -c \\"nohup npm run test\\"'"`,
				`flock /l -c "flock /m -c 'flock /n -c \\"npm run test\\"'"`,
			],
			[
				`flock /l -c "flock /m -c \\"watch 'npm run test &'\\""`,
				`flock /l -c "flock /m -c \\"watch 'npm run test'\\""`,
			],
			[
				`flock /l -c 'flock /m -c "echo \\"a & b\\"; npm run test &"'`,
				`flock /l -c 'flock /m -c "echo \\"a & b\\"; npm run test"'`,
			],
			[
				`flock /l -c "echo $(echo "x"); flock /m -c \\"flock /n -c 'npm run test &'\\""`,
				`flock /l -c "echo $(echo "x"); flock /m -c \\"flock /n -c 'npm run test'\\""`,
			],
			[
				`flock /l -c "echo \\w; flock /m -c \\"flock /n -c 'npm run test &'\\""`,
				`flock /l -c "echo \\w; flock /m -c \\"flock /n -c 'npm run test'\\""`,
			],
		]) {
			expect(readDenyReason(command).split("\n")[0], command).toBe(
				expectedFix(SNAPSHOT_OPENER, fix),
			);
			expect(verdict(fix), fix).toBe("allow");
		}
		for (const command of [
			`flock /l -c 'npm run test; flock /m -c "sleep 1 &"'`,
			`flock /l -c 'flock /m -c "echo \\"a & b\\"; npm run test"'`,
			`flock /l -c 'WFC_SUITE_DETACH=1 flock /m -c "npm run test &"'`,
		])
			expect(verdict(command), command).toBe("allow");
	});

	it("rewrites only the words a wrapper took its script from (#5846)", () => {
		for (const [command, fix] of [
			[
				'flock "npm run test &" -c "npm run test &"',
				'flock "npm run test &" -c "npm run test"',
			],
			[
				"watch -n 5 \"npm run test\" 'x & y'",
				"watch -n 5 \"npm run test\" 'x ; y'",
			],
			["watch -n 5 npm run test '&' true", "watch -n 5 npm run test ';' true"],
		]) {
			expect(cutFixLine(readDenyReason(command)), command).toBe(
				expectedFix(SNAPSHOT_OPENER, fix),
			);
			expect(verdict(fix), fix).toBe("allow");
		}
	});

	it("reads an escaped `&` as a detachment only in a script a wrapper re-reads (#5884)", () => {
		for (const command of [
			"npm run test \\&",
			"npm run test -- -t a\\&b",
			"watch npm run test -- \\\\\\&",
		])
			expect(verdict(command), command).toBe("allow");
		for (const [command, fix] of [
			["watch npm run test -- $X \\&", "watch npm run test -- $X"],
			[
				"watch npm run test -- -t `date` \\&",
				"watch npm run test -- -t `date`",
			],
			["watch npm run test -- \\\\\\& \\&", "watch npm run test -- \\\\\\&"],
			["watch npm run test \\& \\; true", "watch npm run test \\; true"],
			[
				"watch timeout 300 npm run test \\& true",
				"watch 'npm run test ; true'",
			],
			["watch npm run test\\&", "watch npm run test"],
			["watch npm run test \\& true", "watch npm run test \\; true"],
			["npm run test -- \\& &", "npm run test -- \\&"],
			["npm run test \\\\&", "npm run test \\\\"],
		]) {
			expect(cutFixLine(readDenyReason(command)), command).toBe(
				expectedFix(SNAPSHOT_OPENER, fix),
			);
			expect(verdict(fix), fix).toBe("allow");
		}
	});

	it("reads no detachment in a heredoc, and re-issues its body unchanged", () => {
		const write = heredocWrite('[[ "$c" == [;&|] ]] && nohup sleep 1 &');
		const unquoted = write.replace("'EOF'", "EOF");
		const piped = ["npm run test <<EOF", "a & b", "EOF"].join("\n");
		const pipedAway = piped.replace("<<EOF", "<<EOF &");
		const timedBody = write.replace(
			'[[ "$c" == [;&|] ]] && nohup sleep 1 &',
			"timeout 600 npm run test &",
		);
		for (const command of [
			`${write}\nnpm run test`,
			`${unquoted}\nnpm run test`,
			piped,
			`${write}\nsleep 1 & npm run test`,
		])
			expect(verdict(command), command).toBe("allow");
		for (const [command, fix] of [
			[`${write}\nnpm run test &`, `${write}\nnpm run test`],
			[pipedAway, piped],
			[`${timedBody}\ntimeout 600 npm run test`, `${timedBody}\nnpm run test`],
		]) {
			const reason = readDenyReason(command);
			expect(cutFixLine(reason), command).toBe(
				expectedFix(SNAPSHOT_OPENER, fix),
			);
		}
	});

	it("places the segment after a heredoc whose body holds blank lines (#5982)", () => {
		const templateLines = 300; // guess: the "few hundred lines" #5982 closes on
		const blankEvery = 7; // guess: any period above 1 spreads blank lines through it, #5982
		const template = Array.from({ length: templateLines }, (_, i) =>
			i % blankEvery === 0
				? ""
				: `const v${i} = \`${dollarBrace(`a${i}`)} and ${dollarBrace("b")}\`;`,
		).join("\n");
		const substituted = (inner: string, tail = "") =>
			`echo "$(cat <<'EOF'\na\n\nb\nEOF\n${inner}\n)"${tail}`;
		expect(
			cutFixLine(readDenyReason(substituted("timeout 600 npm run test"))),
		).toBe(expectedFix(SNAPSHOT_OPENER, substituted("npm run test")));
		expect(verdict(`${heredocWrite("a\n\nb")}\necho done`)).toBe("allow");
		expect(
			cutFixLine(
				readDenyReason(`${heredocWrite("a\n\nb")}\ntimeout 600 npm run test`),
			),
		).toBe(
			expectedFix(SNAPSHOT_OPENER, `${heredocWrite("a\n\nb")}\nnpm run test`),
		);
		for (const body of ["a\n\nb", "a\n\n\n\nb", "\na", template])
			expect(
				cutFixLine(readDenyReason(`${heredocWrite(body)}\nnpm run test &`)),
				body,
			).toBe(
				expectedFix(SNAPSHOT_OPENER, `${heredocWrite(body)}\nnpm run test`),
			);
		expect(
			cutFixLine(readDenyReason(substituted("echo x", "; npm run test &"))),
		).toBe(
			expectedFix(SNAPSHOT_OPENER, substituted("echo x", "; npm run test")),
		);
	});

	it("refuses a detachment past a tab-indented `<<-` terminator (#6439)", () => {
		const heredoc = ["cat <<-EOF", "\tbody", "\tEOF"].join("\n");
		expect(cutFixLine(readDenyReason(`${heredoc}\nnpm run test &`))).toBe(
			expectedFix(SNAPSHOT_OPENER, `${heredoc}\nnpm run test`),
		);
	});

	it("re-issues a typed mark-digit-mark as typed beside a heredoc, as the heredoc case above (#5898)", () => {
		for (const mark of ["\x07", "\ue100"]) {
			const write = [
				`echo '${mark}1${mark}' > /tmp/y; cat > /tmp/x.sh <<'EOF'`,
				"body line",
				"EOF",
			].join("\n");
			const command = `${write}\nnpm run test &`;
			expect(cutFixLine(readDenyReason(command)), JSON.stringify(mark)).toBe(
				expectedFix(SNAPSHOT_OPENER, `${write}\nnpm run test`),
			);
		}
	});

	it("re-issues a typed byte from each held-text mark's set as typed (#5910)", () => {
		const fixOf = (command: string) => {
			const reason = run(command)?.permissionDecisionReason;
			return reason === undefined ? undefined : cutFixLine(reason);
		};
		const free = [0xe1_00, 0xe1_01];
		const families = [
			[
				[0x02, 0x03, 0x04, 0x05, 0x06, 0x0f, 0x10],
				(b: string) => {
					const bare = `echo a${b}b && echo c \\& d >&2; npm run test`;
					return [`${bare} &`, bare];
				},
			],
			[
				[0x11, 0x12],
				(b: string) => {
					const script = `echo \\$x \\\`a${b}b; npm run test`;
					return [`flock /l -c "${script} &"`, `flock /l -c "${script}"`];
				},
			],
			[
				[0x0e],
				(b: string) => {
					const typed = `echo ${b}0${b}`;
					return [
						`${typed}; watch timeout 300 npm run test \\& true`,
						`${typed}; watch 'npm run test ; true'`,
					];
				},
			],
			[
				[],
				(b: string) => {
					const timed = "watch timeout 300 npm run test \\&";
					const requoted = "watch 'npm run test ;";
					const heredoc = "cat <<EOF\nbody & x\nEOF";
					return [
						`echo ${b}; ${timed} true; ${timed} false; ${heredoc}`,
						`echo ${b}; ${requoted} true'; ${requoted} false'; ${heredoc}`,
					];
				},
			],
		] as const;
		const wrong: string[] = [];
		for (const [codes, shape] of families)
			for (const code of [...codes, ...free]) {
				const [command, fix] = shape(String.fromCharCode(code));
				const got = fixOf(command);
				if (got !== expectedFix(SNAPSHOT_OPENER, fix))
					wrong.push(`${JSON.stringify(command)} -> ${JSON.stringify(got)}`);
			}
		expect(wrong).toEqual([]);
	});

	it("keeps the escape, the no-tool-call ending and the check before a relaunch", () => {
		const reason = readDenyReason("nohup npm run test");
		expect(reason).toContain("WFC_SUITE_DETACH=1");
		expect(reason).toContain("NO tool call");
		expect(reason).toContain("scripts/bg-run.sh check");
		expect(reason).toContain("before relaunching");
		expect(reason).toContain("A `--full=<cause>` run may overrun");
		expect(reason).toContain("scripts/bg-run.sh run <name>` in the same call");
		expect(reason).not.toMatch(/will (wake|notify)/);
	});

	it("reads the escape from the command string, not the hook's environment", () => {
		expect(verdict("WFC_SUITE_DETACH=1 nohup npm run test")).toBe("allow");
		expect(verdict("WFC_SUITE_DETACH= nohup npm run test")).toBe("deny");
	});

	it("ignores a detached command that is not a suite", () => {
		for (const command of [
			"nohup npm run lint",
			"node scripts/check-doc-map.js &",
			"npm run build &",
		])
			expect(verdict(command), command).toBe("allow");
	});

	it("denies an unbounded suite wrapped in a shell timeout", () => {
		for (const command of [
			"timeout 590 npm run test",
			"timeout 590 npm test",
			"timeout 590 npm run test:changed",
			"timeout 590s npm run test -- --full=pre-push",
			"timeout 590 npm run test -- --queue",
			"timeout 590 npm run test:changed -- --queue",
			"timeout 590 node scripts/run-vitest.js",
			"timeout 590 node scripts/run-vitest.js --full=pre-push --queue",
			"timeout -k 30 590 npm run test",
			"timeout --signal TERM --kill-after=5 590 npm run test",
			"/usr/bin/timeout 590 npm run test",
			"env timeout 590 npm run test",
			"timeout 590 scripts/bg-run.sh run s1 npm run test -- --full=pre-push",
			"cd /tmp && timeout 590 npm run test 2>&1 | tail -5",
			"npm run lint; timeout 590 npm run test:changed",
		])
			expect(verdict(command), command).toBe("deny");
	});

	it("denies a timed run whose only bare word is a flag's value", () => {
		for (const command of [
			"timeout 590 node scripts/run-vitest.js -t foo",
			"timeout 590 node scripts/run-vitest.js --testNamePattern foo",
			"timeout 590 npm run test -- -t foo",
			"timeout 590 npm run test:changed -- --testNamePattern foo",
		])
			expect(verdict(command), command).toBe("deny");
	});

	it("denies a timed `--changed` run whose only test file is its ref (#2454)", () => {
		for (const command of [
			"timeout 590 npm run test:changed -- scripts/a.test.ts",
			"timeout 590 node scripts/run-vitest.js --changed scripts/a.test.ts",
		])
			expect(verdict(command), command).toBe("deny");
	});

	it("denies a timed adoption run even where it names a test file", () => {
		for (const command of [
			"timeout 590 npm run test -- --adopt scripts/a.test.ts",
			"timeout 590 node scripts/run-vitest.js --adopt docs/x.md scripts/a.test.ts",
		])
			expect(verdict(command), command).toBe("deny");
	});

	it("denies a timed suite whatever run_in_background says", () => {
		expect(verdict("timeout 590 npm run test", true)).toBe("deny");
		expect(verdict("timeout 590 npm run test", false)).toBe("deny");
	});

	it("allows a timed run naming its own files, and every untimed launch", () => {
		for (const command of [
			"timeout 590 node scripts/run-vitest.js scripts/a.test.ts",
			"timeout 590 node scripts/run-vitest.js --queue scripts/a.test.ts",
			"timeout 590 node scripts/run-vitest.js -t foo scripts/a.test.ts",
			'timeout 590 node scripts/run-vitest.js "scripts/a.test.ts"',
			"timeout 590 node scripts/run-vitest.js 'scripts/a.test.ts'",
			"timeout 590 npm run test -- scripts/a.test.ts",
			"timeout 590 npm test -- scripts/a.test.ts",
			"timeout 590 npm run test -- --full=pre-push scripts/a.test.ts",
			"npm run test",
			"npm run test -- --full=pre-push",
			"node scripts/run-vitest.js --queue",
			"scripts/bg-run.sh run s1 npm run test -- --full=pre-push --queue",
			"npm run test -- --grep timeout 5",
			"timeout 5 curl -s example.com && npm run test",
			"timeout 590 npm run test:watch",
		])
			expect(verdict(command), command).toBe("allow");
	});

	it("denies a timed test:py naming no test file (#8745)", () => {
		expect(verdict("timeout 590 npm run test:py")).toBe("deny");
	});

	describe.each([
		["run directly", "node scripts/run-pytest.js"],
		[
			"run through resolve-core.js",
			"node scripts/resolve-core.js run-pytest.js",
		],
	])(
		"a `test` script whose body is the pytest wrapper, %s (#8745)",
		(_, body) => {
			beforeEach(() => {
				fs.writeFileSync(
					path.join(dir, "package.json"),
					JSON.stringify({ scripts: { test: body } }),
				);
			});

			it.each([
				["timeout 300 npm test", "npm test"],
				["timeout 300 npm test -- --full", "npm test -- --full"],
				["timeout 300 npm run test:py", "npm run test:py"],
				[
					"timeout 300 node scripts/run-pytest.js",
					"node scripts/run-pytest.js",
				],
			])("refuses %s, which names no test file", (command, fix) => {
				expect(verdict(command)).toBe("deny");
				expect(readDenyReason(command).split("\n")[0]).toBe(
					`${HELD_OPENER}${fix}`,
				);
			});

			it.each(["tests/test_a.py", "tests/test_a.py::test_x"])(
				"allows each of those launches naming %s",
				(file) => {
					for (const launch of [
						"npm test --",
						"npm run test:py --",
						"node scripts/run-pytest.js",
					])
						expect(verdict(`timeout 300 ${launch} ${file}`), launch).toBe(
							"allow",
						);
				},
			);

			it.each(["--log-level INFO", "-q --timeout 60"])(
				"allows a named file beside `%s`, whose value is no path",
				(flags) => {
					expect(
						verdict(`timeout 300 npm test -- tests/test_a.py ${flags}`),
					).toBe("allow");
				},
			);

			it("names `timeout: 600000` for a detached run", () => {
				expect(readDenyReason("npm test &").startsWith(HELD_OPENER)).toBe(true);
			});
		},
	);

	it("honours WFC_SUITE_TIMEOUT per segment, and only a non-empty one", () => {
		expect(verdict("WFC_SUITE_TIMEOUT=1 timeout 590 npm run test")).toBe(
			"allow",
		);
		expect(verdict("timeout 590 env WFC_SUITE_TIMEOUT=1 npm run test")).toBe(
			"allow",
		);
		expect(verdict("WFC_SUITE_TIMEOUT= timeout 590 npm run test")).toBe("deny");
		expect(
			verdict("timeout 590 npm run test -- --grep=WFC_SUITE_TIMEOUT=1"),
		).toBe("deny");
		expect(
			verdict(
				"WFC_SUITE_TIMEOUT=1 timeout 5 npm run test; timeout 5 npm run test:changed",
			),
		).toBe("deny");
		expect(
			readDenyReason("WFC_SUITE_DETACH=1 timeout 590 npm run test &").split(
				"\n",
			)[0],
		).toBe(`${SNAPSHOT_OPENER}WFC_SUITE_DETACH=1 npm run test &`);
	});

	it("names `timeout: 15000` for a touched, named or queued run, and `timeout: 600000` for a full, shared, isolated or test:py run (#5717, #7973)", () => {
		for (const [command, opener] of [
			["npm run test &", SNAPSHOT_OPENER],
			["npm run test -- scripts/a.test.ts &", SNAPSHOT_OPENER],
			["node scripts/run-vitest.js &", SNAPSHOT_OPENER],
			["npm run test -- --full=coverage &", HELD_OPENER],
			["npm run test -- --queue &", SNAPSHOT_OPENER],
			["npm run test -- --full=coverage --queue &", HELD_OPENER],
			["npm run test:py &", HELD_OPENER],
			["npm run test -- --shared &", HELD_OPENER],
			["npm run test -- --isolated &", HELD_OPENER],
			["npm run test & npm run test:py", HELD_OPENER],
		])
			expect(
				readDenyReason(command).split("\n")[0].startsWith(opener),
				command,
			).toBe(true);
	});

	it("names `timeout: 600000` where the timeout guard reads no snapshot run — paired with 'names `timeout: 15000` for a touched, named or queued run, and `timeout: 600000` for a full, shared, isolated or test:py run' (#8757)", () => {
		expect(
			readDenyReason("WFC_TEST_TIMEOUT=1 nohup npm test").startsWith(
				HELD_OPENER,
			),
		).toBe(true);
		fs.writeFileSync(
			path.join(dir, "package.json"),
			JSON.stringify({ scripts: { test: "vitest run" } }),
		);
		expect(readDenyReason("nohup npm test").startsWith(HELD_OPENER)).toBe(true);
	});

	it("opens with the command less its timeout, and adds no --queue", () => {
		for (const [command, fix] of [
			["timeout 590 npm run test", "npm run test"],
			[
				"timeout -k 30 -s KILL 590 npm run test:changed",
				"npm run test:changed",
			],
			[
				"timeout --kill-after=5 590 node scripts/run-vitest.js --full=pre-push",
				"node scripts/run-vitest.js --full=pre-push",
			],
			["env timeout 590 npm test", "env npm test"],
			[
				"cd '/tmp/a b' && timeout 590 npm run test -- --queue 2>&1 | tail -5",
				"cd '/tmp/a b' && npm run test -- --queue 2>&1 | tail -5",
			],
			[
				"timeout 5 npm run test; timeout 5 npm run test",
				"npm run test; npm run test",
			],
			["timeout 590 npm run test &", "npm run test"],
			["timeout 590 env -S 'npm run test'", "env -S 'npm run test'"],
			["a=(1) timeout 5 npm run test", "a=(1) npm run test"],
			["a=(1) b=(2) timeout 5 npm run test", "a=(1) b=(2) npm run test"],
			["x=$(y) a=(1) timeout 5 npm run test", "x=$(y) a=(1) npm run test"],
			["a=(1)z timeout 5 npm run test", "a=(1)z npm run test"],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("drops the typed word a timeout's or detacher's value came from, not its expansion (#6827)", () => {
		for (const [command, fix] of [
			["x=900; timeout $x npm run test", "x=900; npm run test"],
			["x=nohup; command $x npm run test", "x=nohup; command npm run test"],
			["x=nohup; $x npm run test", "x=nohup; npm run test"],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("keeps a redirect stuck to a typed word whose expansion holds a timeout, its duration or a detacher (#6917, #7237)", () => {
		for (const [command, fix] of [
			[
				'x="timeout 900 npm"; $x>/dev/null run test',
				'x="timeout 900 npm"; npm >/dev/null run test',
			],
			["x=900; timeout $x>/dev/null npm test", "x=900; >/dev/null npm test"],
			[
				'x="900 npm"; timeout $x>/dev/null run test',
				'x="900 npm"; npm >/dev/null run test',
			],
			["x=900; timeout $x>|out npm test", "x=900; >|out npm test"],
			["x=900; timeout $x> out npm test", "x=900; > out npm test"],
			["x=900; timeout $x&>/dev/null npm test", "x=900; &>/dev/null npm test"],
			[
				"x=nohup; $x>/dev/null npm run test",
				"x=nohup; >/dev/null npm run test",
			],
			[
				'x="nohup npm"; $x>/dev/null run test &',
				'x="nohup npm"; npm >/dev/null run test',
			],
			[
				'x="nohup npm run test"; $x>/dev/null &',
				'x="nohup npm run test"; npm run test >/dev/null',
			],
			[
				'x="nohup npm run test"; ($x>/dev/null &)',
				'x="nohup npm run test"; (npm run test >/dev/null)',
			],
			[
				'x="nohup npm run test"; ($x &)',
				'x="nohup npm run test"; (npm run test)',
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("drops a timeout and its value spelt before a redirect stuck to them, keeping the redirect, as 'opens with the command less its timeout' does (#7216)", () => {
		for (const [command, fix] of [
			["timeout>/dev/null 590 npm test", ">/dev/null npm test"],
			["timeout> /dev/null 590 npm test", "> /dev/null npm test"],
			["timeout>| x 590 npm test", ">| x npm test"],
			["timeout 5s>/dev/null npm test", ">/dev/null npm test"],
			["timeout -k>/dev/null 30 590 npm test", ">/dev/null npm test"],
			[
				'bash -c "timeout 590 npm test">/dev/null',
				'bash -c "npm test" >/dev/null',
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("drops a timeout and its value with a redirect typed between or after them, keeping the redirect, as 'opens with the command less its timeout' does (#7216)", () => {
		for (const [command, fix] of [
			["timeout >/dev/null 590 npm test", ">/dev/null npm test"],
			["timeout 2> /dev/null 590 npm test", "2> /dev/null npm test"],
			["timeout -k >| x 5 590 npm test", ">| x npm test"],
			["timeout {fd}> x 590 npm test", "{fd}> x npm test"],
			["timeout 590 2>/dev/null npm test", "2>/dev/null npm test"],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("re-issues the launch's own fields where one typed word holds both the wrapper and the launch (#6827)", () => {
		for (const [command, fix] of [
			['x="900 npm"; timeout $x run test', 'x="900 npm"; npm run test'],
			[
				`a=(timeout 900 npm); "\${a[@]}" run test`,
				"a=(timeout 900 npm); npm run test",
			],
			['x="nohup npm"; $x run test &', 'x="nohup npm"; npm run test'],
			[`a=(nohup npm); "\${a[@]}" run test &`, "a=(nohup npm); npm run test"],
			['x="nohup npm run test"; $x &', 'x="nohup npm run test"; npm run test'],
			[
				'x="setsid npm run test"; $x  &',
				'x="setsid npm run test"; npm run test',
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it.each([
		[
			"x='nohup npm run test -- $HOME'; $x &",
			"x='nohup npm run test -- $HOME'; npm run test -- '$HOME'",
		],
		[
			`x="nohup npm run test -- --x='y'"; $x &`,
			`x="nohup npm run test -- --x='y'"; npm run test -- '--x='\\''y'\\'''`,
		],
		[
			'x="nohup npm run test ;"; $x &',
			`x="nohup npm run test ;"; npm run test ';'`,
		],
		[
			"x='nohup npm run test -- a\\b'; $x &",
			"x='nohup npm run test -- a\\b'; npm run test -- 'a\\b'",
		],
		[
			`y='nohup npm run test &'; bash -c "$y"`,
			"y='nohup npm run test &'; bash -c 'npm run test'",
		],
		[
			"x='-c'; bash $x 'nohup npm run test &'",
			"x='-c'; bash $x 'npm run test'",
		],
	])(
		"re-issues %s's launch with the fields bash splits its value into (#6977)",
		(command, fix) => {
			expect(readFix(command)).toBe(fix);
		},
	);

	it("drops every wrapper one typed word holds, in one edit (#7043, #7091)", () => {
		for (const [command, fix] of [
			['x="nohup setsid"; $x npm run test &', 'x="nohup setsid"; npm run test'],
			[
				`a=(nohup setsid); "\${a[@]}" npm run test &`,
				"a=(nohup setsid); npm run test",
			],
			[
				'x="nohup setsid npm"; $x run test &',
				'x="nohup setsid npm"; npm run test',
			],
			[
				'x="timeout 9 timeout 9"; $x npm run test',
				'x="timeout 9 timeout 9"; npm run test',
			],
			[
				'x="timeout"; y="9 timeout 9"; $x $y npm run test',
				'x="timeout"; y="9 timeout 9"; npm run test',
			],
			[
				'x="timeout 9 timeout"; y="9 nohup"; $x $y npm run test &',
				'x="timeout 9 timeout"; y="9 nohup"; npm run test',
			],
			["timeout 9 env timeout 9 npm run test", "env npm run test"],
			['x="setsid nohup"; $x npm run test &', 'x="setsid nohup"; npm run test'],
			[
				'x="nohup nohup npm run test"; $x &',
				'x="nohup nohup npm run test"; npm run test',
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("keeps the words after a substitution as arguments of the command holding it (#5897)", () => {
		for (const [command, fix] of [
			[
				"echo $((1+2)) timeout 590 npm run test; timeout 590 npm run test",
				"echo $((1+2)) timeout 590 npm run test; npm run test",
			],
			[
				"echo $(date) timeout 590 npm run test; timeout 590 npm run test",
				"echo $(date) timeout 590 npm run test; npm run test",
			],
			[
				"echo `date` timeout 590 npm run test; timeout 590 npm run test",
				"echo `date` timeout 590 npm run test; npm run test",
			],
			[
				"x=$(( (1+2)*3 )) timeout 590 npm run test",
				"x=$(( (1+2)*3 )) npm run test",
			],
			["x=$(a) y=$(b) timeout 590 npm run test", "x=$(a) y=$(b) npm run test"],
			["x=$(a)$(b) timeout 590 npm run test", "x=$(a)$(b) npm run test"],
			["$(x) timeout 590 npm run test", "$(x) npm run test"],
			[
				"env $(cat flags) timeout 590 npm run test",
				"env $(cat flags) npm run test",
			],
			["env FOO=$(x) timeout 590 npm run test", "env FOO=$(x) npm run test"],
			[
				"nice -n $(echo 5) timeout 590 npm run test",
				"nice -n $(echo 5) npm run test",
			],
			[
				"sudo -u $(whoami) timeout 590 npm run test",
				"sudo -u $(whoami) npm run test",
			],
			["env $(cat .env) npm run test &", "env $(cat .env) npm run test"],
		])
			expect(readFix(command), command).toBe(fix);
		expect(run("echo $((1+2)) timeout 590 npm run test")).toBeNull();
	});

	it("reads a timed launch a substitution splits as one command, the substitution one word (#5917)", () => {
		for (const [command, fix] of [
			["timeout $(echo 590) npm run test", "npm run test"],
			["timeout $((60*10)) npm run test", "npm run test"],
			["timeout `echo 590` npm run test", "npm run test"],
			[
				'timeout $(echo "590") npm run test; timeout 5 npm test',
				"npm run test; npm test",
			],
			["x=$(a)b timeout 590 npm run test", "x=$(a)b npm run test"],
			[
				`x=${DEFAULTED} timeout 590 npm run test`,
				`x=${DEFAULTED} npm run test`,
			],
			['x=$(a)"$(b)" timeout 590 npm run test', 'x=$(a)"$(b)" npm run test'],
			[
				"timeout $(echo 590) npm run test $(echo --queue)",
				"npm run test $(echo --queue)",
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it.each([
		["bash -c timeout\\ 5\\ npm\\ test", "bash -c 'npm test'"],
		[
			"flock /l -c timeout\\ 590\\ npm\\ run\\ test",
			"flock /l -c 'npm run test'",
		],
	])(
		"reads a timed launch in a backslash-escaped script word: `%s` (#6560)",
		(command, fix) => {
			expect(readFix(command)).toBe(fix);
		},
	);

	it("reads a detached launch a substitution splits as one command (#5917)", () => {
		expect(readFix("x=$(a)b nohup npm run test")).toBe("x=$(a)b npm run test");
	});

	it("re-issues as typed, and logs it, a timeout whose command word is an expansion, or that a run past such a word reveals (#5917, #7342)", () => {
		for (const [command, fix = command] of [
			["timeout 590 $(echo npm) run test"],
			["timeout 590 `which node` scripts/run-vitest.js"],
			['timeout 590 "$(echo npm)" run test'],
			["timeout 590 $RUNNER run test"],
			["timeout 590 $(echo env) npm run test"],
			["timeout 590 $u $v npm run test"],
			["timeout 590 $u timeout 5 npm run test"],
			[
				"nohup $u timeout 590 $v npm run test &",
				"$u timeout 590 $v npm run test",
			],
			["timeout 590 $u env A=1 npm run test"],
			["timeout 590 $u bash -c 'npm run test'"],
			[
				"timeout 590 $(echo npm) run test &",
				"timeout 590 $(echo npm) run test",
			],
			[
				"nohup timeout 590 $(echo npm) run test",
				"timeout 590 $(echo npm) run test",
			],
		]) {
			const { reason, logs } = readLoggedDeny(command);
			expect(logs, command).toContain(
				"a shell timeout wraps an expansion standing as the command word, so the launch's words are not known — the deny re-issues the command as typed",
			);
			expect(cutFixLine(reason).replace(FIX_OPENER, ""), command).toBe(fix);
		}
	});

	it("drops a detacher or a shell timeout inside an unquoted heredoc body's substitution (#7091, #7455)", () => {
		for (const [command, fix] of [
			[
				"cat <<EOF\n$(nohup npm run test)\nEOF",
				"cat <<EOF\n$(npm run test)\nEOF",
			],
			[
				"cat <<EOF\n`x=nohup; $x npm run test`\nEOF",
				"cat <<EOF\n`x=nohup; npm run test`\nEOF",
			],
			[
				"cat <<EOF; echo\n$(nohup setsid npm run test)\nEOF",
				"cat <<EOF; echo\n$(npm run test)\nEOF",
			],
			[
				`cat <<EOF\n${dollarBrace("x:-$(nohup npm run test)")}\nEOF`,
				`cat <<EOF\n${dollarBrace("x:-$(npm run test)")}\nEOF`,
			],
			[
				"cat <<'A' <<B\n$(nohup npm run test)\nA\n$(nohup npm run test)\nB",
				"cat <<'A' <<B\n$(nohup npm run test)\nA\n$(npm run test)\nB",
			],
			[
				"cat <<A; cat <<B\nx\nA\n$(nohup npm run test)\nB",
				"cat <<A; cat <<B\nx\nA\n$(npm run test)\nB",
			],
			[
				"cat <<'A' | cat <<B\n$(nohup npm run test)\nA\n$(nohup npm run test)\nB",
				"cat <<'A' | cat <<B\n$(nohup npm run test)\nA\n$(npm run test)\nB",
			],
			[
				"cat <<A; cat <<B\n$(nohup npm run test)\nA\n$(nohup npm run test)\nB",
				"cat <<A; cat <<B\n$(npm run test)\nA\n$(npm run test)\nB",
			],
			[
				"cat <<EOF\n$(timeout 5 npm run test)\nEOF",
				"cat <<EOF\n$(npm run test)\nEOF",
			],
		] as const)
			expect(readFix(command), command).toBe(fix);
	});

	it("drops a detacher inside a heredoc body whose typed text is not its read text (#7590)", () => {
		for (const [command, fix] of [
			[
				"cat <<-EOF\n\t$(nohup npm run test)\n\tEOF",
				"cat <<-EOF\n\t$(npm run test)\n\tEOF",
			],
			[
				"cat <<-A; cat <<'B'\n\t$(nohup npm run test)\n\tA\n$(nohup npm run test)\nB",
				"cat <<-A; cat <<'B'\n\t$(npm run test)\n\tA\n$(nohup npm run test)\nB",
			],
			[
				"cat <<EOF\nx \\\n$(nohup npm run test)\nEOF",
				"cat <<EOF\nx \\\n$(npm run test)\nEOF",
			],
			[
				"echo `cat <<A\n$(nohup npm run test)\nA\n`; cat <<'B'\n$(nohup npm run test)\nB",
				"echo `cat <<A\n$(npm run test)\nA\n`; cat <<'B'\n$(nohup npm run test)\nB",
			],
			[
				"echo $(echo `cat <<A\n$(nohup npm run test)\nA\n`)",
				"echo $(echo `cat <<A\n$(npm run test)\nA\n`)",
			],
		] as const)
			expect(readFix(command), command).toBe(fix);
	});

	it("re-issues as typed, and logs it, a detacher in a heredoc body the walk cannot place in typed order (#7455)", () => {
		const live = "$(nohup npm run test)";
		for (const command of [
			`cat <<A; echo $(cat <<'B'\n${live}\nB\n)\n${live}\nA`,
			`cat <<A; echo \`cat <<B\n${live}\nB\n\`\n${live}\nA`,
		]) {
			const { reason, logs } = readLoggedDeny(command);
			expect(logs, command).toContain(
				"suite-background: the detacher `nohup` sits where the re-issue cannot place it — it is re-issued as typed",
			);
			expect(reissueIn(cutFixLine(reason)), command).toBe(command);
		}
	});

	it("allows a timeout over an expanded command word whose words make no unbounded launch (#5917)", () => {
		for (const command of [
			"timeout 5 $(which curl) example.com",
			"timeout 590 $(echo npm) run test -- scripts/a.test.ts",
			"WFC_SUITE_TIMEOUT=1 timeout 590 $(echo npm) run test",
		])
			expect(run(command), command).toBeNull();
	});

	it("strips a timeout whole when a flag value is quoted, and reads a script launch's wrappers from the walk (#5867)", () => {
		for (const [command, fix] of [
			['timeout -s "KILL" 60 npm run test', "npm run test"],
			['"timeout" 60 npm run test', "npm run test"],
			["timeout --kill-after '5' -s KILL 60 npm run test", "npm run test"],
			[
				'timeout -s "KILL" 60 flock /l -c "npm run test &"',
				'flock /l -c "npm run test"',
			],
			[
				'timeout -s "KILL" 60 flock "npm run test &" -c "npm run test &"',
				'flock "npm run test &" -c "npm run test"',
			],
			[
				'timeout 590 flock /l -c "npm run test -- --full=pre-push --queue"',
				'flock /l -c "npm run test -- --full=pre-push --queue"',
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("strips a timeout from inside a wrapper's script string, keeping its quotes (#5874)", () => {
		for (const [command, fix] of [
			['sh -c "timeout 590 npm run test"', 'sh -c "npm run test"'],
			[
				'flock /l sh -c "timeout 590 npm run test"',
				'flock /l sh -c "npm run test"',
			],
			["sh -c 'npm run test &'", "sh -c 'npm run test'"],
			['flock /l -c "timeout 590 npm run test"', 'flock /l -c "npm run test"'],
			[
				"flock /l -c timeout\\ 590\\ npm\\ run\\ test",
				"flock /l -c 'npm run test'",
			],
			[
				'timeout 5 flock /l -c "timeout 590 npm run test"',
				'flock /l -c "npm run test"',
			],
			["watch 'timeout 590 npm run test'", "watch 'npm run test'"],
			[
				'timeout -s "KILL" 5 flock /l -c "timeout 590 npm run test &"',
				'flock /l -c "npm run test"',
			],
			[
				'flock /l -c "cd scripts && timeout 590 npm run test"',
				'flock /l -c "cd scripts && npm run test"',
			],
			[
				`flock /l -c "flock /m -c 'timeout 590 npm run test'"`,
				`flock /l -c "flock /m -c 'npm run test'"`,
			],
			[
				'timeout 5 flock /l -c "timeout 590 npm run test &"',
				'flock /l -c "npm run test"',
			],
			[
				'flock /l -c "timeout 590 npm run test -- -t $(date)"',
				'flock /l -c "npm run test -- -t $(date)"',
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("strips a timeout from an ANSI-C quoted script, re-quoting its decoded body in single quotes (#5951)", () => {
		expect(readFix("flock /l -c $'timeout 590 npm run test'")).toBe(
			"flock /l -c 'npm run test'",
		);
	});

	it("refuses the launch of an ANSI-C quoted script whose decoded body leaves a quote open, echoing the launch (#7141, #7188)", () => {
		expect(
			readDenyReason("flock /l -c $'timeout 590 npm run test -- -t it\\'s'"),
		).toContain('one line at a time (rule:parse-fallback): flock /l -c $"…"');
	});

	it("refuses a falling-back script behind an unknown command word, echoing the decoded script's line rather than the launch (#7300)", () => {
		expect(
			readDenyReason(`"$X" bash -c $'timeout 590 npm run test -- -t it\\'s'`),
		).toContain(
			"one line at a time (rule:parse-fallback): timeout 590 npm run test -- -t it's\n",
		);
	});

	it("refuses a falling-back script behind an unquoted unknown command word in the outer walk, which reads past a head bash may expand to nothing (#7209)", () => {
		expect(
			readDenyReason(`$X bash -c $'timeout 590 npm run test -- -t it\\'s'`),
		).toContain('one line at a time (rule:parse-fallback): $X bash -c $"…"\n');
	});

	describe.each([
		"timeout 590 npm run test",
		"bash -c 'timeout 590 npm run test'",
		"nohup npm run test",
	])("a detached or timed launch, %s (#7310)", (command) => {
		it.each(buildFallbackShapes(command).outer)(
			"refuses it in a $shape shape with the shared deny",
			({ shaped }) => {
				expect(readDenyReason(shaped)).toContain("rule:parse-fallback");
			},
		);

		it.each(buildFallbackShapes(command).stdinScript)(
			"draws its main-path verdict on a $shape shape, judging no run of a script fed on stdin",
			({ shaped, stdinScriptTwin }) => {
				expect(run(shaped)).toEqual(run(stdinScriptTwin));
			},
		);
	});

	describe.each([
		"timeout 590 bash <<< 'npm run test'",
		"nohup bash <<< 'npm run test' & echo done",
	])(
		"a launch fed on stdin that the typed command frames, %s (#7310)",
		(command) => {
			it("is denied on the main path", () => {
				expect(run(command)?.permissionDecision).toBe("deny");
			});

			it.each(buildFallbackShapes(command).outer)(
				"refuses it in a $shape shape with the shared deny",
				({ shaped }) => {
					expect(readDenyReason(shaped)).toContain("rule:parse-fallback");
				},
			);
		},
	);

	it("refuses a backgrounded stdin script whose launch only a fallback path reads (#7310)", () => {
		expect(
			readDenyReason("bash <<< 'echo `a \\`npm run test\\` c`' & echo done"),
		).toContain("rule:parse-fallback");
	});

	it("passes a backgrounded stdin script whose launch only a fallback path reads, behind the detach escape (#7310)", () => {
		expect(
			run(
				"WFC_SUITE_DETACH=1 bash <<< 'echo `a \\`npm run test\\` c`' & echo done",
			),
		).toBeNull();
	});

	it("refuses a timed stdin script whose launch only a fallback path reads (#7310)", () => {
		expect(
			readDenyReason("timeout 590 bash <<< 'echo `a \\`npm run test\\` c`'"),
		).toContain("rule:parse-fallback");
	});

	it.each([
		{
			shaped:
				"WFC_SUITE_TIMEOUT=1 timeout 590 bash <<< 'echo `a \\`npm run test\\` c`'",
			twin: "WFC_SUITE_TIMEOUT=1 timeout 590 bash <<< 'npm run test'",
		},
		{
			shaped: "timeout 60 bash <<< 'echo `a \\`pytest\\` c`'",
			twin: "timeout 60 bash <<< 'pytest'",
		},
	])(
		"passes a timed stdin script whose launch only a fallback path reads, escaped or bounded, as its main-path twin does: `$shaped` (#7310)",
		({ shaped, twin }) => {
			expect(run(shaped)).toBeNull();
			expect(run(shaped)).toEqual(run(twin));
		},
	);

	describe.each([
		{
			ticket: "#7303",
			command: "$X timeout 590 npm run test",
			fix: "$X npm run test",
			echo: "$X",
		},
		{
			ticket: "#7306",
			command: "bash -c '$X timeout 590 npm run test'",
			fix: "bash -c '$X npm run test'",
			echo: "(rule:parse-fallback): bash -c ",
		},
	])(
		"a timed launch behind an unknown command word: $command ($ticket)",
		({ command, fix, echo }) => {
			const { outer, stdinScript } = buildFallbackShapes(command);

			it("strips its timeout on the main path", () => {
				expect(readFix(command)).toBe(fix);
			});

			it.each(outer)(
				"refuses it in a $shape shape with the shared deny, echoing the launch",
				({ shaped }) => {
					const deny = readDenyReason(shaped);
					expect(deny).toContain("rule:parse-fallback");
					expect(deny).toContain(echo);
				},
			);

			it.each(stdinScript)(
				"draws its main-path verdict on a $shape shape, judging no run of a script fed on stdin",
				({ shaped, stdinScriptTwin }) => {
					expect(run(shaped)).toEqual(run(stdinScriptTwin));
				},
			);
		},
	);

	it.each(buildFallbackShapes("$X bash -c 'timeout 590 npm run test'").outer)(
		"refuses a timed script behind an unknown command word in a $shape shape, echoing the launch (#7303)",
		({ shaped }) => {
			expect(readDenyReason(shaped)).toContain(
				'(rule:parse-fallback): $X bash -c "…"',
			);
		},
	);

	describe("a script whose launch stands behind an unknown command word (#7306)", () => {
		it("re-issues a queued launch with the queued run's Bash timeout", () => {
			expect(
				readDenyReason("bash -c '$X timeout 590 npm run test -- --queue'"),
			).toContain("timeout: 15000");
		});

		it("brings a backgrounded script to the foreground in the re-issue", () => {
			expect(readFix("bash -c '$X timeout 590 npm run test' &")).toBe(
				"bash -c '$X npm run test'",
			);
		});

		it("brings a suite the script itself backgrounds to the foreground", () => {
			expect(readFix("bash -c '$X npm run test &'")).toBe(
				"bash -c '$X npm run test'",
			);
		});

		it("refuses its ANSI-C quoted twin whose decoded body leaves a quote open", () => {
			expect(
				readDenyReason("bash -c $'$X timeout 590 npm run test -- -t it\\'s'"),
			).toContain("rule:parse-fallback");
		});

		it("passes one that times no suite", () => {
			expect(run("bash -c '$X timeout 5 echo hi'")).toBeNull();
		});
	});

	it("strips a timeout from a launch holding a backtick substitution, keeping the backticks (#5882)", () => {
		for (const [command, fix] of [
			["timeout 590 npm run test -- -t `date`", "npm run test -- -t `date`"],
			[
				"timeout 590 npm run test -- -t `date` --queue",
				"npm run test -- -t `date` --queue",
			],
			["timeout 590 npm run test -- -t a$", "npm run test -- -t a$"],
			[
				'flock /l -c "timeout 590 npm run test -- -t `date`"',
				'flock /l -c "npm run test -- -t `date`"',
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("drops a timeout at its launch's own place, leaving the same text elsewhere as typed (#5890, #6678)", () => {
		for (const [command, fix] of [
			[
				"echo timeout 590 npm run test -- -t foo; timeout 590 npm run test -- -t $(date)",
				"echo timeout 590 npm run test -- -t foo; npm run test -- -t $(date)",
			],
			[
				"echo timeout 590 npm run test -- -t foo; timeout 590 npm run test -- -t `date`",
				"echo timeout 590 npm run test -- -t foo; npm run test -- -t `date`",
			],
			[
				"echo x # timeout 590 npm run test\ntimeout 590 npm run test",
				"echo x # timeout 590 npm run test\nnpm run test",
			],
			[
				"a \\\n&& timeout 590 npm run test; echo timeout 590 npm run test",
				"a \\\n&& npm run test; echo timeout 590 npm run test",
			],
			[
				'echo "timeout 590 npm run test $(timeout 590 npm run test)"',
				'echo "timeout 590 npm run test $(npm run test)"',
			],
			[
				'timeout 590 npm run test -- -t "$(timeout 590 npm run test)"',
				'npm run test -- -t "$(npm run test)"',
			],
			[
				'echo "`timeout 590 npm run test -- -t \\$x`"',
				'echo "`npm run test -- -t \\$x`"',
			],
			["timeout 590 npm \\\nrun test", "npm \\\nrun test"],
			["timeout 590 npm run \\\ntest", "npm run \\\ntest"],
			["timeout 590 \\\nnpm run \\\ntest", "npm run \\\ntest"],
			["timeout \\\n590 npm run test", "npm run test"],
			[
				'echo "x $(echo a \\\n&& timeout 590 npm run test)"',
				'echo "x $(echo a \\\n&& npm run test)"',
			],
			[
				'echo "$(echo "y \\\n z"; timeout 590 npm run test)"',
				'echo "$(echo "y \\\n z"; npm run test)"',
			],
			['echo "x $(timeout 590 \\\nnpm run test)"', 'echo "x $(npm run test)"'],
			[
				'timeout 590 npm run test -- -t "$(timeout 590 \\\nnpm run test)"',
				'npm run test -- -t "$(npm run test)"',
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("fences a re-issue spanning lines, with a fence its own backticks cannot close, and leaves a one-line re-issue inline (#6705)", () => {
		expect(cutFixLine(readDenyReason("timeout 590 npm run \\\ntest"))).toBe(
			"Run instead, in the foreground with the Bash tool's `timeout: 15000`:\n```\nnpm run \\\ntest\n```",
		);
		const body = "```";
		expect(
			cutFixLine(readDenyReason(`${heredocWrite(body)}\nnpm run test &`)),
		).toBe(
			`Run instead, in the foreground with the Bash tool's \`timeout: 15000\`:\n\`\`\`\`\n${heredocWrite(body)}\nnpm run test\n\`\`\`\``,
		);
		for (const [command, fix] of [
			["\ntimeout 590 npm run test", "\nnpm run test"],
			['timeout 590 npm run test -- -t "a\rb"', 'npm run test -- -t "a\rb"'],
		])
			expect(cutFixLine(readDenyReason(command)), command).toBe(
				`Run instead, in the foreground with the Bash tool's \`timeout: 15000\`:\n\`\`\`\n${fix}\n\`\`\``,
			);
		for (const command of [
			"timeout 590 npm run test",
			"timeout 590 npm run test\n",
		])
			expect(cutFixLine(readDenyReason(command)), command).toBe(
				`Run instead, in the foreground with the Bash tool's \`timeout: 15000\`: ${command.replace(/^timeout 590 /, "")}`,
			);
	});

	it("re-issues an edit overlapping another as typed, and logs it (#5890)", () => {
		const command =
			'timeout 590 npm run test -- -t "$(timeout 590 npm run test)"  --queue';
		const { reason, logs } = readLoggedDeny(command);
		expect(logs).toContain(
			"a timed launch has no place of its own in the typed command — the deny re-issues it as typed",
		);
		expect(reason.split("\n")[0]).toContain("timeout 590");
	});

	it("re-issues a timed script as one single-quoted word where its own quotes cannot hold the rewrite (#5874)", () => {
		for (const [command, fix] of [
			[
				'flock /l -c "timeout 590 npm run test -- -t \\"a b\\""',
				`flock /l -c 'npm run test -- -t "a b"'`,
			],
			["watch timeout 590 npm run test", "watch 'npm run test'"],
			["flock /l -c $'timeout 590 npm run test'", "flock /l -c 'npm run test'"],
			[
				"flock /l -c $'echo \\'x\\'; timeout 590 npm run test'",
				"flock /l -c 'echo '\\''x'\\''; npm run test'",
			],
			[
				`watch 'flock /m -c "timeout 590 npm run test -- -t \\"a\\""'`,
				`watch 'flock /m -c '\\''npm run test -- -t "a"'\\'''`,
			],
			['watch "timeout 590 npm run" test', "watch 'npm run test'"],
			[
				'flock /l -c "timeout 590 npm"" run test"',
				"flock /l -c 'npm run test'",
			],
			[
				'flock /l -c "echo \\$X; timeout 590 npm run test"',
				"flock /l -c 'echo $X; npm run test'",
			],
			[
				`flock /l -c "echo \\"it's\\"; timeout 590 npm run test &"`,
				`flock /l -c 'echo "it'\\''s"; npm run test'`,
			],
			[
				'flock /l -c "flock /m -c \\"timeout 590 npm run test\\""',
				`flock /l -c 'flock /m -c "npm run test"'`,
			],
			[
				'timeout -s "KILL" 5 flock /l -c "echo \\"x\\"; timeout 590 npm run test &"',
				`flock /l -c 'echo "x"; npm run test'`,
			],
			[
				`flock /l -c 'flock /m -c "echo \\"hi\\"; timeout 590 npm run test &"'`,
				`flock /l -c 'flock /m -c '\\''echo "hi"; npm run test'\\'''`,
			],
			[
				'WFC_SUITE_DETACH=1 flock /l -c "echo \\"x\\"; timeout 590 npm run test &"',
				`WFC_SUITE_DETACH=1 flock /l -c 'echo "x"; npm run test &'`,
			],
		])
			expect(readFix(command), command).toBe(fix);
	});

	it("reads a typed timeout over a script whose launch is not its first command (#5874)", () => {
		expect(readFix('timeout 5 flock /l -c "echo x; npm run test"')).toBe(
			'flock /l -c "echo x; npm run test"',
		);
	});

	it.each([
		'WFC_SUITE_TIMEOUT=1 flock /l -c "timeout 590 npm run test"',
		'flock /l -c "WFC_SUITE_TIMEOUT=1 timeout 590 npm run test"',
		'flock /l -c "timeout 60 pytest"',
	])("passes a script's escaped or bounded timed launch: `%s`", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it("leaves a timed script holding an expansion it cannot re-quote unjudged, and logs it", () => {
		const { output, logs } = runCore(
			"guard-suite-background",
			buildToolCall("Bash", {
				command: 'flock /l -c "echo \\"x\\" $Y; timeout 590 npm run test"',
			}),
			{ root: dir },
		);
		expect(output).toBeNull();
		expect(logs).toContain(
			"the timed script carries an expansion the re-issue cannot re-quote — its launch is left unjudged",
		);
	});

	it("says why the shell timeout is refused and names its escape", () => {
		const reason = readDenyReason("timeout 590 npm run test");
		expect(reason).toContain("This suite is WRAPPED IN A SHELL `timeout`");
		expect(reason).toContain("no pass/fail marker");
		expect(reason).toContain("`--queue` too");
		expect(reason).toContain("WFC_SUITE_TIMEOUT=1");
		expect(reason).not.toContain("DETACHED INSIDE THE SHELL");
		const both = readDenyReason("timeout 590 npm run test &");
		expect(both).toContain("DETACHED INSIDE THE SHELL");
		expect(both).toContain("WRAPPED IN A SHELL");
	});

	it("records the timeout limb in the guard registry", () => {
		const env = fs.readFileSync(
			path.resolve(__dirname, "../../docs/environment.md"),
			"utf8",
		);
		const region = env
			.split("<!-- guard-registry:begin -->")
			.slice(1)
			.map((r) => r.split("<!-- guard-registry:end -->")[0])
			.join("\n");
		const entry = region
			.split("\n")
			.find((l) => l.includes("wrapped in a shell `timeout N`"));
		expect(entry).toBeDefined();
		for (const needle of [
			"**Enforced** (#1186",
			"`scripts/guard-dispatch.js`",
			"`WFC_SUITE_TIMEOUT=<non-empty>`",
		])
			expect(entry, needle).toContain(needle);
	});
});

describe("a queued suite detached from a session in its own worktree (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	const Plain = JSON.stringify({ scripts: { test: "vitest run" } });
	const wrappedScript = JSON.stringify({
		scripts: { test: "node scripts/run-vitest.js" },
	});
	const queuedVerdict = () =>
		runCore(
			"guard-suite-background",
			buildToolCall("Bash", {
				command: "node scripts/queue-run.js -- npm run test &",
			}),
			{ root: at.main, worktree: at.worktree },
		).output?.permissionDecision;

	it("refuses it where the worktree's test script skips run-vitest.js, so the queue takes it", () => {
		fs.writeFileSync(path.join(at.worktree, "package.json"), Plain);
		fs.writeFileSync(path.join(at.main, "package.json"), wrappedScript);
		expect(queuedVerdict()).toBe("deny");
	});

	it("reads no suite where the worktree's test script runs run-vitest.js, whatever the main checkout's says", () => {
		fs.writeFileSync(path.join(at.worktree, "package.json"), wrappedScript);
		fs.writeFileSync(path.join(at.main, "package.json"), Plain);
		expect(queuedVerdict()).toBeUndefined();
	});

	it.each(["sh scripts/test.sh &", "scripts/test.sh > out.log 2>&1 &"])(
		"refuses the declared shell runner detached as `%s` (#8405)",
		(command) => {
			const detached = () =>
				runCore("guard-suite-background", buildToolCall("Bash", { command }), {
					root: at.main,
					worktree: at.worktree,
				}).output?.permissionDecision;
			expect(detached()).toBeUndefined();
			writeHostConfig(at.main, { suiteRunners: ["scripts/test.sh"] });
			expect(detached()).toBe("deny");
		},
	);

	it("counts the suite runners the host root declares, not the worktree's (#4274)", () => {
		const declare = (root: string, runners: string[]) =>
			writeHostConfig(root, { suiteRunners: runners });
		const detached = () =>
			runCore(
				"guard-suite-background",
				buildToolCall("Bash", { command: "node scripts/build-site.js &" }),
				{ root: at.main, worktree: at.worktree },
			).output?.permissionDecision;
		declare(at.worktree, ["scripts/build-site.js"]);
		declare(at.main, []);
		expect(detached()).toBeUndefined();
		declare(at.main, ["scripts/build-site.js"]);
		expect(detached()).toBe("deny");
	});
});

describe("the package.json a queued run's npm script is read from (#6930)", () => {
	const repoWith = (test: string) =>
		defineTemplate((root) => {
			execFileSync("git", ["init", "-q", "-b", "main", "."], { cwd: root });
			fs.writeFileSync(
				path.join(root, "package.json"),
				JSON.stringify({ scripts: { test } }),
			);
		});
	const plainRepo = repoWith("vitest run");
	const wrappedRepo = repoWith("node scripts/run-vitest.js");
	let plain: string;
	let wrapped: string;
	beforeEach(() => {
		plain = plainRepo.instantiate(path.join(dir, "plain"));
		wrapped = wrappedRepo.instantiate(path.join(dir, "wrapped"));
	});

	const queued = (command: string, cwd: string) =>
		runCore("guard-suite-background", buildToolCall("Bash", { command }), {
			root: cwd,
		}).output?.permissionDecision;

	it("is the one a leading cd moves to, from a shell in a wrapper tree", () => {
		expect(
			queued(
				`cd ${plain} && node scripts/queue-run.js -- npm run test &`,
				wrapped,
			),
		).toBe("deny");
	});

	it("is the one a leading cd moves to, from a shell in a plain-vitest tree", () => {
		expect(
			queued(
				`cd ${wrapped} && node scripts/queue-run.js -- npm run test &`,
				plain,
			),
		).toBeUndefined();
	});

	it("is the nearest one up from a subfolder, as npm finds it", () => {
		const sub = path.join(plain, "scripts");
		fs.mkdirSync(sub);
		expect(queued("node scripts/queue-run.js -- npm run test &", sub)).toBe(
			"deny",
		);
	});

	it("is the call's own where the cd's target is unknown", () => {
		const command =
			'cd "$(mktemp -d)" && node scripts/queue-run.js -- npm run test &';
		expect(queued(command, plain)).toBe("deny");
		expect(queued(command, wrapped)).toBeUndefined();
	});

	it("is any of the folders a conditional cd may leave the run in", () => {
		expect(
			queued(
				`x && cd ${wrapped}; node scripts/queue-run.js -- npm run test &`,
				plain,
			),
		).toBeUndefined();
	});

	it("is the one a script body's own move reaches, taken once from the folder its shell starts in", () => {
		const sub = path.join(dir, "sub");
		fs.mkdirSync(path.join(sub, "sub"), { recursive: true });
		const write = (at: string, test: string) =>
			fs.writeFileSync(
				path.join(at, "package.json"),
				JSON.stringify({ scripts: { test } }),
			);
		write(sub, "vitest run");
		write(path.join(sub, "sub"), "node scripts/run-vitest.js");
		for (const move of ["cd sub &&", "env -C sub"])
			expect(
				queued(
					`bash -c '${move} node scripts/queue-run.js -- npm run test &'`,
					dir,
				),
				move,
			).toBe("deny");
	});

	it("is the one a script body's shell starts in", () => {
		expect(
			queued(
				`cd ${plain} && bash -c 'node scripts/queue-run.js -- npm run test &'`,
				wrapped,
			),
		).toBe("deny");
	});
});

describe("its deliberate limits", () => {
	it("leaves a launch in a shell's heredoc unjudged", () => {
		expect(verdict(["bash <<'EOF'", "npm run test &", "EOF"].join("\n"))).toBe(
			"allow",
		);
	});

	it.each([
		"echo 'npm run test' | at now",
		"systemd-run --user npm run test",
		"tmux new-session -d 'npm run test'",
	])("passes a detachment through `%s` unseen", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it("passes a suite run by a shell function called with `&` unseen", () => {
		expect(verdict("f() { npm run test; }; f &")).toBe("allow");
	});

	it("reads an `&` in the second of two heredocs opened on one line as body", () => {
		expect(
			verdict(["cat <<A <<B", "a", "A", "b &", "B", "npm run test"].join("\n")),
		).toBe("allow");
	});

	it("refuses a subagent's detached suite as it refuses the session's", () => {
		const out = runCore(
			"guard-suite-background",
			{
				session_id: "test",
				agent_id: "sub",
				hook_event_name: "PreToolUse",
				tool_name: "Bash",
				tool_input: { command: "npm run test &" },
			},
			{ root: dir },
		).output;
		expect(out?.permissionDecision).toBe("deny");
	});

	describe("a subagent's snapshot run (#5724)", () => {
		const reasonFor = (command: string, agent?: string) =>
			runCore(
				"guard-suite-background",
				{
					session_id: "test",
					...(agent === undefined ? {} : { agent_id: agent }),
					hook_event_name: "PreToolUse",
					tool_name: "Bash",
					tool_input: { command },
				},
				{ root: dir },
			).output?.permissionDecisionReason ?? "";

		it("tells a subagent to hold its turn on the moved run", () => {
			const lines = reasonFor("npm run test &", "sub").split("\n");
			expect(lines[0]).toBe(`${SNAPSHOT_OPENER}npm run test`);
			expect(lines[1]).toMatch(
				/^Past 15 s the run moves to the background; then wait inside the turn — /,
			);
			expect(lines[1]).toContain("`node scripts/in-flight-runs.js wait`");
			expect(lines[1]).toContain("re-run on `CEILING`");
		});

		it.each([
			["npm run test &", ". A "],
			["timeout 300 npm run test", ". If "],
		])(
			"tells the parent's snapshot run `%s` to keep working on independent work before ending its turn",
			(command, next) => {
				const reason = reasonFor(command);
				expect(reason.split("\n")[0]).toBe(`${SNAPSHOT_OPENER}npm run test`);
				expect(reason).not.toContain("Past 15 s");
				expect(reason).not.toContain("You are a subagent");
				expect(reason).toContain(
					`keep working on independent work; with none left, end the turn with NO tool call, or in a background job hold it on \`node scripts/in-flight-runs.js wait\` in the foreground with \`timeout: 600000\`${next}`,
				);
			},
		);

		it("tells a subagent's held 600000 run to wait inside the turn", () => {
			const reason = reasonFor("npm run test -- --full=x &", "sub");
			expect(reason.split("\n")[0]).toBe(
				`${HELD_OPENER}npm run test -- --full=x`,
			);
			expect(reason).not.toContain("Past 15 s");
			expect(reason).toContain("and notifies: then wait inside the turn — ");
			expect(reason).toContain("since nothing wakes you to resume it. A ");
		});

		it.each([
			"npm run test &",
			"timeout 300 npm run test",
			"timeout 300 npm run test -- --full=x &",
		])("never tells a subagent to end its turn on `%s`", (command) => {
			expect(reasonFor(command, "sub")).not.toContain("end the turn");
		});

		it("tells a subagent's detached snapshot run to hold its turn", () => {
			expect(reasonFor("npm run test &", "sub")).toContain(
				"and notifies: then hold your turn on it as the line above says, never ending it. A ",
			);
		});

		it("gives the parent's held run the shared waiting instruction", () => {
			const reason = reasonFor("timeout 300 npm run test -- --full=x &");
			expect(reason).toContain(`and notifies: then wait. ${PARENT_WAIT} A `);
			expect(reason).toContain(`and you wait. ${PARENT_WAIT} If `);
		});
	});

	it("honours one segment's detach escape for the whole command", () => {
		expect(verdict("WFC_SUITE_DETACH=1 npm run test; npm run test:py &")).toBe(
			"allow",
		);
	});

	it.each([
		"timeout 60 pytest",
		"timeout 60 node --test",
		"env -S 'timeout 590 npm run test'",
	])("reads no shell timeout on `%s`", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it.each([
		'flock /l --command="timeout 590 npm run test"',
		'flock /l -xc "timeout 590 npm run test"',
	])(
		"reads no shell timeout in a script the walk hands no launch from: `%s`",
		(command) => {
			expect(verdict(command)).toBe("allow");
		},
	);

	it.each([
		'flock /l -c "echo \\"x\\" $Y; timeout 590 npm run test"',
		"watch timeout 590 npm run test -- $X",
	])(
		"reads no shell timeout in a script holding an expansion the re-issue cannot re-quote: `%s`",
		(command) => {
			expect(verdict(command)).toBe("allow");
		},
	);

	it("re-joins a timed segment's words on single spaces", () => {
		expect(readDenyReason("timeout 590 npm  run   test").split("\n")[0]).toBe(
			`${SNAPSHOT_OPENER}npm run test`,
		);
	});
});
