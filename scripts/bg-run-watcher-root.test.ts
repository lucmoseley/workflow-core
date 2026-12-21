// @vitest-environment node

import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	bgRunRoot,
	buildEnv,
	check,
	createDirLate,
	KILLED_LIFETIME_S,
	parseFirstLine,
	readJsonLines,
	republished,
	root,
	run,
	runFile,
	SCRIPT,
	TIGHT_MISSING,
	WIDE_MISSING,
} from "./lib/bg-run-testkit.ts";
import { waitUntil } from "./lib/wait-for.ts";

bgRunRoot();

describe("what it refuses to answer", () => {
	it("refuses a name it has never run, rather than calling it killed", () => {
		const got = check("never-ran", TIGHT_MISSING);
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("no run named");
	});

	it("refuses an unreadable status file rather than reporting a blank code", () => {
		run(["run", "corrupt", "sh", "-c", "exit 0"]);
		writeFileSync(join(root, "corrupt", "status"), "garbage\n");
		const got = check("corrupt");
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("unreadable");
	});

	it("clears a previous run's status, so a re-run is not read as finished", async () => {
		run(["run", "reused", "sh", "-c", "exit 0"]);
		expect(check("reused").stdout).toContain("DONE");
		const oldToken = runFile("reused", "token");

		const child = spawn(SCRIPT, ["run", "reused", "sleep", KILLED_LIFETIME_S], {
			env: buildEnv(),
		});
		await waitUntil("the re-run to publish", republished("reused", oldToken));
		expect(check("reused").stdout).toContain("RUNNING");
		child.kill("SIGKILL");
	});
});

describe("a run whose root moved between launch and check", () => {
	it("is found under the root it was launched into, not the one check resolves", () => {
		const launchRoot = join(root, "launch-root");
		run(["run", "moved", "sh", "-c", "exit 7"], {
			WFC_BG_ROOT: launchRoot,
		});
		const got = check("moved");
		expect(got.stderr).not.toContain("no run named");
		expect(got.stdout).toContain("DONE exit=7");
	});

	it("gives `wait` the same, not just `check`", () => {
		const launchRoot = join(root, "launch-root-wait");
		run(["run", "moved-wait", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: launchRoot,
		});
		const got = run(["wait", "moved-wait", "3"]);
		expect(got.stderr).not.toContain("no run named");
		expect(parseFirstLine(got.stdout)).toContain("DONE exit=0");
	});

	it("prefers a run in the resolved root over the pinned one", () => {
		run(["run", "twice", "sh", "-c", "exit 7"], {
			WFC_BG_ROOT: join(root, "old-root"),
		});
		const live = join(root, "twice");
		mkdirSync(live, { recursive: true });
		writeFileSync(join(live, "beat"), "");
		writeFileSync(join(live, "out"), "");
		writeFileSync(join(live, "status"), "exit=0\n");
		expect(check("twice").stdout).toContain("DONE exit=0");
	});

	it("records the root it launched into, on every launch", () => {
		const other = join(root, "other-root");
		run(["run", "logged", "sh", "-c", "exit 0"]);
		run(["run", "logged-elsewhere", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: other,
		});
		const got = readJsonLines(join(root, "launches.jsonl"));
		expect(got.find((l) => l.name === "logged").run_root).toBe(root);
		expect(got.find((l) => l.name === "logged-elsewhere").run_root).toBe(other);
	});

	it("reads the launch line for THIS name, not merely the newest one", () => {
		run(["run", "wanted", "sh", "-c", "exit 5"], {
			WFC_BG_ROOT: join(root, "early-root"),
		});
		const lateRoot = join(root, "late-root");
		run(["run", "unwanted", "sh", "-c", "exit 1"], {
			WFC_BG_ROOT: lateRoot,
		});
		const decoy = join(lateRoot, "wanted");
		mkdirSync(decoy, { recursive: true });
		writeFileSync(join(decoy, "beat"), "");
		writeFileSync(join(decoy, "out"), "");
		writeFileSync(join(decoy, "status"), "exit=1\n");

		expect(check("wanted").stdout).toContain("DONE exit=5");
	});

	it("takes the newest launch line when one name carries several", () => {
		run(["run", "twice-pinned", "sh", "-c", "exit 5"], {
			WFC_BG_ROOT: join(root, "first-root"),
		});
		run(["run", "twice-pinned", "sh", "-c", "exit 6"], {
			WFC_BG_ROOT: join(root, "second-root"),
		});
		expect(check("twice-pinned").stdout).toContain("DONE exit=6");
	});

	it("says the launch line's root is gone too, rather than just 'no run'", () => {
		const launchRoot = join(root, "doomed-root");
		run(["run", "vanished", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: launchRoot,
		});
		rmSync(join(launchRoot, "vanished"), { recursive: true, force: true });
		const got = check("vanished", {
			WFC_BG_MISSING_S: "0.4",
			WFC_BG_MISSING_POLL_S: "0.05",
		});
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("gone too");
		expect(got.stderr).toContain(join(launchRoot, "vanished"));
	});

	it("re-resolves on every poll, so a directory landing late in the pinned root is found", () => {
		const launchRoot = join(root, "late-pinned-root");
		run(["run", "late", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: launchRoot,
		});
		rmSync(join(launchRoot, "late"), { recursive: true, force: true });
		createDirLate(join(launchRoot, "late"), true);
		const got = check("late", WIDE_MISSING);
		expect(got.stderr).not.toContain("no run named");
		expect(got.stdout).toContain("DONE exit=0");
	});

	it("still refuses a name no launch line names either", () => {
		run(["run", "elsewhere", "sh", "-c", "exit 0"], {
			WFC_BG_ROOT: join(root, "some-root"),
		});
		const got = check("not-that-one", TIGHT_MISSING);
		expect(got.status).toBe(3);
		expect(got.stderr).toContain("no run named");
	});
});
