// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import {
	hooksWiring,
	perCaseRoots,
	REAL_SCRIPT,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const { mint } = perCaseRoots("guard-registry-rule-text-");

beforeEach(() => {
	vi.stubEnv("CLAUDE_CONFIG_DIR", mint("config-"));
});

describe("an adopter that generates its own rule fragments", () => {
	const gen = path.join(__dirname, "generate-rule-fragments.js");
	const coreId = "claim-bash-route";

	const adopterRepo = defineTemplate((root) => {
		execFileSync("git", ["init", "-q"], { cwd: root });
		fs.mkdirSync(path.join(root, "docs", "agents"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "docs", "agents", "issue-tracker.md"),
			"# Tracker\n\n<!-- rule:takes-value-vocabulary:begin -->\nEvery issue takes one `takes:` label.\n<!-- rule:takes-value-vocabulary:end -->\n",
		);
		fs.writeFileSync(
			path.join(root, "CLAUDE.md"),
			`# Adopter\n\n<!-- guard-registry:begin -->\n- **A Bash-route write to a claimed file is announced.** **Unenforceable**: \`rule:${coreId}\`.\n<!-- guard-registry:end -->\n`,
		);
	});

	function adopter(): string {
		return adopterRepo.instantiate(mint("adopter-"));
	}

	function readFails(root: string, extra: string[] = []) {
		const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_PROJECT_DIR: root };
		delete env.WFC_RULES_DIR;
		delete env.WFC_RULES_FALLBACK_DIR;
		const r = runInProcess(REAL_SCRIPT, ["--json", ...extra], {
			cwd: root,
			env,
		});
		const json = JSON.parse(r.stdout);
		const fails: { kind: string; file: string; message?: string }[] =
			json.findings.filter((f: { severity: string }) => f.severity === "FAIL");
		return {
			status: r.status,
			kinds: fails.map((f) => `${f.kind} ${f.file}`),
			messages: fails.map((f) => f.message ?? ""),
		};
	}

	it("passes generate-rule-fragments --check and this gate on the same tree", () => {
		const root = adopter();
		const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
		runInProcess(gen, [], { env });
		const check = runInProcess(gen, ["--check"], { env });
		expect(check.status, check.stderr).toBe(0);
		expect(
			fs.existsSync(
				path.join(
					root,
					"docs",
					"agents",
					"rules",
					"takes-value-vocabulary.txt",
				),
			),
		).toBe(true);
		expect(readFails(root).kinds).toEqual([]);
		expect(readFails(root, ["--root", root]).kinds).toEqual([]);
	});

	it("--against HEAD judges the commit that first adds the store, not the worktree", () => {
		const root = adopter();
		const gitAsUser = (...a: string[]) =>
			execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], {
				cwd: root,
			});
		gitAsUser("add", "-A");
		gitAsUser("commit", "-q", "-m", "start");
		runInProcess(gen, [], {
			env: { ...process.env, CLAUDE_PROJECT_DIR: root },
		});
		fs.writeFileSync(
			path.join(root, "docs", "agents", "rules", "adopter-only.txt"),
			"Printed by nobody.\n",
		);
		gitAsUser("add", "-A");
		const r = readFails(root, ["--against", "HEAD"]);
		expect(r.status).toBe(1);
		expect(r.messages).toHaveLength(1);
		expect(r.messages[0]).toContain("adopter-only");
	});

	function ownGuard(root: string): void {
		runInProcess(gen, [], {
			env: { ...process.env, CLAUDE_PROJECT_DIR: root },
		});
		fs.writeFileSync(
			path.join(root, "docs", "agents", "rules", "adopter-only.txt"),
			"Printed by the adopter's own guard.\n",
		);
		fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "scripts", "guard-adopter.sh"),
			'#!/usr/bin/env bash\nsource "$here/lib/rule-text.sh"\nrule_text adopter-only >&2\nexit 2\n',
		);
	}

	it("still reports a fragment of the adopter's own that no wired guard prints, naming its wiring", () => {
		const root = adopter();
		ownGuard(root);
		const r = readFails(root);
		expect(r.status).toBe(1);
		expect(r.kinds).toEqual([
			"UNPRINTED-RULE docs/agents/rules/adopter-only.txt",
		]);
		const [message] = r.messages;
		expect(message).toContain("adopter-only");
		expect(message).toContain("this repo's .claude/settings.json");
		expect(message).toContain("a package.json script");
		expect(message).toContain("a .husky hook");
		expect(message).toContain("workflow-core's docs/agents/rules/README.md");
	});

	it("passes a fragment of the adopter's own that a guard it wires itself prints", () => {
		const root = adopter();
		ownGuard(root);
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".claude", "settings.json"),
			hooksWiring("scripts/guard-adopter.sh"),
		);
		expect(readFails(root).kinds).toEqual([]);
	});
});
