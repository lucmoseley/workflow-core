// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mainWorktreeOf } from "./scripts/lib/git-fixture.ts";
import { readAudits } from "./scripts/lib/read-audit.js";
import {
	REPO_ROOT,
	runNestedVitest,
} from "./scripts/lib/vitest-setup-testkit.ts";

const readStartedEnv = (name: string) =>
	fs
		.readFileSync("/proc/self/environ", "utf8")
		.split("\0")
		.find((entry) => entry.startsWith(`${name}=`))
		?.slice(name.length + 1);

describe("the Claude config dir a test case sees", () => {
	it.runIf(fs.existsSync("/proc/self/environ"))(
		"is not the one the runner was started with",
		() => {
			expect(process.env.CLAUDE_CONFIG_DIR).not.toBe(
				readStartedEnv("CLAUDE_CONFIG_DIR"),
			);
		},
	);

	it("is a directory under the OS temp dir", () => {
		const dir = process.env.CLAUDE_CONFIG_DIR ?? "";
		expect(dir.startsWith(os.tmpdir() + path.sep)).toBe(true);
		expect(fs.statSync(dir).isDirectory()).toBe(true);
	});
});

describe("the host a test that drops its pin reads (#3334)", () => {
	const hostRootModule = path.join(REPO_ROOT, "scripts/lib/host-root.js");
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-host-env-"));
		fs.writeFileSync(
			path.join(dir, "probe.test.ts"),
			`import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hostRoot, worktreeRoot } from ${JSON.stringify(hostRootModule)};
test("probe", () => {
	const from = ${JSON.stringify(REPO_ROOT)};
	const host = hostRoot(from);
	const spawned = execFileSync(
		process.execPath,
		["-e", ${JSON.stringify(`process.stdout.write(require(${JSON.stringify(hostRootModule)}).hostRoot())`)}],
		{ cwd: from, encoding: "utf8" },
	);
	fs.writeFileSync(
		path.join(process.env.PROBE_OUT as string, "host.json"),
		JSON.stringify({
			host,
			worktree: worktreeRoot(from),
			spawned,
			entries: fs.readdirSync(host),
		}),
	);
});
`,
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const readHost = (projectDir: string | undefined, withSetup = true) => {
		const env: NodeJS.ProcessEnv = { ...process.env };
		if (projectDir === undefined) delete env.CLAUDE_PROJECT_DIR;
		else env.CLAUDE_PROJECT_DIR = projectDir;
		return runNestedVitest(dir, env, "host.json", { withSetup }) as {
			host: string;
			worktree: string;
			spawned: string;
			entries: string[];
		};
	};

	it("reads the main checkout owning this one with the variable unset and no setup file: the control", () => {
		expect(readHost(undefined, false).host).toBe(mainWorktreeOf(REPO_ROOT));
	});

	it.each([
		["set to a session's live checkout", REPO_ROOT],
		["unset, as in CI", undefined],
	])("is an empty temp dir when the run starts with it %s", (_, projectDir) => {
		const seen = readHost(projectDir);
		expect(seen.host.startsWith(fs.realpathSync(os.tmpdir()) + path.sep)).toBe(
			true,
		);
		expect(seen.entries).toEqual([]);
		expect(seen.worktree).toBe(seen.host);
		expect(seen.spawned).toBe(seen.host);
	});
});

describe("the session id a test started from a session sees (#6712)", () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-session-env-"));
		fs.writeFileSync(
			path.join(dir, "probe.test.ts"),
			`import fs from "node:fs";
import path from "node:path";
test("probe", () => {
	fs.writeFileSync(
		path.join(process.env.PROBE_OUT as string, "sid.json"),
		JSON.stringify({ sid: process.env.CLAUDE_CODE_SESSION_ID ?? null }),
	);
});
`,
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("is none, as in CI, where the run starts with one", () => {
		const seen = runNestedVitest(
			dir,
			{ ...process.env, CLAUDE_CODE_SESSION_ID: "sess-6712" },
			"sid.json",
		);
		expect(seen).toEqual({ sid: null });
	});
});

describe("the setup file's own git call under the read audit (#4932)", () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-audit-env-"));
		fs.writeFileSync(
			path.join(dir, "probe.test.ts"),
			'test("probe", () => {});\n',
		);
		fs.writeFileSync(
			path.join(dir, "arm.cjs"),
			`const fs = require("node:fs");
const path = require("node:path");
const { install } = require(${JSON.stringify(path.join(REPO_ROOT, "scripts/lib/read-audit.js"))});
module.exports = () => {
	const log = install(${JSON.stringify(REPO_ROOT)});
	fs.writeFileSync(path.join(process.env.PROBE_OUT, "log.json"), JSON.stringify(log));
};
`,
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("leaves a test file that reads nothing with reads, not a doubt", () => {
		const env: NodeJS.ProcessEnv = { ...process.env };
		for (const name of [
			"WFC_READ_AUDIT",
			"WFC_READ_AUDIT_OWNER",
			"NODE_OPTIONS",
		])
			delete env[name];
		env.PATH = (env.PATH ?? "")
			.split(path.delimiter)
			.filter((d) => path.basename(d) !== "host-git-guard")
			.join(path.delimiter);
		const log = runNestedVitest(dir, env, "log.json", {
			globalSetup: [path.join(dir, "arm.cjs")],
		}) as string;
		try {
			const audits = [...readAudits(log, REPO_ROOT).values()];
			expect(audits).toHaveLength(1);
			expect(audits[0]).not.toHaveProperty("doubt");
		} finally {
			fs.rmSync(log, { recursive: true, force: true });
		}
	});
});
