// @vitest-environment node

import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	check,
	runFile,
	SCRIPT,
} from "./lib/bg-run-testkit.ts";
import { pollLines, wedged } from "./lib/bg-run-watcher-testkit.ts";
import { waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

describe("the suite ceiling's backstop (#2704)", () => {
	it("polls at most every 5 s and never past the kill's due time, whatever the heartbeat (#2680)", async () => {
		const child = spawn(SCRIPT, wedged("slowbeat", -8), {
			env: buildEnv({ WFC_BG_CEILING_GRACE_S: "0", WFC_BG_HEARTBEAT_S: "600" }),
		});
		try {
			await waitUntil(
				"the run's status",
				() => runFile("slowbeat", "status") !== "",
			);
		} finally {
			child.kill("SIGKILL");
		}

		expect(check("slowbeat").stdout).toContain("ceiling-kill");
		const naps = pollLines(/^nap /).map((l) => Number(l.slice(4)));
		expect(naps.length).toBeGreaterThan(0);
		expect(naps.every((n) => n <= 5)).toBe(true);
		expect(naps.some((n) => n < 5)).toBe(true);
	});
});
