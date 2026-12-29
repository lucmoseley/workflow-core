// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	BASHRC,
	newRepoSuite,
	RUN_TIMEOUT_MS,
	sandbox,
	statusOf,
	TIDES_APPENDED,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js on an empty project", () => {
	it(
		"finds every step done on a second run and on --resume, filing no second map (#2460)",
		() => {
			const s = sandbox({ hooks: false });
			const r = s.run();
			expect(r.status, r.stdout).toBe(0);
			for (const again of [s.run(), s.resume()]) {
				expect(again.status, again.stdout).toBe(0);
				for (const step of [
					"github repo",
					"clone",
					"bashrc",
					"hook packages",
					"first map",
					"project",
					"plugin reads",
					"commit",
					"push",
				])
					expect(statusOf(again.stdout, step), step).toBe("skipped");
			}
			expect(s.readState().issues).toHaveLength(1);
			expect(fs.readFileSync(s.rc, "utf8")).toBe(
				`${BASHRC}\n${TIDES_APPENDED}\n`,
			);
			expect(s.readBackups()).toHaveLength(1);
		},
		3 * RUN_TIMEOUT_MS,
	);
});
