// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { decline, setPendingConsent } from "./lib/adopter-consent.js";
import { renderHookShim } from "./lib/adopter-skeleton.js";
import { errorLog } from "./lib/arbiter-core.js";
import { gateRepoName, gateRunLogPath } from "./lib/gate-seat.js";
import { defineKeyedTemplate } from "./lib/git-fixture.js";
import { SPENT_MS } from "./lib/hook-deadline.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { adopterFixtures, writeJson } from "./lib/plugin-state-testkit.js";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";
import { appendStepsOwed, declineStepOwed } from "./lib/steps-owed.js";

const SCRIPT = path.join(__dirname, "guard-plugin-gap.js");
const PAYLOAD = JSON.stringify({
	hook_event_name: "SessionStart",
	source: "startup",
});
const fixture = adopterFixtures("wfc-guard-plugin-gap-");

function report({
	root,
	pluginRoot,
	configDir,
	env = {},
}: {
	root: string;
	pluginRoot?: string;
	configDir: string;
	env?: Record<string, string>;
}): string | null {
	const r = runInProcess(SCRIPT, [], {
		stdin: PAYLOAD,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: root,
			CLAUDE_PLUGIN_ROOT: pluginRoot,
			CLAUDE_CONFIG_DIR: configDir,
			WORKFLOW_CORE_DIR: undefined,
			WORKFLOW_CORE_CHECKOUT: undefined,
			WFC_CLAUDE_CONFIG_A: configDir,
			WFC_CLAUDE_CONFIG_B: configDir,
			WFC_CLAUDE_CONFIG_C: configDir,
			...env,
		},
	});
	expect(r.status).toBe(0);
	if (r.stdout === "") return null;
	return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
}

describe("guard-plugin-gap.js's report (#243)", () => {
	it("prints nothing where both gaps are closed", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.8",
			installedVersion: "1.1.8",
			supplyTag: "v1.1.8",
		});

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("names the gap, the exact command, all three records and the rule id", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain("supply behind pin");
		expect(text).toContain("install behind supply");
		expect(text).toContain(
			"claude plugin marketplace add <url>#v1.1.11 --scope project",
		);
		expect(text).toContain(
			"claude plugin install workflow-core@wc -y --scope project",
		);
		expect(text).toContain(
			"claude plugin update workflow-core@wc --scope project -y",
		);
		expect(text).toContain("pin is v1.1.11, supply is on main, running 1.1.8.");
		expect(text).toContain("THE THREE `claude` CALLS ARE ONE SEQUENCE");
		expect(text).toContain("THE COMMITTED PIN IS THE CONSENT TOKEN");
		expect(text).toContain(`${pluginRoot}/scripts/adopter-consent.js accept`);
		expect(text).toContain(`${pluginRoot}/scripts/adopter-consent.js decline`);
		expect(text).toContain("this session's to run, not the founder's");
		expect(text).not.toContain("priced yes/no");
		expect(text).toMatch(
			/walks the migration notes in this session[^\n]*\n {2}node scripts\/(lib\/resolve-core\.js scripts\/)?upgrade\.js$/m,
		);
	});

	it("stays silent for a repo+tag the founder already declined (#245)", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		decline(root, "v1.1.11", { configDir });

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("still reports a different tag in the same repo (#245)", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		decline(root, "v1.1.12", { configDir });

		expect(report({ root, pluginRoot, configDir })).not.toBeNull();
	});

	it("gives no report for a directory-sourced adopter", () => {
		const { root, pluginRoot, configDir } = fixture({ pinSource: "directory" });
		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("prints nothing and exits 0 on a clean adopter", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.8",
			installedVersion: "1.1.8",
			supplyTag: "v1.1.8",
		});

		const r = runInProcess(SCRIPT, [], {
			stdin: PAYLOAD,
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: root,
				CLAUDE_PLUGIN_ROOT: pluginRoot,
				CLAUDE_CONFIG_DIR: configDir,
			},
		});
		expect(r.stdout).toBe("");
		expect(r.status).toBe(0);
	});

	it("fails open on a fault: exit 0, no envelope, the fault logged for check:guard-errors (#5868)", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		const preload = path.join(root, "throw-plugin-state.js");
		fs.writeFileSync(
			preload,
			`require(${JSON.stringify(path.join(__dirname, "lib", "plugin-state.js"))}).readPluginState = () => { throw new Error("planted plugin-state fault"); };\n`,
		);
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			["--require", preload, SCRIPT],
			{
				encoding: "utf8",
				input: PAYLOAD,
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: root,
					CLAUDE_PLUGIN_ROOT: pluginRoot,
					CLAUDE_CONFIG_DIR: configDir,
				},
			},
		);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
		vi.stubEnv("CLAUDE_PROJECT_DIR", root);
		expect(fs.readFileSync(errorLog(), "utf8")).toMatch(
			/\tguard-plugin-gap\.js\t.*planted plugin-state fault/,
		);
	});
});

