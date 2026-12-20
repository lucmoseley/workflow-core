// @vitest-environment node
// isolation-exempt: #5540

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { huskyHooks } from "./lib/husky-testkit.ts";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import {
	attempt,
	gitLog,
	type Probe,
	probe,
} from "./lib/prepare-commit-msg-gate-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const HOOK_REL = path.join(".husky", "prepare-commit-msg");
const HOOK = fs.readFileSync(path.join(ROOT, HOOK_REL), "utf8");
const ROWS_SOURCE = fs.readFileSync(
	path.join(ROOT, "scripts", "lib", "prepare-commit-msg-rows.js"),
	"utf8",
);

describe(".husky/prepare-commit-msg", () => {
	it("is the hook husky actually dispatches", () => {
		expect(fs.existsSync(path.join(ROOT, HOOK_REL))).toBe(true);
		expect(huskyHooks()).toContain("prepare-commit-msg");
	});

	it("runs the whole of .husky/pre-commit rather than a copied gate list", () => {
		expect(ROWS_SOURCE).toMatch(
			/spawnSync\("sh", \["-e", path\.join\(ctx\.husky, "pre-commit"\)\]/,
		);
		const code = HOOK.split("\n").filter((l) => !l.trimStart().startsWith("#"));
		expect(code.join("\n")).not.toMatch(/node scripts\/|npm run|gitleaks/);
		expect(ROWS_SOURCE.split('["git", "--staged", "--redact"]').length).toBe(2);
	});

	it("refuses every commit when its dispatcher is missing", () => {
		const p = probe();
		fs.rmSync(path.join(p.root, "scripts/prepare-commit-msg-dispatch.js"));
		fs.writeFileSync(path.join(p.root, "m.txt"), "m\n");
		p.git("add", "--", "m.txt");
		const before = gitLog(p, "--format=%H", "-1").trim();

		const r = attempt(p.root, "commit", "-m", "m");
		expect(r.code).not.toBe(0);
		expect(r.output).toContain(
			"prepare-commit-msg-dispatch.js is missing, so this commit's route cannot be read.\n  Refusing rather than gating it as an ordinary commit (#1503).",
		);
		expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
	});

	it("refuses in one line when the dispatcher's lib/hook-entry.js will not load", () => {
		const p = probe();
		const entry = path.join(p.root, "scripts/prepare-commit-msg-dispatch.js");
		fs.rmSync(entry);
		fs.copyFileSync(
			path.join(ROOT, "scripts/prepare-commit-msg-dispatch.js"),
			entry,
		);
		for (const name of fs.readdirSync(path.join(ROOT, "scripts/lib")))
			if (!["hook-entry.js", "local-hook.sh"].includes(name))
				fs.symlinkSync(
					path.join(ROOT, "scripts/lib", name),
					path.join(p.root, "scripts/lib", name),
				);
		fs.writeFileSync(path.join(p.root, "m.txt"), "m\n");
		p.git("add", "--", "m.txt");
		const before = gitLog(p, "--format=%H", "-1").trim();

		const r = attempt(p.root, "commit", "-m", "m");
		expect(r.code).not.toBe(0);
		expect(r.output).toContain(
			"prepare-commit-msg: the dispatcher threw: Cannot find module './lib/hook-entry.js'\n",
		);
		expect(r.output).not.toContain("    at ");
		expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
	});
});

describe("the prepare-commit-msg hook's own linting", () => {
	it("is in check:sh's file set, which pre-commit's shell gate shares (#1828)", () => {
		const set = runInProcess(
			path.join(ROOT, "scripts/lib/formatters.js"),
			["shell-files", "--tracked"],
			{ cwd: ROOT },
		).stdout;
		expect(set.split("\n")).toContain(".husky/prepare-commit-msg");
	});
});

describe("the copied fixture is isolated from its template (mantahostels#2068)", () => {
	it("a commit made in the copy leaves the template untouched", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "only-in-copy.txt"), "x\n");
		p.git("add", "--", "only-in-copy.txt");
		p.git("commit", "-qm", "only in the copy");
		expect(gitLog(p, "--oneline")).toContain("only in the copy");

		const fresh = probe();
		expect(gitLog(fresh, "--oneline")).not.toContain("only in the copy");
	});
});

