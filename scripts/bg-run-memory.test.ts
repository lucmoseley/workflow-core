// @vitest-environment node

import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	KILLED_LIFETIME_S,
	QUICK_BEAT,
	root,
	run,
	runFile,
	SCRIPT,
} from "./lib/bg-run-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

describe("the memory sample's descendant walk (mantahostels#2683)", () => {
	it.each([
		["forked-worker", "worker.sh"],
		["paren-worker", "w) x y"],
	])(
		"counts a grandchild the wrapped command forks, not just its own launcher (%s, named `%s`)",
		async (name, file) => {
			const workerPath = join(root, file);
			writeFileSync(
				workerPath,
				`#!/bin/sh\nx=$(head -c 20000000 /dev/zero | tr '\\0' 'a')\nsleep ${KILLED_LIFETIME_S}\n`,
				{ mode: 0o755 },
			);
			const proc = spawn(
				SCRIPT,
				["run", name, "sh", "-c", `${shellQuote(workerPath)} & wait`],
				{ env: buildEnv(QUICK_BEAT) },
			);

			let memContent = "";
			try {
				await waitUntil("the sampled rss to pass 15 MB", () => {
					memContent = runFile(name, "mem");
					return Number(memContent.match(/rss_kb=(\d+)/)?.[1] ?? 0) > 15_000;
				});
			} finally {
				proc.kill("SIGKILL");
			}

			expect(memContent).toMatch(/rss_truncated=false/);
		},
	);

	it("keeps a pid that exits mid-scan off the caller's stderr", () => {
		const r = run(
			[
				"run",
				"churn",
				"sh",
				"-c",
				"i=0; while [ $i -lt 1000 ]; do /bin/true & /bin/true & wait; i=$((i+1)); done",
			],
			QUICK_BEAT,
		);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toMatch(/\/proc\/\d+\/stat/);
	});

	it("marks the sample truncated when the descendant cap is hit, so a capped sum is never read as a complete one (mantahostels#2683)", async () => {
		const name = "capped-worker";
		const workerPath = join(root, "worker-capped.sh");
		writeFileSync(workerPath, `#!/bin/sh\nsleep ${KILLED_LIFETIME_S}\n`, {
			mode: 0o755,
		});
		const proc = spawn(
			SCRIPT,
			["run", name, "sh", "-c", `${shellQuote(workerPath)} & wait`],
			{
				env: buildEnv({ ...QUICK_BEAT, WFC_BG_MAX_DESCENDANTS: "1" }),
			},
		);

		let memContent = "";
		try {
			await waitUntil("a memory sample", () => {
				memContent = runFile(name, "mem");
				return memContent !== "";
			});
		} finally {
			proc.kill("SIGKILL");
		}

		expect(memContent).toMatch(/rss_truncated=true/);
	});
});
