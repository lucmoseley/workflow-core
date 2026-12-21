// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	git,
	landed,
	manifests,
	PLUGIN_ROOT,
	priorRelease,
	run,
	SCRIPT,
	write,
} from "./lib/release-plugin-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("release-plugin", () => {
	it("refuses a HEAD origin/main does not hold, tagging nothing (#2408)", () => {
		landed();
		write("later.txt", "queued on landing\n");
		git("add", "--all");
		git("commit", "-qm", "unlanded");
		const r = run({}, { onMain: false });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("HEAD is not on origin/main");
		expect(git("tag", "--list")).toBe("");
	});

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

	it("refuses while migrations/hold.txt stands at HEAD, quoting it and tagging nothing (#4252)", () => {
		write("migrations/hold.txt", "Held until the rollout ships.\n");
		git("add", "--all");
		git("commit", "-qm", "hold");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("releases are held by migrations/hold.txt");
		expect(r.stderr).toContain("Held until the rollout ships.");
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses a commit from before the hold while origin/main carries it (#4252)", () => {
		write("migrations/hold.txt", "Held until the rollout ships.\n");
		git("add", "--all");
		git("commit", "-qm", "hold");
		landed();
		git("checkout", "-q", "--detach", "HEAD~1");
		const r = run({}, { onMain: false });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("releases are held by migrations/hold.txt");
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses a version already tagged, naming the tag", () => {
		expect(run().status).toBe(0);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/tag v2\.3\.4 already exists/);
	});

	it("refuses where the marketplace pins another ref, naming both refs and tagging nothing", () => {
		manifests("2.3.5", "v2.3.4");
		git("commit", "-qam", "bump without the pin");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/pins p to v2\.3\.4, not v2\.3\.5/);
		expect(git("tag", "--list")).toBe("");
	});

	it("refuses a dirty working tree, tagging nothing", () => {
		write(".claude/skills/s/SKILL.md", "an uncommitted edit\n");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/working tree is dirty/);
		expect(git("tag", "--list")).toBe("");
	});

	describe("the standards base's line pins (#961)", () => {
		const base = (body: string) => {
			write("docs/code-standards-base.md", body);
			git("add", "--all");
			git("commit", "-qm", "write a base");
		};

		it("refuses a base line pin into each kind of file the release leaves behind, naming every pin", () => {
			write("scripts/release-plugin.js", "a\nb\nc\n");
			write("scripts/fixtures/case.json", "{}\n");
			write("lib/core-only.js", "a\nb\n");
			base(
				[
					"# Base",
					"",
					"Left behind — `scripts/release-plugin.js:2-3`.",
					"A test — `scripts/guard.test.ts:1`.",
					"A fixture — `scripts/fixtures/case.json:1`.",
					"Never copied — `lib/core-only.js:2`.",
					"Absent — `scripts/gone.js:1`.",
					"No path on its line — `:4`.",
					"Shipped — `scripts/guard.sh:2`.",
					"",
				].join("\n"),
			);

			const r = run();
			expect(r.status).toBe(1);
			for (const pin of [
				"`scripts/release-plugin.js:2-3` (line 3)",
				"`scripts/guard.test.ts:1` (line 4)",
				"`scripts/fixtures/case.json:1` (line 5)",
				"`lib/core-only.js:2` (line 6)",
				"`scripts/gone.js:1` (line 7)",
				"`:4` (line 8)",
			]) {
				expect(r.stderr).toContain(pin);
			}
			expect(r.stderr).not.toContain("scripts/guard.sh:2");
			expect(r.stderr).toMatch(/write the example into the text/);
			expect(git("tag", "--list")).toBe("");
		});

		it("refuses a base line pin into a directory, which opens no line, saying why (#1259)", () => {
			base("A directory — `scripts:1`.\nShipped — `scripts/guard.sh:2`.\n");
			const r = run();
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"`scripts:1` (line 1), as no file opens at scripts",
			);
			expect(r.stderr).not.toContain("scripts/guard.sh:2");
			expect(git("tag", "--list")).toBe("");
		});

		it("passes a base whose every line pin is into a shipped file", () => {
			base(
				"Shipped — `scripts/guard.sh:2` and `.claude/skills/s/SKILL.md:1`.\n",
			);
			const r = run();
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(git("tag", "--list")).toBe("v2.3.4");
		});

		it("releases a tree with no base, refusing nothing", () => {
			const r = run();
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(git("tag", "--list")).toBe("v2.3.4");
		});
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