describe("guard-plugin-gap.js's corrected reporting (#251)", () => {
	it("names the running version, not the supply's ref, as what install behind supply is behind", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			installedVersion: "1.1.8",
			supplyTag: "v1.1.11",
		});

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain("workflow-core: install behind supply —");
		expect(text).not.toContain("marketplace add <url>#v1.1.11");
		expect(text).toContain(
			"pin is v1.1.11, supply is on v1.1.11, running 1.1.8.",
		);
	});

	it("substitutes the pin's real clone url into the marketplace add command", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			pinUrl: "https://example.invalid/wfc.git",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});

		expect(report({ root, pluginRoot, configDir })).toContain(
			"claude plugin marketplace add https://example.invalid/wfc.git#v1.1.11 --scope project",
		);
	});

	it("gives no report for a branch-pinned adopter", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "main",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("says materialised but not yet live, with no command and no consent question", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			installedVersion: "1.1.11",
			loadedVersion: "1.1.8",
			supplyTag: "v1.1.11",
		});

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain("materialised but not yet live");
		expect(text).toContain(
			"1.1.11 is installed, this session is running 1.1.8",
		);
		expect(text).not.toContain("claude plugin");
		expect(text).not.toContain("adopter-consent.js");
	});

	it("names the in-session walk where the install is at the pin and the accepted walk has not landed (#5286)", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			installedVersion: "1.1.11",
			supplyTag: "v1.1.11",
		});
		setPendingConsent(root, "v1.1.11", { configDir });
		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain("its migration walk has not landed");
		expect(text).toMatch(/upgrade\.js$/m);
		decline(root, "v1.1.11", { configDir });
		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	const walked = (root: string, walkedTo: string, commit: boolean) => {
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: root, stdio: "ignore" });
		git("init", "-q");
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify({ walkedTo }),
		);
		if (!commit) return;
		git("add", ".claude/workflow-core.json");
		git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "walk");
	};

	it.each([
		["at", "v1.1.11", true, false],
		["past", "v1.2.0", true, false],
		["short of", "v1.1.10", true, true],
		["uncommitted at", "v1.1.11", false, true],
	])(
		"against the #5286 case, names the walk only where the committed walkedTo is not at or past the pin: walkedTo %s it (#6028)",
		(_, walkedTo, commit, named) => {
			const { root, pluginRoot, configDir } = fixture({
				pinRef: "v1.1.11",
				installedVersion: "1.1.11",
				supplyTag: "v1.1.11",
			});
			setPendingConsent(root, "v1.1.11", { configDir });
			walked(root, walkedTo, commit);
			const text = report({ root, pluginRoot, configDir }) ?? "";
			expect(text.includes("its migration walk has not landed")).toBe(named);
		},
	);
});

describe("guard-plugin-gap.js leaves an install at its pin alone (#747)", () => {
	it("prints nothing over a supply on another adopter's older tag", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.3.2",
			installedVersion: "1.3.2",
			supplyTag: "v1.3.1",
		});
		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("still names supply behind pin and all three commands where the install is behind too", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.3.2",
			installedVersion: "1.3.1",
			supplyTag: "v1.3.1",
		});
		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain("supply behind pin");
		expect(text).toContain("marketplace add <url>#v1.3.2 --scope project");
		expect(text).toContain("claude plugin install workflow-core@wc");
		expect(text).toContain("claude plugin update workflow-core@wc");
	});
});

