// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyBiomeConfig } from "./lib/biome-config-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { inferCommands } from "./lib/infer-commands.js";
import { buildMeminfo } from "./lib/meminfo-fake.ts";
import {
	coreCall,
	writeCheckerDelegates,
} from "./lib/precommit-gate-testkit.ts";

const ROOT = path.join(__dirname, "..");
const CHECK_STAGED: string = JSON.parse(
	fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
).scripts["check:staged"];

const temps: string[] = [];

function writeMeminfo(availableMb: number): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "staged-gate-mem-"));
	temps.push(dir);
	const file = path.join(dir, "meminfo");
	fs.writeFileSync(
		file,
		buildMeminfo({ availableMb, swapTotalMb: 0, swapFreeMb: 0 }),
	);
	return file;
}

afterEach(() => {
	for (const t of temps.splice(0))
		fs.rmSync(t, { recursive: true, force: true });
});

const configured = defineTemplate((root) => {
	execFileSync("git", ["init", "-q", "."], { cwd: root });
	execFileSync("git", ["config", "user.email", "t@t"], { cwd: root });
	execFileSync("git", ["config", "user.name", "t"], { cwd: root });
	writeCheckerDelegates(root, ["biome-staged.js"]);
	fs.writeFileSync(path.join(root, ".gitignore"), "");
	execFileSync("git", ["add", "--", ".gitignore", ...copyBiomeConfig(root)], {
		cwd: root,
	});
	execFileSync("git", ["commit", "-qm", "config"], { cwd: root });
});

function fixture(files: Record<string, string>): string {
	const root = configured.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "staged-gate-")),
	);
	temps.push(root);
	stage(root, files);
	return root;
}

function stage(root: string, files: Record<string, string>): void {
	for (const [rel, body] of Object.entries(files)) {
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, body);
		execFileSync("git", ["add", "--", rel], { cwd: root });
	}
}

function run(
	cwd: string,
	command: string,
	env: Record<string, string> = {},
): { code: number; output: string } {
	try {
		const stdout = execFileSync("sh", ["-c", command], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			env: {
				...process.env,
				PATH: `${path.join(ROOT, "node_modules", ".bin")}:${process.env.PATH}`,
				WFC_MEMINFO: writeMeminfo(1_000_000),
				...env,
			},
		});
		return { code: 0, output: stdout };
	} catch (e) {
		const err = e as { status?: number; stdout?: string; stderr?: string };
		return {
			code: err.status ?? 1,
			output: `${err.stdout ?? ""}${err.stderr ?? ""}`,
		};
	}
}

const BADLY_FORMATTED = "export function f() {\n  return 'x';\n}\n";
const WELL_FORMATTED = 'export function f() {\n\treturn "x";\n}\n';

const IGNORED_PATHS: Record<string, string> = {
	"docs/gen.js": BADLY_FORMATTED,
	"public/app.js": BADLY_FORMATTED,
	".claude/worktrees/agent-abc123/gen.js": BADLY_FORMATTED,
	".claude/settings.json": '{\n  "a": 1\n}\n',
	"skills-lock.json": '{\n  "a": 1\n}\n',
};

