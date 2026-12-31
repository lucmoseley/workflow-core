// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	INSTALL_ARGS,
	newRepoSuite,
	RUN_TIMEOUT_MS,
	SOURCE_IGNORE,
	sandbox,
	statusOf,
} from "./new-repo-testkit.ts";

newRepoSuite();

const DECLARED = INSTALL_ARGS.slice(-2);
const VERSIONS = Object.fromEntries(
	DECLARED.map((spec) => {
		const at = spec.lastIndexOf("@");
		return [spec.slice(0, at), spec.slice(at + 1)];
	}),
);

describe("new-repo.js installing the packages its first commit's checks load", () => {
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
});
