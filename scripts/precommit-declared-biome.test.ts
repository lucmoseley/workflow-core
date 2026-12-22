// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BIOME_STAGED_COMMAND } from "./lib/biome-allowlist.js";
import {
	biomeFixture,
	buildDeclaresBiome,
	MAPPED,
} from "./lib/precommit-declared-biome-testkit.ts";

describe("the pre-commit check_staged gate on a biome check --staged command (#2775)", () => {
	it("refuses an npm run whose script maps, naming the mapped command, before the script runs", () => {
		const { run: commit } = biomeFixture(
			"npm run check:staged",
			buildDeclaresBiome("biome check --staged --no-errors-on-unmatched"),
		);
		const { code, out, ran } = commit();
		expect(code).toBe(1);
		expect(out).toContain(
			'pre-commit: check_staged "npm run check:staged" (.claude/workflow-core.json) runs biome check --staged through package.json script "check:staged"',
		);
		expect(out).toContain(`Declare check_staged instead as '${MAPPED}'.`);
		expect(ran("check_staged")).toBe(false);
	});

	it.each([
		"yarn run biome check --staged --write",
		"bun run biome check --staged --write",
	])(
		"refuses %j, a run no script answers, before it runs (#3944)",
		(command) => {
			const { run: commit } = biomeFixture(command, {
				devDependencies: { "@biomejs/biome": "2.0.0" },
			});
			const { code, out, ran } = commit();
			expect(code).toBe(1);
			expect(out).toContain("runs Biome through");
			expect(out).toContain(
				`Declare check_staged instead as '${BIOME_STAGED_COMMAND} <flags>'`,
			);
			expect(ran("check_staged")).toBe(false);
		},
	);

	it("refuses a write-flag script the same way, leaving its worktree file unwritten", () => {
		const { root, run: commit } = biomeFixture(
			"npm run check:staged",
			buildDeclaresBiome(
				"biome check --staged --write --no-errors-on-unmatched",
			),
		);
		const { code, out, ran } = commit();
		expect(code).toBe(1);
		expect(out).toContain("auto-fix on commit dropped");
		expect(out).toContain(`Declare check_staged instead as '${MAPPED}'.`);
		expect(ran("check_staged")).toBe(false);
		expect(fs.readFileSync(path.join(root, "app/x.ts"), "utf8")).toBe(
			"export {};\n",
		);
	});

	it.each(["pnpm run", "npm rum", "npm urn", "npm ur"])(
		"refuses a %s whose script maps, as the npm run one (#3627)",
		(verb) => {
			const { run: commit } = biomeFixture(
				`${verb} check:staged`,
				buildDeclaresBiome("biome check --staged --no-errors-on-unmatched"),
			);
			const { code, out, ran } = commit();
			expect(code).toBe(1);
			expect(out).toContain(`Declare check_staged instead as '${MAPPED}'.`);
			expect(ran("check_staged")).toBe(false);
		},
	);

	it("refuses a declared check_staged that is itself biome check --staged", () => {
		const { run: commit } = biomeFixture(
			"biome check --staged --no-errors-on-unmatched",
			buildDeclaresBiome("unused"),
		);
		const { code, out, ran } = commit();
		expect(code).toBe(1);
		expect(out).toContain(`Declare check_staged instead as '${MAPPED}'.`);
		expect(ran("check_staged")).toBe(false);
	});

	describe("through npm's workspace selectors (#4041)", () => {
		const inWorkspace = (command: string, scripts: object) => {
			const fixtureRun = biomeFixture(command, {
				workspaces: ["web"],
				devDependencies: { "@biomejs/biome": "2.0.0" },
			});
			const web = path.join(fixtureRun.root, "web");
			fs.mkdirSync(web);
			fs.writeFileSync(
				path.join(web, "package.json"),
				JSON.stringify({ scripts }),
			);
			return fixtureRun;
		};

		it.each([
			"npm run cs -w web",
			"npm run cs --workspace=web",
			"npm -w web run cs",
			"npm --workspace web run cs",
			"npm run cs --workspaces",
			"npm run cs -ws",
			"npm run --workspaces cs",
		])("refuses %s before Biome runs", (command) => {
			const { run: commit } = inWorkspace(command, {
				cs: "biome check --staged --write",
			});
			const { code, out, ran } = commit();
			expect(code).toBe(1);
			expect(out).toContain("runs it in web");
			expect(out).toContain(`'${BIOME_STAGED_COMMAND} <flags>'`);
			expect(ran("check_staged")).toBe(false);
		});

		it("runs npm run lint -w web, whose script runs no Biome", () => {
			const { run: commit } = inWorkspace("npm run lint -w web", {
				lint: "touch ../RAN-check_staged",
			});
			const { code, ran } = commit();
			expect(code).toBe(0);
			expect(ran("check_staged")).toBe(true);
		});
	});
});