describe("guard-plugin-gap.js names the previous pin for a rollback (#7899)", () => {
	const settingsAt = (ref: string, extra: object = {}) =>
		JSON.stringify(
			{
				enabledPlugins: { "workflow-core@wc": true },
				extraKnownMarketplaces: { wc: { source: { source: "url", ref } } },
				...extra,
			},
			null,
			2,
		);
	const stepText = (step: string, i: number) => {
		const [ref, touch] = step.split("+");
		if (ref === "gone") return null;
		if (ref === "broken") return '{ "ref": ';
		return settingsAt(ref, touch ? { env: { n: String(i) } } : {});
	};
	const history = defineKeyedTemplate(({ pins }: { pins: string }) => (dir) => {
		const git = (...args: string[]) =>
			execFileSync(
				"git",
				["-c", "user.email=a@a", "-c", "user.name=a", ...args],
				{ cwd: dir, stdio: "ignore" },
			);
		git("init", "-q", "-b", "main");
		const file = path.join(dir, ".claude", "settings.json");
		for (const [i, step] of pins.split(" ").entries()) {
			const text = stepText(step, i);
			if (text === null) git("rm", "-q", ".claude/settings.json");
			else {
				fs.mkdirSync(path.dirname(file), { recursive: true });
				fs.writeFileSync(file, text);
				git("add", ".claude/settings.json");
			}
			git("commit", "-q", "-m", `step ${i}`);
		}
	});
	const withHistory = (pins: string, pinRef = "v1.1.11") => {
		const made = fixture({
			pinRef,
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		history.instantiate(made.root, { pins });
		writeJson(
			path.join(made.root, ".claude", "settings.json"),
			JSON.parse(settingsAt(pinRef)),
		);
		return report(made);
	};
	const line = (ref: string) =>
		`The previous pin was ${ref}: to roll back, revert the commit that moved the pin`;

	it("names the pin before the commit that last moved it, past a commit that left the pin alone", () => {
		expect(withHistory("v1.1.8 v1.1.11 v1.1.11+env")).toContain(line("v1.1.8"));
	});

	it("walks past a commit whose settings do not parse", () => {
		expect(withHistory("v1.1.8 broken v1.1.11")).toContain(line("v1.1.8"));
	});

	it("names the pin before the commit that last moved it, past a commit that deleted the settings file (#8075)", () => {
		expect(withHistory("v1.1.8 gone v1.1.11")).toContain(line("v1.1.8"));
	});

	it("prints the materialise sequence for the previous pin, not the current one (#8075)", () => {
		const text = withHistory("v1.1.8 v1.1.11") ?? "";
		const tail = text.slice(text.indexOf(line("v1.1.8")));
		expect(tail).toContain(
			"claude plugin marketplace add <url>#v1.1.8 --scope project",
		);
		expect(tail).toContain("claude plugin install workflow-core@");
	});

	it("names no previous pin where the last move was itself a rollback (#8075)", () => {
		const text = withHistory("v1.1.11 v1.1.12 v1.1.11");
		expect(text).toContain("supply behind pin");
		expect(text).not.toContain("previous pin");
	});

	it("names no previous pin where the pin was set only once", () => {
		const text = withHistory("v1.1.11");
		expect(text).toContain("supply behind pin");
		expect(text).not.toContain("previous pin");
	});

	it("names no previous pin where the pin's move is not yet committed", () => {
		const text = withHistory("v1.1.8 v1.1.11", "v1.1.12");
		expect(text).toContain("supply behind pin");
		expect(text).not.toContain("previous pin");
	});
});

describe("guard-plugin-gap.js predicts the #258 ref conflict (#318)", () => {
	function declareUserScope(
		configDir: string,
		marketplace: string,
		source: Record<string, unknown>,
	) {
		writeJson(path.join(configDir, "settings.json"), {
			extraKnownMarketplaces: { [marketplace]: { source } },
		});
	}

	it("names the conflicting ref and the fix, alongside the ordinary gap report", () => {
		const { root, pluginRoot, configDir, marketplace } = fixture({
			pinRef: "v1.1.11",
			pinUrl: "https://example.invalid/wfc.git",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		declareUserScope(configDir, marketplace, {
			source: "url",
			url: "https://example.invalid/wfc.git",
			ref: "v1.1.8",
		});

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain("supply behind pin");
		expect(text).toContain("This rotation is predicted to be refused");
		expect(text).toContain('already declare "wc" at ref v1.1.8');
		expect(text).toContain("rotating it to v1.1.11 under the same name (#258)");
		expect(text).toContain("reconcile the two declarations by hand first");
	});

	it("names a missing user-scope ref as tracking the default branch", () => {
		const { root, pluginRoot, configDir, marketplace } = fixture({
			pinRef: "v1.1.11",
			pinUrl: "https://example.invalid/wfc.git",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		declareUserScope(configDir, marketplace, {
			source: "url",
			url: "https://example.invalid/wfc.git",
		});

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain(
			"at ref (none — tracks the default branch), and the CLI refuses",
		);
	});

	it("stays silent where user scope and the pin agree", () => {
		const { root, pluginRoot, configDir, marketplace } = fixture({
			pinRef: "v1.1.11",
			pinUrl: "https://example.invalid/wfc.git",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		declareUserScope(configDir, marketplace, {
			source: "url",
			url: "https://example.invalid/wfc.git",
			ref: "v1.1.11",
		});

		expect(report({ root, pluginRoot, configDir })).not.toContain(
			"predicted to be refused",
		);
	});

	it("names the remove step for a user-scope directory declaration (#342)", () => {
		const { root, pluginRoot, configDir, marketplace } = fixture({
			pinRef: "v1.1.11",
			pinUrl: "https://example.invalid/wfc.git",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		declareUserScope(configDir, marketplace, {
			source: "directory",
			path: "/some/dir",
		});

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain("This rotation is predicted to be refused");
		expect(text).toContain(`declare "wc" as a directory source`);
		expect(text).toContain("claude plugin marketplace remove wc");
		expect(text).toContain("then run the commands above");
		expect(text).not.toContain("edit user scope's ref");
	});

	it("stays silent where no gap is open, even with a conflicting user-scope ref", () => {
		const { root, pluginRoot, configDir, marketplace } = fixture({
			pinRef: "v1.1.8",
			pinUrl: "https://example.invalid/wfc.git",
			installedVersion: "1.1.8",
			supplyTag: "v1.1.8",
		});
		declareUserScope(configDir, marketplace, {
			source: "url",
			url: "https://example.invalid/wfc.git",
			ref: "v1.1.0",
		});

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});
});

describe("guard-plugin-gap.js surfaces stepsOwed (#248)", () => {
	it("names an owed step and its clear command even with both gaps closed", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.8",
			installedVersion: "1.1.8",
			supplyTag: "v1.1.8",
		});
		appendStepsOwed(root, "v1.1.8", [{ type: "act", text: "do a thing" }]);

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain("1 step owed from a prior walk");
		expect(text).toContain("[act] (v1.1.8) do a thing");
		expect(text).toContain(
			`node ${pluginRoot}/scripts/steps-owed.js clear v1.1.8 act 'do a thing'`,
		);
	});

	it("prints both a decline and a clear command for an undeclined choice", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.8",
			installedVersion: "1.1.8",
			supplyTag: "v1.1.8",
		});
		appendStepsOwed(root, "v1.1.8", [{ type: "choice", text: "pick one" }]);

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain(
			`node ${pluginRoot}/scripts/steps-owed.js decline v1.1.8 'pick one'`,
		);
		expect(text).toContain(
			`node ${pluginRoot}/scripts/steps-owed.js clear v1.1.8 choice 'pick one'`,
		);
	});

	it("prints commands whose arguments survive a paste through bash verbatim (#430)", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.8",
			installedVersion: "1.1.8",
			supplyTag: "v1.1.8",
		});
		const text =
			"set `worktree.bgIsolation` to $HOME's `true`, then \\ $(exit 1)";
		appendStepsOwed(root, "v1.1.9", [{ type: "choice", text }]);

		const printed = report({ root, pluginRoot, configDir }) ?? "";
		const commands = printed
			.split("\n")
			.filter((l) => l.startsWith("    node "))
			.map((l) => l.trim().slice("node ".length));
		expect(commands).toHaveLength(2);
		const parseShellArgv = (cmd: string) =>
			execFileSync("bash", ["-c", `printf '%s\\0' ${cmd}`], {
				encoding: "utf8",
			})
				.split("\0")
				.slice(0, -1);
		const cli = `${pluginRoot}/scripts/steps-owed.js`;
		expect(parseShellArgv(commands[0])).toEqual([
			cli,
			"decline",
			"v1.1.9",
			text,
		]);
		expect(parseShellArgv(commands[1])).toEqual([
			cli,
			"clear",
			"v1.1.9",
			"choice",
			text,
		]);
	});

	it("never re-surfaces a declined choice", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.8",
			installedVersion: "1.1.8",
			supplyTag: "v1.1.8",
		});
		appendStepsOwed(root, "v1.1.8", [{ type: "choice", text: "pick one" }]);
		declineStepOwed(root, { tag: "v1.1.8", text: "pick one" });

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("surfaces owed steps even with no open gap and stays paired with the version-gap report", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		appendStepsOwed(root, "v1.1.9", [{ type: "notice", text: "fyi" }]);

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain("supply behind pin");
		expect(text).toContain("[notice] (v1.1.9) fyi");
	});

	it("still surfaces owed steps where the pin's own gap was declined (#245)", () => {
		const { root, pluginRoot, configDir } = fixture({
			pinRef: "v1.1.11",
			installedVersion: "1.1.8",
			supplyBranch: "main",
		});
		decline(root, "v1.1.11", { configDir });
		appendStepsOwed(root, "v1.1.9", [{ type: "notice", text: "fyi" }]);

		const text = report({ root, pluginRoot, configDir });
		expect(text).not.toContain("supply behind pin");
		expect(text).toContain("[notice] (v1.1.9) fyi");
	});
});

