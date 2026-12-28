// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	HAS_GITLEAKS,
	INSTALL_ARGS,
	newRepoSuite,
	RUN_TIMEOUT_MS,
	SOURCE_IGNORE,
	sandbox,
	statusOf,
} from "./new-repo-testkit.ts";

newRepoSuite();

const DECLARED = INSTALL_ARGS.slice(-2);

const readCommitted = (s: ReturnType<typeof sandbox>, ...files: string[]) =>
	s.git("ls-tree", "--name-only", "HEAD", "--", ...files).split("\n");

describe("new-repo.js installing the packages its first commit's checks load", () => {
	it.skipIf(!HAS_GITLEAKS).each([
		["an empty repo", null],
		["a copied repo", SOURCE_IGNORE],
	])(
		"takes %s through its own hooks to a push from a core holding no node_modules (#8650)",
		(_, source) => {
			const s = sandbox({ source, corePackages: false });
			const r = s.run();
			expect(r.status, r.stdout + r.stderr).toBe(0);
			expect(statusOf(r.stdout, "push")).toBe("done");
			expect(s.readNpmCalls()).toEqual([INSTALL_ARGS]);
			expect(readCommitted(s, "package.json", "package-lock.json")).toEqual([
				"package-lock.json",
				"package.json",
			]);
			expect(s.git("ls-files", "node_modules")).toBe("");
			expect(s.git("status", "--porcelain", "--untracked-files=all")).toBe(
				"?? .claude/settings.local.json",
			);
		},
		2 * RUN_TIMEOUT_MS,
	);

	it(
		"stops, exit 1, on a failed install, and --resume finishes",
		() => {
			const s = sandbox({ hooks: false });
			const failing = path.join(s.sb, "fail/npm");
			fs.writeFileSync(failing, "");
			const r = s.run();
			expect(r.status, r.stdout).toBe(1);
			expect(r.stdout).toContain(
				"hook packages  STOPPED — npm install exited 1\nnpm error code ENOTFOUND\n",
			);
			fs.rmSync(failing);
			const again = s.resume();
			expect(again.status, again.stdout).toBe(0);
			expect(statusOf(again.stdout, "hook packages")).toBe("done");
			expect(s.git("show", "HEAD:.gitignore").split("\n")[0]).toBe(
				"/node_modules",
			);
		},
		2 * RUN_TIMEOUT_MS,
	);

	it(
		"stops, exit 2, on a source repo locked by another package manager, and commits its lockfile once installed by hand",
		() => {
			const s = sandbox({
				source: SOURCE_IGNORE,
				sourceFiles: { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" },
				hooks: false,
			});
			const what = `${DECLARED.join(", ")} as dev dependencies with pnpm`;
			expect(s.run("--dry-run").stdout).toContain(
				`hook packages  would — stop for you to install ${what}, which the first commit's checks load\n`,
			);
			const r = s.run();
			expect(r.status, r.stdout).toBe(2);
			expect(r.stdout).toContain(
				`Manual step: install ${what} in ~/tides, into node_modules\n`,
			);
			expect(s.readNpmCalls()).toEqual([]);

			const manifest = path.join(s.clone, "package.json");
			fs.writeFileSync(
				manifest,
				JSON.stringify({
					...JSON.parse(fs.readFileSync(manifest, "utf8")),
					devDependencies: Object.fromEntries(
						DECLARED.map((spec) => {
							const at = spec.lastIndexOf("@");
							return [spec.slice(0, at), spec.slice(at + 1)];
						}),
					),
				}),
			);
			for (const name of ["@wasm-fmt/shfmt", "js-yaml"]) {
				const dir = path.join(s.clone, "node_modules", name);
				fs.mkdirSync(dir, { recursive: true });
				fs.writeFileSync(path.join(dir, "package.json"), "{}\n");
			}
			fs.appendFileSync(path.join(s.clone, "pnpm-lock.yaml"), "# by hand\n");

			const again = s.resume();
			expect(again.status, again.stdout).toBe(0);
			expect(statusOf(again.stdout, "hook packages")).toBe("skipped");
			expect(s.readNpmCalls()).toEqual([]);
			expect(s.git("show", "HEAD:pnpm-lock.yaml")).toContain("# by hand");
		},
		3 * RUN_TIMEOUT_MS,
	);

	it(
		"commits the lockfile where the source repo's .gitignore hides it",
		() => {
			const s = sandbox({
				source: `${SOURCE_IGNORE}package-lock.json\n`,
				hooks: false,
			});
			const r = s.run();
			expect(r.status, r.stdout).toBe(0);
			expect(readCommitted(s, "package-lock.json")).toEqual([
				"package-lock.json",
			]);
		},
		2 * RUN_TIMEOUT_MS,
	);
});
