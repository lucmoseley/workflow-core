// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	FULL_FLAG,
	fakeChild,
	fakeFs,
	isolateEach,
	repoWithDeps,
	sink,
} from "./lib/run-vitest-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";
import { FULL_CAUSES } from "./lib/test-pass-marker.js";
import { main } from "./run-vitest.js";

isolateEach();

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("`--full`, the expand half of mantahostels#2278's default flip (mantahostels#3206)", () => {
		it("accepts each of the six causes and carries it to the child's env (#182)", async () => {
			for (const cause of FULL_CAUSES) {
				const dir = repoWithDeps();
				let env: Record<string, string> = {};
				await main([`${FULL_FLAG}=${cause}`], {
					root: dir,
					out: sink(),
					err: sink(),
					fs: fakeFs(),
					spawnFn: (
						_bin: string,
						_a: string[],
						opts: { env: Record<string, string> },
					) => {
						env = opts.env;
						return fakeChild({ code: 0 });
					},
				});
				expect(readLaunch(env).fullCause).toBe(cause);
			}
		});
	});
});