describe("guard-plugin-gap.js re-reads a declined choice's revisit condition (#7428)", () => {
	const revisit = {
		figure: "gate-run-recent-max-s",
		over: 60,
		source: "workflow-core#5469",
	};
	const declinedWithRuns = (runS: number) => {
		const at = fixture({
			pinRef: "v1.1.8",
			installedVersion: "1.1.8",
			supplyTag: "v1.1.8",
		});
		execFileSync("git", ["init", "-q"], { cwd: at.root });
		const log = gateRunLogPath(at.root);
		if (log === null) throw new Error("no gate log path");
		const row = JSON.stringify({
			at: "2026-12-09T00:00:00Z",
			repo: gateRepoName(at.root),
			command: "sh test.sh",
			runS,
			outcome: "pass",
		});
		fs.writeFileSync(log, new Array(5).fill(row).join("\n"));
		appendStepsOwed(at.root, "v3.0.0", [{ type: "choice", text: "canary" }]);
		declineStepOwed(at.root, { tag: "v3.0.0", text: "canary", revisit });
		return at;
	};
	const configOf = (root: string) =>
		path.join(root, ".claude/workflow-core.json");

	it("stays silent while the figure is at or under its threshold", () => {
		expect(report(declinedWithRuns(60))).toBeNull();
	});

	it("names the choice, the reading, the ruling and both routes once the figure is over", () => {
		const at = declinedWithRuns(103);
		const text = report(at) ?? "";
		const cli = `${at.pluginRoot}/scripts/steps-owed.js`;
		expect(text).toContain("revisit condition is met");
		expect(text).toContain("[choice] (v3.0.0) canary");
		expect(text).toContain(
			"gate-run-recent-max-s is 103, over the 60 that workflow-core#5469 set",
		);
		expect(text).toContain(`node ${cli} clear v3.0.0 choice canary`);
		expect(text).toContain(
			`node ${cli} decline v3.0.0 canary --revisit gate-run-recent-max-s --over <number> --source <ruling>`,
		);
	});

	it("says so, with a placeholder figure to re-decline under, where the revisit names a figure this plugin does not read", () => {
		const at = declinedWithRuns(10);
		const cfg = JSON.parse(fs.readFileSync(configOf(at.root), "utf8"));
		cfg.stepsOwed[0].revisit.figure = "retired-figure";
		fs.writeFileSync(configOf(at.root), JSON.stringify(cfg));
		const text = report(at) ?? "";
		expect(text).toContain(
			'its revisit names "retired-figure", a figure this plugin does not read',
		);
		expect(text).toContain("--revisit <figure> --over <number>");
	});

	it("says the ruling's condition goes unchecked where the figure's log cannot be read", () => {
		const at = declinedWithRuns(10);
		const log = gateRunLogPath(at.root) ?? "";
		fs.rmSync(log);
		fs.mkdirSync(log);
		expect(report(at)).toContain(
			"workflow-core#5469's condition goes unchecked",
		);
	});

	it("reports nothing of stepsOwed where the config does not parse", () => {
		const at = declinedWithRuns(103);
		fs.writeFileSync(configOf(at.root), "{not json");
		expect(report(at)).toBeNull();
	});
});

