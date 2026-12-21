// @vitest-environment node

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	check,
	KILLED_LIFETIME_S,
	QUICK_BEAT,
	QUICK_THREE_BEATS_S,
	readJsonLines,
	root,
	run,
	runFile,
	SCRIPT,
	untilPrinted,
} from "./lib/bg-run-testkit.ts";
import { monoS, readPid, wedged } from "./lib/bg-run-watcher-testkit.ts";
import { isDead } from "./lib/process-fixture.ts";
import { DEADLINE_ENV } from "./lib/suite-ceiling.js";
import { waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

describe("the suite ceiling's backstop (#2704)", () => {
	it("kills the named group and the wrapped tree, and check reads a finished, failed ceiling kill", async () => {
		const child = spawn(SCRIPT, wedged("wedged", 1), {
			env: buildEnv({ ...QUICK_BEAT, WFC_BG_CEILING_GRACE_S: "0" }),
		});
		try {
			await untilPrinted("wedged", "runner report");
			await waitUntil(
				"the run's status",
				() => runFile("wedged", "status") !== "",
			);
		} finally {
			child.kill("SIGKILL");
		}

		for (const got of [check("wedged"), run(["wait", "wedged", "5"])]) {
			expect(got.status).toBe(0);
			expect(got.stdout).toMatch(
				/^DONE exit=137 ceiling-kill: bg-run killed it 0s past its suite deadline$/m,
			);
			expect(got.stdout).toContain("SUITE CEILING — the runner report");
		}
		await waitUntil(
			"the group and the tree to die",
			() => isDead(readPid("group")) && isDead(readPid("child")),
		);
		expect(
			readJsonLines(join(root, "kills.jsonl")).map((l) => l.reason),
		).toEqual(["ceiling"]);
	});

	it("still polls when a late spawn's deadline file lands three polls after launch, and kills the run (#4774)", async () => {
		const child = spawn(SCRIPT, wedged("late", 1, QUICK_THREE_BEATS_S), {
			env: buildEnv({ ...QUICK_BEAT, WFC_BG_CEILING_GRACE_S: "0" }),
		});
		try {
			await waitUntil(
				"the run's status",
				() => runFile("late", "status") !== "",
			);
		} finally {
			child.kill("SIGKILL");
		}

		expect(check("late").stdout).toMatch(
			/^DONE exit=137 ceiling-kill: bg-run killed it 0s past its suite deadline$/m,
		);
		const kills = join(root, "kills.jsonl");
		await waitUntil(
			"the kill record",
			() => existsSync(kills) && readFileSync(kills, "utf8").endsWith("\n"),
		);
		expect(readJsonLines(kills).map((l) => l.reason)).toEqual(["ceiling"]);
	});

	it("spares a group whose leader started before the launch, a recycled pid", async () => {
		const elder = spawn("sleep", [KILLED_LIFETIME_S], {
			detached: true,
			stdio: "ignore",
		});
		const elderPid = elder.pid as number;
		const launchedLater = String(Math.floor(Date.now() / 1000) + 3);
		try {
			const child = spawn(
				SCRIPT,
				[
					"run",
					"recycled",
					"sh",
					"-c",
					`echo "${monoS() - 1} ${elderPid}" > "$${DEADLINE_ENV}"; sleep ${KILLED_LIFETIME_S}`,
				],
				{
					env: buildEnv({
						...QUICK_BEAT,
						WFC_BG_CEILING_GRACE_S: "0",
						WFC_BG_NOW: launchedLater,
					}),
				},
			);
			try {
				await waitUntil(
					"the run's status",
					() => runFile("recycled", "status") !== "",
				);
			} finally {
				child.kill("SIGKILL");
			}

			expect(isDead(elderPid)).toBe(false);
		} finally {
			process.kill(-elderPid, "SIGKILL");
		}
	});

	it("holds the grace at 60 s when the environment asks for more", async () => {
		const graceCapS = 60;
		const child = spawn(SCRIPT, wedged("stretched", 0), {
			env: buildEnv({
				...QUICK_BEAT,
				WFC_BG_CEILING_GRACE_S: "999",
				WFC_BG_MONO: String(monoS() + graceCapS + 1),
			}),
		});
		try {
			await waitUntil(
				"the run's status",
				() => runFile("stretched", "status") !== "",
			);
		} finally {
			child.kill("SIGKILL");
		}

		expect(check("stretched").stdout).toContain(`killed it ${graceCapS}s past`);
	});
});
