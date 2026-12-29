// @vitest-environment node
// full-sweep-only: #8650

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CHILD_MAX_BUFFER } from "../../../../scripts/lib/child-buffer.mts";
import {
	CHECKOUT,
	HAS_GITLEAKS,
	INSTALL_ARGS,
	newRepoSuite,
	RUN_TIMEOUT_MS,
	SOURCE_IGNORE,
	sandbox,
	statusOf,
} from "./new-repo-testkit.ts";

newRepoSuite();

const CORE_DATA = /^docs\/(?:data|research)\//;
const copies: string[] = [];
afterAll(() => {
	for (const dir of copies) fs.rmSync(dir, { recursive: true, force: true });
});

function copyCoreWithoutPackages() {
	const to = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "new-repo-core-")),
	);
	copies.push(to);
	const tracked = execFileSync("git", ["ls-files", "-z"], {
		cwd: CHECKOUT,
		encoding: "utf8",
		maxBuffer: CHILD_MAX_BUFFER,
	})
		.split("\0")
		.filter((f) => f && !CORE_DATA.test(f));
	for (const f of tracked) {
		const from = path.join(CHECKOUT, f);
		const at = path.join(to, f);
		const stat = fs.lstatSync(from, { throwIfNoEntry: false });
		if (!stat) continue;
		fs.mkdirSync(path.dirname(at), { recursive: true });
		if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), at);
		else fs.copyFileSync(from, at);
	}
	return to;
}

const DECLARED = INSTALL_ARGS.slice(-2);
const VERSIONS = Object.fromEntries(
	DECLARED.map((spec) => {
		const at = spec.lastIndexOf("@");
		return [spec.slice(0, at), spec.slice(at + 1)];
	}),
);

const readCommitted = (s: ReturnType<typeof sandbox>, ...files: string[]) =>
	s.git("ls-tree", "--name-only", "HEAD", "--", ...files).split("\n");

describe("new-repo.js installing the packages its first commit's checks load", () => {
	it.skipIf(!HAS_GITLEAKS)(
		"takes an empty repo through its own hooks to a push from a core holding no node_modules (#8650)",
		() => {
			const s = sandbox({ checkout: copyCoreWithoutPackages() });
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
		"stops, exit 1, on a failed install and exit 2 on dependencies that cannot resolve, and --resume finishes",
		() => {
			const s = sandbox({ hooks: false });
			const failing = path.join(s.sb, "fail/npm");
			fs.writeFileSync(failing, "ENOTFOUND");
			const r = s.run();
			expect(r.status, r.stdout).toBe(1);
			expect(r.stdout).toContain(
				"hook packages  STOPPED — npm install exited 1\nnpm error code ENOTFOUND\n",
			);
			fs.writeFileSync(failing, "ERESOLVE");
			const clash = s.resume();
			expect(clash.status, clash.stdout).toBe(2);
			expect(clash.stdout).toContain(
				`Manual step: fix the dependency clash in ${path.join(s.clone, "package.json")}\n`,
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
					devDependencies: VERSIONS,
				}),
			);
			for (const name of Object.keys(VERSIONS)) {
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