const closed = {
	pinRef: "v1.1.8",
	installedVersion: "1.1.8",
	supplyTag: "v1.1.8",
};

describe("guard-plugin-gap.js checks each pre-#1839 hook's WFC_PLUGIN_ROOT (#1168)", () => {
	const installHooks = (root: string, at: string, hooks: string[]) => {
		fs.mkdirSync(path.join(root, ".husky"), { recursive: true });
		for (const hook of hooks)
			fs.writeFileSync(
				path.join(root, ".husky", hook),
				`#!/usr/bin/env sh\n# header\nWFC_PLUGIN_ROOT="${at}"\nexport WFC_PLUGIN_ROOT\n`,
			);
	};

	it("FAILs a hook root that no longer exists, naming the hooks and the repoint command", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		const gone = path.join(path.dirname(pluginRoot), "cache", "1.1.12");
		installHooks(root, gone, ["pre-commit", "pre-push"]);

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain(
			`FAIL: .husky/pre-commit, .husky/pre-push run from ${gone}, which no longer exists`,
		);
		expect(text).toContain("this repo cannot commit");
		expect(text).toContain(
			`node ${pluginRoot}/scripts/upgrade.js --root ${root} --plugin-root ${pluginRoot}`,
		);
		expect(text).not.toContain("WARN:");
	});

	it("WARNs a hook root that exists but is not the running one, naming both versions", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		const older = path.join(path.dirname(pluginRoot), "cache", "1.1.5");
		writeJson(path.join(older, ".claude-plugin", "plugin.json"), {
			version: "1.1.5",
		});
		installHooks(root, older, ["pre-commit"]);

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain(
			`WARN: .husky/pre-commit run workflow-core 1.1.5 (${older}), this session runs 1.1.8 (${pluginRoot})`,
		);
		expect(text).toContain(`${pluginRoot}/scripts/upgrade.js`);
		expect(text).not.toContain("FAIL:");
	});

	it("prints nothing where every hook names the running root", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installHooks(root, pluginRoot, ["pre-commit", "pre-push"]);

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("is silent where the hook and the session reach one install through two config dirs symlinking one plugins directory (#1788)", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		const shared = path.dirname(pluginRoot);
		const seats = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-plugin-seats-"));
		onTestFinished(() => fs.rmSync(seats, { recursive: true, force: true }));
		const seat = (name: string) => {
			const dir = path.join(seats, name);
			fs.mkdirSync(dir);
			fs.symlinkSync(shared, path.join(dir, "plugins"));
			return path.join(dir, "plugins", path.basename(pluginRoot));
		};
		const running = seat("seat-a");
		installHooks(root, seat("seat-b"), ["pre-commit"]);

		expect(report({ root, pluginRoot: running, configDir })).toBeNull();
	});

	it("with no running root, FAILs a missing root, naming the hook and offering upgrade.js, and stays silent on an existing one", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		const gone = path.join(path.dirname(pluginRoot), "cache", "1.1.12");
		installHooks(root, gone, ["pre-commit"]);
		installHooks(root, pluginRoot, ["pre-push"]);

		const text = report({ root, configDir });
		expect(text).toContain(`FAIL: .husky/pre-commit run from ${gone}`);
		expect(text).not.toContain("pre-push");
		expect(text).toContain("node <installed plugin root>/scripts/upgrade.js");
	});

	it("reads a root line with trailing whitespace as its path, not a missing one", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		fs.mkdirSync(path.join(root, ".husky"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".husky", "pre-commit"),
			`#!/usr/bin/env sh\nWFC_PLUGIN_ROOT="${pluginRoot}" \n`,
		);

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});

	it("is silent over workflow-core's own hooks, which carry no WFC_PLUGIN_ROOT line", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		fs.cpSync(path.join(__dirname, "..", ".husky"), path.join(root, ".husky"), {
			recursive: true,
		});

		expect(report({ root, pluginRoot, configDir })).toBeNull();
	});
});

