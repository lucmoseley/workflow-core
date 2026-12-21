// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import {
	type Fixture,
	hooksWiring,
	perCaseRoots,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { plantSocket } from "./lib/socket-fixture.ts";

const { build } = perCaseRoots("guard-registry-reads-");

describe("gitignored scratch under a scan root (mantahostels#2243)", () => {
	const emptyRepo = defineTemplate(emptyRepoTemplate);

	function gitRepo(
		fx: Fixture & { ignore?: string; commit?: boolean },
	): string {
		const root = build(fx);
		if (fx.ignore !== undefined)
			fs.writeFileSync(path.join(root, ".gitignore"), fx.ignore);
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: root, encoding: "utf8" });
		emptyRepo.instantiate(root);
		git("add", "--", "scripts/guard-branch.sh");
		if (fx.commit) {
			git("config", "user.email", "test@example.com");
			git("config", "user.name", "test");
			git("add", "-Af");
			git("commit", "-qm", "x");
		}
		return root;
	}

	const trigger = "The claim protocol is in `rule:no-such-rule`.\n";
	const files = {
		"scripts/guard-branch.sh": "#!/usr/bin/env bash\n",
		[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
	};
	const claude = region(
		"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies it.",
	);

	it("does not scan an ignored file", () => {
		const r = run(
			gitRepo({
				claude,
				ignore: ".claude/tmp/\n",
				files: { ...files, ".claude/tmp/review-spec-1.md": trigger },
			}),
		);
		expect(r.kinds).not.toContain("ORPHAN-TRIGGER");
		expect(r.code).toBe(0);
	});

	it("scans an untracked file that is not ignored", () => {
		const r = run(
			gitRepo({
				claude,
				ignore: ".claude/tmp/\n",
				files: { ...files, "docs/research/note.md": trigger },
			}),
		);
		expect(r.kinds).toContain("ORPHAN-TRIGGER");
	});

	it("skips the filter on a --root tree outside any repo, and says so", () => {
		const root = build({
			claude,
			files: {
				...files,
				".gitignore": ".claude/tmp/\n",
				".claude/tmp/review-spec-1.md": trigger,
			},
		});
		const r = run(root, ["--root", root]);
		expect(r.kinds).toContain("ORPHAN-TRIGGER");
		expect(r.code).toBe(1);
		expect(r.report).toContain("Gitignore filter: not run");
		expect(r.report).not.toContain("FAILED OPEN");
	});

	it("fails open, and says so, where git cannot answer in a repo", () => {
		const root = gitRepo({
			claude,
			ignore: ".claude/tmp/\n",
			files: { ...files, ".claude/tmp/review-spec-1.md": trigger },
		});
		const r = run(root, [], { env: { PATH: "" } });
		expect(r.kinds).toContain("ORPHAN-TRIGGER");
		expect(r.code).toBe(1);
		expect(r.report).toContain("Gitignore filter FAILED OPEN");
		expect(r.report).toContain("Tree read FAILED OPEN");
	});

	it("scans a tracked file that matches an ignore pattern", () => {
		const r = run(
			gitRepo({
				claude,
				ignore: "docs/\n",
				commit: true,
				files: { ...files, "docs/research/note.md": trigger },
			}),
		);
		expect(r.kinds).toContain("ORPHAN-TRIGGER");
	});

	it("does not read a gitignored emitter", () => {
		const root = gitRepo({
			claude,
			ignore: ".claude/tmp/\n",
			files: { ...files, ".claude/tmp/mut.sh": "#!/usr/bin/env bash\n" },
		});
		fs.chmodSync(path.join(root, ".claude", "tmp", "mut.sh"), 0o000);
		const r = run(root);
		expect(r.code).toBe(0);
	});

	const buildInRepo = (ignore: string) => ({
		make: () => gitRepo({ claude, ignore, files }),
		gitLists: true,
	});
	const outsideRepo = { make: () => build({ claude, files }), gitLists: false };
	it.each([
		[
			"gitignored",
			buildInRepo(".claude/tmp/\n"),
			".claude/tmp/s/systemd/private",
		],
		[
			"gitignored, named like a document",
			buildInRepo(".claude/tmp/\n"),
			".claude/tmp/s.md",
		],
		[
			"not gitignored, named like an emitter",
			buildInRepo(""),
			".claude/tmp/s.sh",
		],
		["standing as a scan root", buildInRepo(""), "AGENTS.md"],
		["outside a repo, nested", outsideRepo, ".claude/tmp/s/systemd/private"],
		["outside a repo, named like an emitter", outsideRepo, ".claude/tmp/s.sh"],
		["outside a repo, standing as a scan root", outsideRepo, "AGENTS.md"],
	])(
		"leaves the verdict clean over a socket: %s (#3974)",
		(_name, tree, rel) => {
			const root = tree.make();
			plantSocket(path.join(root, rel));
			const r = run(root);
			expect(r.code).toBe(0);
			expect(r.kinds).toEqual([]);
			expect(r.report.includes("listed by git")).toBe(tree.gitLists);
		},
	);

	it.skipIf(AS_ROOT)(
		"is not BROKEN over a scratch directory it cannot read (#3974)",
		() => {
			const root = gitRepo({
				claude,
				ignore: ".claude/tmp/\n",
				files: { ...files, ".claude/tmp/locked/note.md": trigger },
			});
			const locked = path.join(root, ".claude", "tmp", "locked");
			fs.chmodSync(locked, 0o000);
			try {
				expect(run(root).code).toBe(0);
			} finally {
				fs.chmodSync(locked, 0o755);
			}
		},
	);

	it.skipIf(AS_ROOT).each([
		["cannot list", 0o000, /EACCES.*scandir.*docs\/sub/],
		["can list but not search", 0o600, /EACCES.*stat.*docs\/sub\/rules\.md/],
	])(
		"is BROKEN over a tracked directory it %s, in a repo (#3974)",
		(_name, mode, message) => {
			const root = gitRepo({
				claude,
				ignore: ".claude/tmp/\n",
				commit: true,
				files: { ...files, "docs/sub/rules.md": "A tracked document.\n" },
			});
			const sub = path.join(root, "docs", "sub");
			fs.chmodSync(sub, mode);
			try {
				const r = run(root);
				expect(r.code).toBe(2);
				expect(r.json).toMatchObject({
					outcome: "BROKEN",
					summary: expect.stringMatching(message),
				});
			} finally {
				fs.chmodSync(sub, 0o755);
			}
		},
	);

	it.each([
		["a document", "AGENTS.md", "notes/agents.md", "notes/agents.md"],
		["a directory", "docs", "notes", "notes/rules.md"],
	])(
		"scans through a scan root that is a symlink to %s (#4170)",
		(_name, link, target, doc) => {
			const root = gitRepo({ claude, files: { ...files, [doc]: trigger } });
			const at = path.join(root, link);
			// #7201
			if (fs.existsSync(at)) {
				fs.cpSync(at, path.join(root, target), { recursive: true });
				fs.rmSync(at, { recursive: true });
			}
			fs.symlinkSync(target, at);
			const r = run(root);
			expect(r.kinds).toContain("ORPHAN-TRIGGER");
			expect(r.code).toBe(1);
		},
	);

	it.skipIf(AS_ROOT).each([
		["a tracked emitter that is a symlink", "scripts/link.sh"],
		[
			"a tracked emitter under a skipped directory",
			"scripts/node_modules/x.sh",
		],
	])("does not read %s (#4294)", (_name, rel) => {
		const root = gitRepo({
			claude,
			commit: true,
			files: { ...files, "outside/x.sh": "#!/bin/sh\n" },
		});
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		if (rel.endsWith("link.sh")) fs.symlinkSync("../outside/x.sh", abs);
		else fs.writeFileSync(abs, "#!/bin/sh\n");
		execFileSync("git", ["add", "-Af", "--", rel], { cwd: root });
		const locked = path.join(root, "outside", "x.sh");
		fs.chmodSync(locked, 0o000);
		if (!rel.endsWith("link.sh")) fs.chmodSync(abs, 0o000);
		try {
			expect(run(root).code).toBe(0);
		} finally {
			fs.chmodSync(locked, 0o755);
			if (!rel.endsWith("link.sh")) fs.chmodSync(abs, 0o755);
		}
	});

	it.skipIf(AS_ROOT)(
		"reads an emitter in an untracked repository nested under scripts/ (#4294)",
		() => {
			const root = gitRepo({
				claude,
				files: { ...files, "scripts/nested/x.sh": "#!/bin/sh\n" },
			});
			execFileSync("git", ["init", "-q", "."], {
				cwd: path.join(root, "scripts", "nested"),
			});
			const locked = path.join(root, "scripts", "nested", "x.sh");
			fs.chmodSync(locked, 0o000);
			try {
				const r = run(root);
				expect(r.code).toBe(2);
				expect(r.json).toMatchObject({
					outcome: "BROKEN",
					summary: expect.stringMatching(/EACCES.*scripts\/nested\/x\.sh/),
				});
			} finally {
				fs.chmodSync(locked, 0o755);
			}
		},
	);

	it("scans an untracked repository nested under a scan root, which git lists as its directory alone (#4170)", () => {
		const root = gitRepo({
			claude,
			files: { ...files, "docs/nested/rules.md": trigger },
		});
		execFileSync("git", ["init", "-q", "."], {
			cwd: path.join(root, "docs", "nested"),
		});
		const r = run(root);
		expect(r.kinds).toContain("ORPHAN-TRIGGER");
		expect(r.code).toBe(1);
	});

	it.skipIf(AS_ROOT)(
		"is BROKEN over an untracked directory it cannot list, in a repo",
		() => {
			const root = gitRepo({
				claude,
				ignore: ".claude/tmp/\n",
				files: { ...files, "docs/sub/rules.md": "An untracked document.\n" },
			});
			const sub = path.join(root, "docs", "sub");
			fs.chmodSync(sub, 0o000);
			try {
				const r = run(root);
				expect(r.code).toBe(2);
				expect(r.json).toMatchObject({
					outcome: "BROKEN",
					summary: expect.stringMatching(/EACCES.*scandir.*docs\/sub/),
				});
			} finally {
				fs.chmodSync(sub, 0o755);
			}
		},
	);
});
