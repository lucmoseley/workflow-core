// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	asAdopter,
	commit,
	commitAt,
	git,
	landerSandbox,
	tmp,
	work,
} from "./lander-testkit.ts";
import {
	realRegistryGit,
	stubCoreScript,
	stubGatedGit,
} from "./queue-lander-adapters-testkit.ts";
import { runInProcess } from "./run-in-process.js";

landerSandbox({ coreHost: true });

describe("the adapters", () => {
	it("regenerates an adopter's read-edges with its resolved core's generator, WFC_PLUGIN_ROOT unset, dropping no member (#5309), relaying its cost line to the lander's log (#7929)", () => {
		vi.stubEnv("WFC_PLUGIN_ROOT", undefined);
		const edges = "docs/test-read-edges.json";
		const generator = path.resolve(__dirname, "../generate-test-read-edges.js");
		const render = () => {
			git(work, "add", "-A");
			expect(runInProcess(generator, [], { cwd: work }).status).toBe(0);
		};
		asAdopter();
		fs.mkdirSync(path.join(work, "docs"), { recursive: true });
		for (const name of ["a", "b"])
			fs.writeFileSync(path.join(work, "docs", `${name}.md`), name);
		render();
		const seed = commit("adopter seed");
		expect(
			fs.existsSync(path.join(work, "scripts/generate-test-read-edges.js")),
		).toBe(false);
		const pushRendered = (name: string) =>
			commitAt(name, seed, () => {
				fs.writeFileSync(
					path.join(work, `${name}.test.ts`),
					`import fs from "node:fs";\nimport path from "node:path";\nfs.readFileSync(path.resolve(__dirname, "docs/${name}.md"));\n`,
				);
				render();
			});
		const a = pushRendered("a");
		const b = pushRendered("b");
		const g = stubGatedGit();
		g.refs();
		const said = vi.spyOn(fs, "writeSync");
		let relayed = "";
		const merge = () => {
			try {
				return g.mergeMembers(seed, [
					{ name: "a", sha: a, pushedAt: 1 },
					{ name: "b", sha: b, pushedAt: 2 },
				]).result;
			} finally {
				relayed = said.mock.calls
					.filter(([fd]) => fd === 2)
					.map(([, text]) => String(text))
					.join("");
				said.mockRestore();
			}
		};
		const r = merge();

		expect(r.kind).toBe("merged");
		expect(relayed).toContain("lexed/read");
		const sha = r.kind === "merged" ? r.sha : "";
		git(work, "checkout", "-q", "--detach", sha);
		const landed = fs.readFileSync(path.join(work, edges), "utf8");
		render();
		expect(fs.readFileSync(path.join(work, edges), "utf8")).toBe(landed);
		expect(landed).toContain("a.test.ts");
		expect(landed).toContain("b.test.ts");
	});

	describe("an adopter's tree whose hook resolves a core other than the lander's own install (#5314)", () => {
		const edges = "docs/test-read-edges.json";
		const twoMembers = () => {
			asAdopter();
			fs.mkdirSync(path.join(work, "docs"), { recursive: true });
			fs.writeFileSync(path.join(work, edges), "{}\n");
			const seed = commit("adopter seed");
			const members = ["a", "b"].map((name, i) => ({
				name,
				sha: commitAt(name, seed, () =>
					fs.writeFileSync(path.join(work, `${name}.md`), name),
				),
				pushedAt: i + 1,
			}));
			return { seed, members };
		};

		it("runs the read-edges generator and the registry checker from the core the tree resolves", () => {
			const core = path.join(tmp, "pinned-core");
			const ran = path.join(tmp, "ran");
			const stub = (rel: string, extra = "") =>
				stubCoreScript(
					core,
					rel,
					`require("node:fs").appendFileSync(${JSON.stringify(ran)}, ${JSON.stringify(`${rel}\n`)});\n${extra}`,
				);
			stub("scripts/generate-test-read-edges.js");
			stub(
				"scripts/check-guard-registry.js",
				`process.stdout.write(${JSON.stringify(JSON.stringify({ outcome: "OK", summary: "OK: stub" }))});\n`,
			);
			const { seed, members } = twoMembers();
			vi.stubEnv("WORKFLOW_CORE_DIR", core);

			const r = realRegistryGit().mergeMembers(seed, members).result;

			expect(r.kind).toBe("merged");
			const lines = fs.readFileSync(ran, "utf8").split("\n");
			expect(lines).toContain("scripts/generate-test-read-edges.js");
			expect(lines).toContain("scripts/check-guard-registry.js");
		});

		it("refuses the member whose merge meets a tree resolving no core, carrying the resolver's reason", () => {
			const { seed, members } = twoMembers();
			vi.stubEnv("WORKFLOW_CORE_DIR", undefined);
			vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(tmp, "config"));

			const r = stubGatedGit().mergeMembers(seed, members).result;

			expect(r).toMatchObject({ kind: "refused", name: "a" });
			expect(r.kind === "refused" ? r.reason : "").toMatch(
				/^its tree's scripts\/lib\/resolve-core\.js finds no workflow-core to run its gate scripts with: resolve-core: no workflow-core directory for pin none — WORKFLOW_CORE_DIR and WORKFLOW_CORE_CHECKOUT are unset/,
			);
		});
	});
});
