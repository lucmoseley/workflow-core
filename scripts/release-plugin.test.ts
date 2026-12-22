// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	git,
	landed,
	PLUGIN_ROOT,
	priorRelease,
	run,
	SCRIPT,
	write,
} from "./lib/release-plugin-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("release-plugin", () => {
	it("tags the version on a commit holding the tree rendered from HEAD", () => {
		const head = git("rev-parse", "HEAD");

		const r = run();
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("git push origin v2.3.4");

		expect(git("ls-tree", "-r", "--name-only", "v2.3.4").split("\n")).toEqual([
			".claude-plugin/marketplace.json",
			".claude-plugin/plugin.json",
			".claude/skills/s/SKILL.md",
			"engines.json",
			"hooks/hooks.json",
			"scripts/guard.sh",
		]);
		expect(
			JSON.parse(git("show", "v2.3.4:.claude-plugin/plugin.json")).version,
		).toBe("2.3.4");
		const shippedMarketplace = JSON.parse(
			git("show", "v2.3.4:.claude-plugin/marketplace.json"),
		);
		expect(
			shippedMarketplace.plugins.find((p: { name: string }) => p.name === "p")
				.source.ref,
		).toBe("v2.3.4");
		expect(git("show", "v2.3.4:.claude/skills/s/SKILL.md")).toBe(
			`run \`${PLUGIN_ROOT}/scripts/guard.sh\``,
		);
		expect(git("ls-tree", "v2.3.4", "scripts/guard.sh")).toMatch(/^100755 /);
		expect(git("log", "--format=%B", "-1", "v2.3.4^{commit}")).toContain(head);
		expect(git("rev-parse", "HEAD")).toBe(head);
		expect(git("status", "--porcelain")).toBe("");
	});

	it("releases the linked worktree it runs in, never its main checkout's dirty tree (#2412)", () => {
		landed();
		const wt = path.join(path.dirname(dir), "wt");
		git("worktree", "add", "-q", "--detach", wt);
		write("stray.txt", "a neighbour's scratch\n");
		const r = runInProcess(SCRIPT, [], {
			cwd: wt,
			env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
		});
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(git("tag", "--list")).toBe("v2.3.4");
	});

	it("refuses a red core where commands.test is declared, saying why", () => {
		write(
			".claude/workflow-core.json",
			JSON.stringify({
				founder: "F",
				commands: { test: "echo 3 tests failed; exit 1" },
			}),
		);
		git("add", "--all");
		git("commit", "-qm", "declare a failing test command");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/the core's suite failed.*\n3 tests failed/);
		expect(git("tag", "--list")).toBe("");
	});

	it("skips the red-core check where commands.test is undeclared", () => {
		expect(run().status).toBe(0);
	});

	it("refuses a minor cut that drops a helper-surface export the last release listed, naming the file and export and tagging nothing (#463)", () => {
		const surface = (names: string[]) =>
			write(
				"scripts/lib/helper-surface.json",
				JSON.stringify({ entryPoints: { "scripts/lib/h.js": names } }),
			);
		surface(["kept", "dropped"]);
		git("add", "--all");
		git("commit", "-qm", "declare a surface");
		priorRelease("v2.3.3");
		surface(["kept"]);
		git("add", "--all");
		git("commit", "-qm", "drop an export on a minor bump");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/helper surface breaks its contract — scripts\/lib\/h\.js no longer lists dropped, and v2\.3\.4 is not a major bump over v2\.3\.3/,
		);
		expect(git("tag", "--list", "v2.3.4")).toBe("");
	});
});
