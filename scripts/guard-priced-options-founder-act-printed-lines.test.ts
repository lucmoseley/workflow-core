// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { round, stop, stopRun } from "./lib/founder-act-testkit.ts";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { escapeRe } from "./lib/regex-group.mts";
import { failOpenLog } from "./lib/transcript-testkit.ts";
import { readProgramLibs } from "./lib-closure-fixture.ts";

const ROOT = path.resolve(__dirname, "..");

const installAsPlugin = (program: string) => {
	const plugin = path.join(stopRun.dir, "plugin");
	fs.mkdirSync(path.join(plugin, "scripts", "lib"), { recursive: true });
	for (const f of [program, ...readProgramLibs(program).map((l) => `lib/${l}`)])
		fs.copyFileSync(
			path.join(ROOT, "scripts", f),
			path.join(plugin, "scripts", f),
		);
	return plugin;
};

const emptyRepo = defineTemplate(emptyRepoTemplate);

const parsePermissionLine = (reason: string) => {
	const m = reason.match(/^! (node \S+grant-permission\.js '[^']+')$/m);
	if (!m) throw new Error(`no permission line in:\n${reason}`);
	return m[1];
};

const parseSecretLine = (reason: string) => {
	const m = reason.match(
		/^(cd .+ && node .+write-secret\.js AI_GATEWAY_API_KEY)$/m,
	);
	if (!m) throw new Error(`no secret line in:\n${reason}`);
	return m[1];
};

const parseCheckLine = (reason: string) => {
	const m = reason.match(
		/^(grep -cE .*AI_GATEWAY_API_KEY.* "\$\{XDG_CONFIG_HOME:-\$HOME\/\.config\}\/workflow-core\/secrets\.env")$/m,
	);
	if (!m) throw new Error(`no check line in:\n${reason}`);
	return m[1];
};

describe("the permission line it prints", () => {
	const host = () => emptyRepo.instantiate(path.join(stopRun.dir, "host"));
	const readGranted = (h: string) =>
		JSON.parse(
			fs.readFileSync(path.join(h, ".claude", "settings.local.json"), "utf8"),
		).permissions.allow;

	it("runs as written in this checkout", () => {
		const line = parsePermissionLine(
			stop(round("Paste `! <cmd>` for the permission.")),
		);
		expect(line).toMatch(
			new RegExp(`^node ${escapeRe(coreFile("scripts/grant-permission.js"))} `),
		);
		const h = host();
		execFileSync("bash", ["-c", line], {
			cwd: ROOT,
			env: { ...process.env, CLAUDE_PROJECT_DIR: h },
		});
		expect(readGranted(h)).toEqual(["Bash(git status *)"]);
	});

	it("runs as written in a plugin install, spelt at the plugin's path", () => {
		const plugin = installAsPlugin("grant-permission.js");
		const line = parsePermissionLine(
			stop(round("Paste `! <cmd>` for the permission."), {
				env: { WFC_SCRIPT_ROOT: plugin },
			}),
		);
		expect(line).toBe(
			`node ${plugin}/scripts/grant-permission.js 'Bash(git status *)'`,
		);
		const h = host();
		execFileSync("bash", ["-c", line], {
			cwd: h,
			env: { ...process.env, CLAUDE_PROJECT_DIR: h },
		});
		expect(readGranted(h)).toEqual(["Bash(git status *)"]);
	});
});

describe("the secret line it prints", () => {
	const host = (name = "host") =>
		emptyRepo.instantiate(path.join(stopRun.dir, name));
	const buildShellEnv = () => ({
		...process.env,
		HOME: path.join(stopRun.dir, "home"),
		XDG_CONFIG_HOME: "",
		WFC_SECRETS_FILE: "",
		CLAUDE_PROJECT_DIR: "",
	});
	const stored = () =>
		fs.readFileSync(
			path.join(stopRun.dir, "home", ".config", "workflow-core", "secrets.env"),
			"utf8",
		);
	const paste = (line: string) => {
		const elsewhere = path.join(stopRun.dir, "elsewhere");
		fs.mkdirSync(elsewhere);
		return execFileSync("bash", ["-c", line], {
			cwd: elsewhere,
			input: "s3cret-value\n",
			encoding: "utf8",
			env: buildShellEnv(),
		});
	};

	it("runs as written in this checkout, from any directory, at a host path a shell would split", () => {
		const h = host("host dir");
		const reason = stop(round("Paste `! <cmd>` for the key."), {
			env: { CLAUDE_PROJECT_DIR: h },
		});
		const line = parseSecretLine(reason);
		expect(line).toBe(
			`cd '${h}' && node ${ROOT}/scripts/write-secret.js AI_GATEWAY_API_KEY`,
		);
		expect(paste(line)).not.toContain("s3cret-value");
		expect(stored()).toBe("AI_GATEWAY_API_KEY=s3cret-value\n");
		expect(
			execFileSync("bash", ["-c", parseCheckLine(reason)], {
				encoding: "utf8",
				env: buildShellEnv(),
			}),
		).toBe("1\n");
	});

	it("is credited as the route when pasted back, at a host path holding a quote", () => {
		const h = host("o'brien dir");
		const line = parseSecretLine(
			stop(round("Paste `! <cmd>` for the key."), {
				env: { CLAUDE_PROJECT_DIR: h },
			}),
		);
		expect(line).toContain("'\\''");
		expect(
			stop(
				`Run \`${line}\` in a normal terminal, then paste the key at its prompt.`,
			),
		).toBe("");
	});

	it("runs as written in a plugin install, spelt at the plugin's path", () => {
		const plugin = installAsPlugin("write-secret.js");
		const h = host();
		const line = parseSecretLine(
			stop(round("Paste `! <cmd>` for the key."), {
				env: { WFC_SCRIPT_ROOT: plugin, CLAUDE_PROJECT_DIR: h },
			}),
		);
		expect(line).toBe(
			`cd ${h} && node ${plugin}/scripts/write-secret.js AI_GATEWAY_API_KEY`,
		);
		paste(line);
		expect(stored()).toBe("AI_GATEWAY_API_KEY=s3cret-value\n");
	});
});

describe("the refusal", () => {
	const reason = () => stop(round("Paste `! <cmd>` and reply done."));

	it("states the whole founder hand-over and asks for the corrected question alone", () => {
		const text = reason();
		expect(text).toMatch(/^A Stop guard refused this turn/);
		for (const part of [
			"Do every step you can first",
			"where to paste it",
			"what he should see",
			"what to send back",
			"at the end of the message",
			"inside the question's option",
			"paste-ready prompt for a fresh session",
		])
			expect(text).toContain(part);
		expect(text).toMatch(
			/RE-SEND ONLY THE CORRECTED QUESTION, not the whole round\.$/,
		);
	});

	it("points at the rule file where the store will not read (#3189)", () => {
		const empty = fs.mkdtempSync(path.join(stopRun.dir, "rules-"));
		const text = stop(round("You run the command above."), {
			env: { WFC_RULES_DIR: empty },
		});
		expect(text).toContain("Q1 (A): back-reference");
		expect(text).toContain("act and report rather than asking who does it");
		expect(text).toContain(
			`the rule could not be read from ${coreFile("docs/agents/rules/founder-handover.txt")}`,
		);
		expect(failOpenLog(path.join(stopRun.dir, "config"))).toContain(
			"guard-priced-options founder-hand-over rule-text founder-handover",
		);
	});

	it("names every offending option across rounds", () => {
		const text = stop(
			`${round("Paste `! <cmd>`.")}\n\n${round("You run the command above.", { n: 2 })}`,
		);
		expect(text).toContain("Q1 (A): placeholder");
		expect(text).toContain("Q2 (A): back-reference");
	});
});
