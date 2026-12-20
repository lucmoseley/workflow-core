// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lookup, record } from "./pass-store.js";
import { watched } from "./pass-store-testkit.ts";
import { readAudits } from "./read-audit.js";
import {
	audited,
	buildGuarded,
	checkout,
	dirs,
	git,
	READS_SETTINGS,
	readsOf,
	runsTool,
	STRACE,
	stubTool,
	TEST_FILE,
	write,
} from "./read-audit-testkit.ts";
import { EDGES_FILE } from "./test-pass-marker.js";

describe("from a real audited run to a cached row (#4916)", () => {
	const Values = { node: "v22.0.0", arch: "arm64" };

	const recordRun = (root: string, log: string) =>
		record(
			{
				sha: git(root, "rev-parse", "HEAD"),
				at: new Date().toISOString(),
				tree: null,
				root,
				files: [{ file: TEST_FILE, outcome: "pass", imports: [] }],
				shared: ["vitest.config.ts", "vitest.setup.ts"],
				clean: true,
				steadiness: watched(root),
				audits: readAudits(log, root),
			},
			{ storeRoot: root, rowless: false, values: Values },
		);
	const isCached = (root: string) =>
		lookup([TEST_FILE], {
			root,
			storeRoot: root,
			values: Values,
			rowless: false,
		}).cached.length === 1;

	const keyed = () => {
		const root = checkout();
		for (const f of ["vitest.config.ts", "vitest.setup.ts", "package.json"])
			write(root, f, "{}\n");
		write(root, ".gitignore", ".claude/tmp/\n");
		write(root, EDGES_FILE, JSON.stringify({ edges: {} }));
		return root;
	};
	const commit = (root: string) => {
		git(root, "add", "-A");
		git(
			root,
			"-c",
			"user.email=t@example.com",
			"-c",
			"user.name=T",
			"commit",
			"-q",
			"-m",
			"base",
		);
	};

	it.skipIf(!STRACE)(
		"voids the row on a file only a stub the test wrote read (#4966)",
		() => {
			const root = keyed();
			const log = audited(
				root,
				TEST_FILE,
				runsTool(root, stubTool(READS_SETTINGS)),
			);
			commit(root);
			expect(recordRun(root, log)).toBe(1);
			expect(isCached(root)).toBe(true);

			write(root, ".claude/settings.json", '{"hooks":{"Stop":[]}}\n');
			expect(isCached(root)).toBe(false);
		},
	);

	it("records no row where a ref the test read moved before the record (#4993)", () => {
		const root = keyed();
		commit(root);
		git(root, "branch", "side");
		const body = `require("node:child_process").execFileSync("git", ["rev-parse", "refs/heads/side"], { cwd: ${JSON.stringify(root)} });`;
		const held = audited(root, TEST_FILE, body, { env: buildGuarded(root) });
		commit(root);
		expect(recordRun(root, held)).toBe(1);
		expect(isCached(root)).toBe(true);

		const moved = audited(root, TEST_FILE, body, { env: buildGuarded(root) });
		git(root, "update-ref", "refs/heads/side", "HEAD");
		expect(recordRun(root, moved)).toBe(0);
	});

	it("records no row for a git call the test steered by HOME, and one for the same call under the settled environment (#5017)", () => {
		const root = keyed();
		commit(root);
		const call = (env: string) =>
			`require("node:child_process").execFileSync("git", ["ls-files", "-o", "--exclude-standard", "--", "*.swp"], { cwd: ${JSON.stringify(root)}, env: ${env} });`;
		const scratch = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-home-")),
		);
		dirs.push(scratch);
		const steered = audited(
			root,
			TEST_FILE,
			call(`{ ...process.env, HOME: ${JSON.stringify(scratch)} }`),
			{ env: buildGuarded(root) },
		);
		commit(root);
		expect(recordRun(root, steered)).toBe(0);
		const settled = audited(root, TEST_FILE, call("process.env"), {
			env: buildGuarded(root),
		});
		commit(root);
		expect(recordRun(root, settled)).toBe(1);
	});

	it("records no row for a git call naming a pattern file outside the checkout, gone by the record, and one where it stands (#4993)", () => {
		const root = keyed();
		write(root, "docs/n.md", "needle\n");
		commit(root);
		const pats = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "rda-pats-")),
		);
		dirs.push(pats);
		write(pats, "pats", "needle\n");
		const body = `require("node:child_process").execFileSync("git", ["grep", "-l", "-f", ${JSON.stringify(path.join(pats, "pats"))}], { cwd: ${JSON.stringify(root)} });`;
		const kept = audited(root, TEST_FILE, body, { env: buildGuarded(root) });
		commit(root);
		expect(recordRun(root, kept)).toBe(1);

		const gone = audited(root, TEST_FILE, body, { env: buildGuarded(root) });
		fs.rmSync(path.join(pats, "pats"));
		expect(readsOf(readAudits(gone, root).get(TEST_FILE)).git).toHaveLength(1);
		expect(recordRun(root, gone)).toBe(0);
	});

	it("voids the row on a skill dir added, and on a settings file read through a helper's default root", () => {
		const root = keyed();
		const log = audited(
			root,
			TEST_FILE,
			[
				'require("./lib/hooks.js")();',
				'require("node:fs").readdirSync(require("node:path").join(__dirname, "../.claude/skills"));',
			].join("\n"),
		);
		commit(root);
		expect(recordRun(root, log)).toBe(1);
		expect(isCached(root)).toBe(true);

		write(root, ".claude/skills/three/SKILL.md", "three\n");
		expect(isCached(root)).toBe(false);
		fs.rmSync(path.join(root, ".claude/skills/three"), { recursive: true });
		expect(isCached(root)).toBe(true);

		write(root, ".claude/settings.json", '{"hooks":{"Stop":[]}}\n');
		expect(isCached(root)).toBe(false);
	});
});