describe("the pre-commit Biome gate", () => {
	it("passes a commit whose every path Biome ignores", () => {
		const repo = fixture(IGNORED_PATHS);

		expect(run(repo, CHECK_STAGED).code).toBe(0);
	});

	it("fails that same commit without --no-errors-on-unmatched, saying no files were processed", () => {
		const repo = fixture(IGNORED_PATHS);

		const stripped = CHECK_STAGED.replace(" --no-errors-on-unmatched", "");
		expect(stripped, "the flag is gone from check:staged").not.toBe(
			CHECK_STAGED,
		);

		const { code, output } = run(repo, stripped);
		expect(code).not.toBe(0);
		expect(output).toContain("No files were processed");
	});

	it("still reports a staged file Biome does cover", () => {
		const repo = fixture({
			...IGNORED_PATHS,
			"scripts/bad.ts": BADLY_FORMATTED,
		});

		const { code, output } = run(repo, CHECK_STAGED);
		expect(code).not.toBe(0);
		expect(output).toContain("scripts/bad.ts");
	});

	it("covers a skill's own scripts under .claude", () => {
		const repo = fixture({
			".claude/skills/roadmap-edit/scripts/gen.js": BADLY_FORMATTED,
		});

		const { code, output } = run(repo, CHECK_STAGED);
		expect(code).not.toBe(0);
		expect(output).toContain(".claude/skills/roadmap-edit/scripts/gen.js");
	});

	it("passes a staged blob whose worktree copy a neighbour has since broken (#2429)", () => {
		const repo = fixture({ "scripts/mine.ts": WELL_FORMATTED });
		fs.writeFileSync(path.join(repo, "scripts/mine.ts"), BADLY_FORMATTED);

		const { code, output } = run(repo, CHECK_STAGED);
		expect(output).not.toContain("scripts/mine.ts");
		expect(code).toBe(0);
	});

	function runAdopted(
		repo: string,
		env: Record<string, string> = {},
	): { code: number; output: string } {
		fs.writeFileSync(
			path.join(repo, "package.json"),
			JSON.stringify({
				scripts: {
					"check:staged": "biome check --staged --no-errors-on-unmatched",
				},
				devDependencies: { "@biomejs/biome": "2.0.0" },
			}),
		);
		const command = inferCommands(repo).check_staged?.command ?? "";
		expect(command).toContain("biome-staged.js");
		return run(repo, command, { WFC_PLUGIN_ROOT: ROOT, ...env });
	}

	function runRelative(repo: string): { code: number; output: string } {
		fs.mkdirSync(path.join(repo, "node_modules", ".bin"), { recursive: true });
		fs.symlinkSync(
			path.join(ROOT, "node_modules", ".bin", "biome"),
			path.join(repo, "node_modules", ".bin", "biome"),
		);
		const relativePath = `./node_modules/.bin:${path.dirname(process.execPath)}:/usr/bin:/bin`;
		return runAdopted(repo, { PATH: relativePath });
	}

	it("passes a clean blob through a relative PATH entry, as in a main checkout (#4079)", () => {
		const { code, output } = runRelative(
			fixture({ "scripts/mine.ts": WELL_FORMATTED }),
		);
		expect(output).not.toContain("would not start");
		expect(code).toBe(0);
	});

	it("refuses a broken blob through a relative PATH entry, naming it (#4079)", () => {
		const { code, output } = runRelative(
			fixture({ "scripts/mine.ts": BADLY_FORMATTED }),
		);
		expect(code).toBe(1);
		expect(output).toContain("scripts/mine.ts");
	});

	it("passes that blob through an adopter's inferred check_staged (#2540)", () => {
		const repo = fixture({ "scripts/mine.ts": WELL_FORMATTED });
		fs.writeFileSync(path.join(repo, "scripts/mine.ts"), BADLY_FORMATTED);

		const { code, output } = runAdopted(repo);
		expect(output).not.toContain("scripts/mine.ts");
		expect(code).toBe(0);
	});

	it("refuses a broken staged blob through an adopter's inferred check_staged, naming it", () => {
		const repo = fixture({ "scripts/mine.ts": BADLY_FORMATTED });
		fs.writeFileSync(path.join(repo, "scripts/mine.ts"), WELL_FORMATTED);

		const { code, output } = runAdopted(repo);
		expect(code).not.toBe(0);
		expect(output).toContain("scripts/mine.ts");
	});

	it("refuses a staged blob whose worktree copy is clean, naming it", () => {
		const repo = fixture({ "scripts/mine.ts": BADLY_FORMATTED });
		fs.writeFileSync(path.join(repo, "scripts/mine.ts"), WELL_FORMATTED);

		const { code, output } = run(repo, CHECK_STAGED);
		expect(code).not.toBe(0);
		expect(output).toContain("scripts/mine.ts");
	});

	it("reads an unstaged tracked file a staged one imports", () => {
		const repo = fixture({
			"scripts/b.ts": 'import { a } from "./a.ts";\n\nexport const b = a;\n',
		});
		execFileSync("git", ["commit", "-qm", "b"], { cwd: repo });
		stage(repo, {
			"scripts/a.ts":
				'import { b } from "./b.ts";\n\nexport const a = 1;\nexport const c = b;\n',
		});

		const { code, output } = run(repo, CHECK_STAGED);
		expect(code).not.toBe(0);
		expect(output).toContain("noImportCycles");
	});

	function outOfTreeStoreRepo(): string {
		const store = fs.mkdtempSync(path.join(os.tmpdir(), "staged-gate-store-"));
		temps.push(store);
		const pkg = path.join(store, "node_modules", "fakepkg");
		fs.mkdirSync(pkg, { recursive: true });
		fs.writeFileSync(
			path.join(pkg, "package.json"),
			JSON.stringify({
				name: "fakepkg",
				version: "1.0.0",
				license: "GPL-3.0-only",
				types: "index.d.ts",
				main: "index.js",
			}),
		);
		fs.writeFileSync(
			path.join(pkg, "index.d.ts"),
			"export declare function later(): Promise<number>;\n/** @deprecated */\nexport declare function old(): number;\n",
		);
		fs.writeFileSync(path.join(pkg, "index.js"), "");
		const repo = fixture({
			"package.json": `${JSON.stringify(
				{ name: "r", dependencies: { fakepkg: "1.0.0" } },
				null,
				"\t",
			)}\n`,
			"scripts/use.ts":
				'import { later, old } from "fakepkg";\n\nexport function run(): number {\n\tlater();\n\tif (later()) return 0;\n\treturn old();\n}\n',
		});
		fs.symlinkSync(
			path.join(store, "node_modules"),
			path.join(repo, "node_modules"),
		);
		return repo;
	}

	const NodeModulesRules = [
		"noUntrustedLicenses",
		"noFloatingPromises",
		"noMisusedPromises",
		"noDeprecatedImports",
	];

	const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), "staged-gate-mount-"));
	temps.push(probeDir);
	const canMount =
		spawnSync("unshare", ["-rm", "mount", "--bind", probeDir, probeDir])
			.status === 0;

	it.skipIf(!canMount)(
		"reads a third-party import's licence and types through an out-of-tree node_modules (#4639)",
		() => {
			const { code, output } = run(outOfTreeStoreRepo(), CHECK_STAGED);
			expect(code).toBe(1);
			for (const rule of NodeModulesRules)
				expect(output).toContain(`/${rule} `);
		},
	);

	it("runs unmounted, saying so, where the host refuses the mount (#4639)", () => {
		const repo = outOfTreeStoreRepo();
		const bin = path.join(repo, ".refusing-bin");
		fs.mkdirSync(bin);
		fs.writeFileSync(
			path.join(bin, "unshare"),
			"#!/bin/sh\necho 'unshare failed: Operation not permitted' >&2\nexit 1\n",
			{ mode: 0o755 },
		);

		const { code, output } = run(repo, `${CHECK_STAGED} 2>&1`, {
			PATH: `${bin}:${path.join(ROOT, "node_modules", ".bin")}:${process.env.PATH}`,
		});
		expect(output).toContain("could not mount node_modules");
		for (const rule of NodeModulesRules)
			expect(output).not.toContain(`/${rule} `);
		expect(code).toBe(0);
	});

	function stub(repo: string, name: string, body: string): string {
		const file = path.join(repo, `.stub-${name}`);
		fs.writeFileSync(file, `#!/bin/sh\n${body}`, { mode: 0o755 });
		return file;
	}

	const selfKillingBiome = "kill -TERM $$\n";

	function checkStagedWithBiome(repo: string, body: string) {
		return run(repo, `${CHECK_STAGED} 2>&1`, {
			WFC_BIOME: stub(repo, "biome", body),
		});
	}

	function expectSignalRefusal({ code, output }: ReturnType<typeof run>) {
		expect(code).toBe(2);
		expect(output).toContain("killed by SIGTERM");
		expect(output).toContain("earlyoom");
	}

	it("waits for memory before launching Biome, and names the wait's expiry (#7304)", () => {
		const repo = fixture({ "scripts/ok.ts": WELL_FORMATTED });
		const marker = path.join(repo, ".biome-ran");
		const { code, output } = run(repo, `${CHECK_STAGED} 2>&1`, {
			WFC_BIOME: stub(repo, "biome", `touch '${marker}'\n`),
			WFC_MEMINFO: writeMeminfo(100),
			WFC_STAGED_BIOME_WAIT_MS: "0",
		});
		expect(code).toBe(2);
		expect(output).toMatch(
			/biome-staged: waited 0 s for memory and Biome never launched: 100 MB available.*commit again once memory recovers/,
		);
		expect(fs.existsSync(marker)).toBe(false);
	});

	it("names the signal, and the memory killer, when Biome is killed (#6946)", () => {
		const repo = fixture({ "scripts/ok.ts": WELL_FORMATTED });
		expectSignalRefusal(checkStagedWithBiome(repo, selfKillingBiome));
	});

	it("reads the npm wrapper's 128+N relay of a killed Biome as the signal (#6946)", () => {
		const repo = fixture({ "scripts/ok.ts": WELL_FORMATTED });
		expectSignalRefusal(checkStagedWithBiome(repo, "exit 143\n"));
	});

	it("adds no line to a Biome finding (#6946)", () => {
		const repo = fixture({ "scripts/ok.ts": WELL_FORMATTED });
		const { code, output } = checkStagedWithBiome(
			repo,
			"echo 'scripts/ok.ts lint/fake'\nexit 1\n",
		);
		expect(code).toBe(1);
		expect(output).toBe("scripts/ok.ts lint/fake\n");
	});

	it.skipIf(!canMount)(
		"names the signal when Biome is killed inside the real unshare mount (#6946)",
		() => {
			expectSignalRefusal(
				checkStagedWithBiome(outOfTreeStoreRepo(), selfKillingBiome),
			);
		},
	);

	it("passes an intent-to-add path, which the commit does not carry", () => {
		const repo = fixture({});
		fs.mkdirSync(path.join(repo, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(repo, "scripts/later.ts"), BADLY_FORMATTED);
		execFileSync("git", ["add", "-N", "--", "scripts/later.ts"], { cwd: repo });

		expect(run(repo, CHECK_STAGED).code).toBe(0);
	});

	it("is what .husky/pre-commit runs", () => {
		const hook = fs.readFileSync(
			path.join(ROOT, ".husky", "pre-commit"),
			"utf8",
		);

		expect(hook).toContain(
			`${coreCall("node", "scripts/lib/workflow-core-config.js")} command check_staged`,
		);
		expect(
			JSON.parse(
				fs.readFileSync(path.join(ROOT, ".claude/workflow-core.json"), "utf8"),
			).commands.check_staged,
		).toBe("npm run check:staged");
	});
});
