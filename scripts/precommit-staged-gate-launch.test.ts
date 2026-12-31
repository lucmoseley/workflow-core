// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ROOT } from "./lib/precommit-gate-testkit.ts";
import {
	CHECK_STAGED,
	fixture,
	removeTempsPerCase,
	run,
	temps,
	WELL_FORMATTED,
	writeMeminfo,
} from "./lib/staged-gate-testkit.ts";

removeTempsPerCase();

describe("the pre-commit Biome gate's launch of Biome", () => {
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
			WFC_BIOME_WAIT_MS: "0",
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
});