describe("the closing-keyword refusal (#138)", () => {
	const stage = (p: Probe, body: string) => {
		fs.writeFileSync(path.join(p.root, "f.txt"), body);
		p.git("add", "--", "f.txt");
	};

	it("passes a message that references an issue without closing it", () => {
		const p = probe();
		stage(p, "a\n");
		const r = attempt(p.root, "commit", "-qm", "Refs #12 do a thing");
		expect(r.code).toBe(0);
		expect(gitLog(p, "--format=%s", "-1")).toContain("Refs #12");
	});

	it("refuses -m at prepare-commit-msg, quoting the keyword that matched", () => {
		const p = probe();
		stage(p, "b\n");
		const r = attempt(p.root, "commit", "-qm", "Fixes #12 do a thing");
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("prepare-commit-msg:");
		expect(r.output).toContain("What matched: `Fixes #12`");
	});

	it("refuses -F <file>, which the PreToolUse guard cannot see, quoting the keyword that matched", () => {
		const p = probe();
		stage(p, "c\n");
		fs.writeFileSync(path.join(p.root, "msg.txt"), "Closes #13 via a file\n");
		const r = attempt(p.root, "commit", "-q", "-F", "msg.txt");
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("What matched: `Closes #13`");
	});

	it("refuses --no-verify, which cannot skip prepare-commit-msg", () => {
		const p = probe();
		stage(p, "d\n");
		const r = attempt(p.root, "commit", "-q", "--no-verify", "-m", "Fixed #15");
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("prepare-commit-msg:");
	});

	it("refuses a message typed into $EDITOR, at commit-msg, quoting the keyword that matched", () => {
		const p = probe();
		stage(p, "e\n");
		let r: { code: number; output: string };
		try {
			const out = execFileSync("git", ["commit", "-q"], {
				cwd: p.root,
				encoding: "utf8",
				env: {
					...process.env,
					GIT_EDITOR: `sh -c 'printf "Resolves #14 typed\n" > "$1"' --`,
				},
				stdio: ["ignore", "pipe", "pipe"],
			});
			r = { code: 0, output: out };
		} catch (e) {
			const err = e as { status?: number; stdout?: string; stderr?: string };
			r = {
				code: err.status ?? 1,
				output: `${err.stdout ?? ""}${err.stderr ?? ""}`,
			};
		}
		expect(r.code).not.toBe(0);
		expect(r.output).not.toContain("prepare-commit-msg:");
		expect(r.output).toContain("commit-msg:");
		expect(r.output).toContain("What matched: `Resolves #14`");
	});

	it("carries the rule text, not just the match", () => {
		const p = probe();
		stage(p, "f\n");
		const r = attempt(p.root, "commit", "-qm", "Fixes #12");
		expect(r.output).toContain("Refs #n");
	});

	it("lets a revert of a keyword-carrying commit through", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "g.txt"), "g\n");
		p.git("add", "--", "g.txt");
		execFileSync("git", ["commit", "-qm", "Fixes #77 add g"], {
			cwd: p.root,
			env: { ...process.env, HUSKY: "0" },
		});
		const r = attempt(p.root, "revert", "--no-edit", "HEAD");
		expect(r.code).toBe(0);
		expect(gitLog(p, "--format=%s", "-1")).toContain('Revert "Fixes #77');
	});

	it("refuses a message reused with -C, which the guard cannot see either, quoting the keyword that matched", () => {
		const p = probe();
		stage(p, "i\n");
		execFileSync("git", ["commit", "-qm", "Fixes #78 the original"], {
			cwd: p.root,
			env: { ...process.env, HUSKY: "0" },
		});
		stage(p, "j\n");
		const r = attempt(p.root, "commit", "-q", "-C", "HEAD");
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("What matched: `Fixes #78`");
	});

	it("lets a cherry-pick conflict resolution replay a keyword commit", () => {
		const p = probe();
		const start = execFileSync("git", ["symbolic-ref", "--short", "HEAD"], {
			cwd: p.root,
			encoding: "utf8",
		}).trim();

		p.git("checkout", "-q", "-b", "side");
		fs.writeFileSync(path.join(p.root, "conflict.txt"), "side\n");
		p.git("add", "--", "conflict.txt");
		execFileSync("git", ["commit", "-qm", "Fixes #79 the side edit"], {
			cwd: p.root,
			env: { ...process.env, HUSKY: "0" },
		});

		p.git("checkout", "-q", start);
		fs.writeFileSync(path.join(p.root, "conflict.txt"), "main\n");
		p.git("add", "--", "conflict.txt");
		p.git("commit", "-qm", "the main edit");

		expect(attempt(p.root, "cherry-pick", "side").code).not.toBe(0);
		fs.writeFileSync(path.join(p.root, "conflict.txt"), "resolved\n");
		p.git("add", "--", "conflict.txt");
		const r = attempt(p.root, "cherry-pick", "--continue");
		expect(r.code).toBe(0);
		expect(gitLog(p, "--format=%s", "-1")).toContain("Fixes #79");
	});

	it("fails closed when the scanner is missing", () => {
		const p = probe();
		fs.rmSync(path.join(p.root, "scripts/check-commit-message-closes.js"));
		stage(p, "h\n");
		const r = attempt(p.root, "commit", "-qm", "an ordinary message");
		expect(r.code).not.toBe(0);
		expect(r.output).toContain(
			"check-commit-message-closes.js is missing, so the closing-keyword scan did not run.\n  Refusing rather than passing the message unread (#138).",
		);
	});

	it("keeps .husky/commit-msg in check:sh's file set", () => {
		const set = runInProcess(
			path.join(ROOT, "scripts/lib/formatters.js"),
			["shell-files", "--tracked"],
			{ cwd: ROOT },
		).stdout;
		expect(set.split("\n")).toContain(".husky/commit-msg");
	});
});