describe("guard-plugin-gap.js checks that the hook shims resolve a core (#1839)", () => {
	const installShims = (root: string, hooks: string[]) => {
		fs.mkdirSync(path.join(root, ".husky"), { recursive: true });
		for (const hook of hooks)
			fs.writeFileSync(path.join(root, ".husky", hook), renderHookShim(hook));
	};

	it("is silent where the install record resolves, whatever this session runs", () => {
		const { root, configDir } = fixture(closed);
		installShims(root, ["pre-commit", "pre-push"]);

		expect(report({ root, pluginRoot: "/elsewhere", configDir })).toBeNull();
	});

	it("is silent in a linked worktree, which resolves through the main checkout's install record", () => {
		const { root, configDir } = fixture(closed);
		const git = (...args: string[]) =>
			execFileSync(
				"git",
				["-c", "user.name=t", "-c", "user.email=t@t", ...args],
				{ cwd: root, stdio: "pipe" },
			);
		git("init", "-q", "-b", "main");
		git("add", "-A");
		git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "seed");
		const linked = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "wfc-gap-linked-")),
		);
		onTestFinished(() => fs.rmSync(linked, { recursive: true, force: true }));
		git("worktree", "add", "-q", "--detach", path.join(linked, "wt"));
		installShims(path.join(linked, "wt"), ["pre-commit"]);

		expect(
			report({
				root: path.join(linked, "wt"),
				pluginRoot: "/elsewhere",
				configDir,
			}),
		).toBeNull();
	});

	const hungLookupEnv = () => {
		const bin = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-gap-bin-"));
		onTestFinished(() => fs.rmSync(bin, { recursive: true, force: true }));
		const realGit = execFileSync("sh", ["-c", "command -v git"], {
			encoding: "utf8",
		}).trim();
		fs.writeFileSync(
			path.join(bin, "git"),
			[
				"#!/bin/sh",
				'[ "$*" = "rev-parse --path-format=absolute --git-common-dir --show-toplevel" ] && exec sleep 30',
				`exec ${shellQuote(realGit)} "$@"`,
				"",
			].join("\n"),
			{ mode: 0o755 },
		);
		return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
	};

	const withHookClockSpent = (spentS: number) => {
		const real = process.uptime.bind(process);
		let first = true;
		vi.spyOn(process, "uptime").mockImplementation(() => {
			const extra = first ? 0 : spentS;
			first = false;
			return real() + extra;
		});
		onTestFinished(() => {
			vi.restoreAllMocks();
		});
	};

	it("WARNs where git hangs, not the FAIL a lookup that finds no core prints (#7394)", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installShims(root, ["pre-commit"]);

		const text = report({ root, pluginRoot, configDir, env: hungLookupEnv() });
		expect(text).toContain(
			"WARN: .husky/pre-commit could not be checked: their workflow-core lookup did not finish within 3000 ms.",
		);
		expect(text).not.toContain("FAIL:");
	});

	it("gives a hung lookup only what the hook's SessionStart budget leaves (#7557)", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installShims(root, ["pre-commit"]);
		withHookClockSpent(5);

		const text = report({ root, pluginRoot, configDir, env: hungLookupEnv() });
		const allowed = Number(text?.match(/did not finish within (\d+) ms/)?.[1]);
		expect(allowed).toBeGreaterThan(SPENT_MS);
		expect(allowed).toBeLessThanOrEqual(2000);
	});

	it("WARNs without spawning the lookup where the budget is already spent (#7557)", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installShims(root, ["pre-commit"]);
		withHookClockSpent(8);

		expect(
			report({ root, pluginRoot, configDir, env: hungLookupEnv() }),
		).toContain(
			"WARN: .husky/pre-commit could not be checked: this hook's 7000 ms budget was spent before their workflow-core lookup could run.",
		);
	});

	it("FAILs every shim where no core resolves, with resolve-core's reason and both fixes", () => {
		const { root, pluginRoot, configDir } = fixture(closed);
		installShims(root, ["pre-commit", "pre-push"]);
		writeJson(path.join(configDir, "plugins", "installed_plugins.json"), {
			plugins: {},
		});

		const text = report({ root, pluginRoot, configDir });
		expect(text).toContain(
			"FAIL: .husky/pre-commit, .husky/pre-push find no workflow-core to run",
		);
		expect(text).toContain(
			`no workflow-core directory for pin v1.1.8 — WORKFLOW_CORE_DIR and WORKFLOW_CORE_CHECKOUT are unset, and ${path.join(configDir, "plugins", "installed_plugins.json")} records no workflow-core@wc install for ${root}`,
		);
		expect(text).toContain("set WORKFLOW_CORE_DIR");
		expect(text).not.toContain("upgrade.js --root");
	});
});
