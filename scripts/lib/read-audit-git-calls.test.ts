// @vitest-environment node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readAudits } from "./read-audit.js";
import {
	audited,
	buildGuarded,
	checkout,
	dirs,
	doubtOf,
	emptyRepo,
	GUARD_DIR,
	readsOf,
	TEST_FILE,
} from "./read-audit-testkit.ts";

describe("what a test file reads, as the audit sees it", () => {
	const lsFiles = (cwd: string, set: Record<string, string | null>) =>
		[
			"const env = { ...process.env };",
			`for (const [k, v] of Object.entries(${JSON.stringify(set)})) if (v === null) delete env[k]; else env[k] = v;`,
			`require("node:child_process").execFileSync("git", ["ls-files", "-o", "--exclude-standard"], { cwd: ${JSON.stringify(cwd)}, env });`,
		].join("\n");

	it("keeps a read-only git call on the checkout's repository to run again, and doubts one moved onto it by -C", () => {
		const root = checkout();
		const env = buildGuarded(root);
		const call = (cwd: string, args: string[]) =>
			`require("node:child_process").execFileSync("git", ${JSON.stringify(args)}, { cwd: ${JSON.stringify(cwd)} });`;
		const fixture = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-own-")),
		);
		dirs.push(fixture);
		emptyRepo.instantiate(fixture);
		const own = audited(root, TEST_FILE, call(fixture, ["status"]), { env });
		expect(readsOf(readAudits(own, root).get(TEST_FILE)).git).toEqual([]);
		const listed = audited(
			root,
			TEST_FILE,
			call(path.join(root, "scripts"), ["ls-files", "-z"]),
			{ env },
		);
		const listing = execFileSync("git", ["ls-files", "-z"], {
			cwd: path.join(root, "scripts"),
		});
		expect(readsOf(readAudits(listed, root).get(TEST_FILE)).git).toEqual([
			{
				cwd: "scripts",
				args: ["ls-files", "-z"],
				answer: `0:${createHash("sha1").update(listing).digest("hex")}`,
			},
		]);
		const steered = audited(
			root,
			TEST_FILE,
			call(fixture, ["-C", root, "ls-files"]),
			{
				env,
			},
		);
		expect(doubtOf(readAudits(steered, root).get(TEST_FILE))).toMatch(
			/^a git call \(git -C /,
		);
	});

	it.each([
		["HOME", { HOME: os.tmpdir() }],
		["GIT_CONFIG_GLOBAL", { GIT_CONFIG_GLOBAL: "/dev/null" }],
		["HOME", { HOME: null }],
		["TZ", { TZ: "Pacific/Chatham" }],
		["LANGUAGE", { LANGUAGE: "de" }],
		["LANG", { LANG: "C" }],
		["LC_ALL", { LC_ALL: "C" }],
		["XDG_CONFIG_HOME", { XDG_CONFIG_HOME: os.tmpdir() }],
	] as const)(
		"doubts a checkout git call a test steered by %s apart from the settled environment (#5017)",
		(name, set) => {
			const root = checkout();
			const log = audited(root, TEST_FILE, lsFiles(root, set), {
				env: buildGuarded(root),
			});
			expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toBe(
				`a git call (git ls-files -o --exclude-standard) ran under a variable that steers git (${name})`,
			);
		},
	);

	it("weighs no git call made before the setup settled, which is the setup's own (#5017)", () => {
		const root = checkout();
		const body = `${lsFiles(root, { HOME: os.tmpdir() })}\nglobalThis.__wfcReadAudit.settle();`;
		const log = audited(root, TEST_FILE, body, {
			env: buildGuarded(root),
			settle: false,
		});
		expect(readsOf(readAudits(log, root).get(TEST_FILE)).git).toHaveLength(1);
	});

	it("weighs the owner's settled environment, not one a Node child of it settled (#5017)", () => {
		const root = checkout();
		const home = JSON.stringify(os.tmpdir());
		const body = [
			`require("node:child_process").execFileSync(process.execPath, ["-e", "globalThis.__wfcReadAudit.settle()"], { env: { ...process.env, HOME: ${home} } });`,
			lsFiles(root, { HOME: os.tmpdir() }),
		].join("\n");
		const log = audited(root, TEST_FILE, body, {
			env: buildGuarded(root),
			trace: false,
		});
		expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
			/ran under a variable that steers git \(HOME\)/,
		);
	});

	it("keeps a checkout git call under the settled environment, an unsteering variable set, and passes a scratch repository's git under GIT_AUTHOR_NAME (#5017)", () => {
		const root = checkout();
		const kept = audited(
			root,
			TEST_FILE,
			lsFiles(root, { WFC_UNSTEERING: "1" }),
			{
				env: buildGuarded(root),
			},
		);
		expect(readsOf(readAudits(kept, root).get(TEST_FILE)).git).toHaveLength(1);
		const fixture = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-own-")),
		);
		dirs.push(fixture);
		emptyRepo.instantiate(fixture);
		const own = audited(
			root,
			TEST_FILE,
			lsFiles(fixture, { GIT_AUTHOR_NAME: "T", HOME: os.tmpdir() }),
			{ env: buildGuarded(root) },
		);
		expect(readsOf(readAudits(own, root).get(TEST_FILE)).git).toEqual([]);
	});

	it("doubts an untraced git run by absolute path in the checkout, which no guard logs", () => {
		const root = checkout();
		const real = execFileSync("sh", ["-c", "command -v git"], {
			encoding: "utf8",
		}).trim();
		const log = audited(
			root,
			TEST_FILE,
			`require("node:child_process").execFileSync(${JSON.stringify(real)}, ["status"], { cwd: ${JSON.stringify(root)} });`,
			{
				env: { PATH: `${GUARD_DIR}${path.delimiter}${process.env.PATH}` },
				trace: false,
			},
		);
		expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
			/ran in the checkout/,
		);
	});
});
