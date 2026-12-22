// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	plugin,
	run,
	runUnder,
	runWithEnv,
	second,
	transcript,
} from "./lib/hook-liveness-testkit.ts";

describe("check-hook-liveness — the reap run record", () => {
	function reapRun(
		cfg: string,
		rows: Record<string, Record<string, unknown>>,
		{ raw }: { raw?: string } = {},
	) {
		const at = path.join(cfg, "wfc-reap-run.json");
		fs.mkdirSync(cfg, { recursive: true });
		fs.writeFileSync(at, raw ?? JSON.stringify(rows, null, "\t"));
		return at;
	}

	const ago = (mins: number) =>
		new Date(Date.now() - mins * 60_000).toISOString();

	it("reports a dry reap that opened its record and never closed it", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });

		const { out, status } = run("--only", "reap");

		expect(out).toContain("the dry reap recorded in");
		expect(out).toContain("never finished");
		expect(status).toBe(0);
	});

	it("says nothing about a run that closed its own record", () => {
		reapRun(dir, {
			live: { mode: "live", startedAt: ago(30), finishedAt: ago(29) },
			dry: { mode: "dry", startedAt: ago(10), finishedAt: ago(10) },
		});

		const { out, status } = run("--only", "reap");

		expect(out).toContain("1 reap run record(s) read");
		expect(out).not.toContain("never finished");
		expect(status).toBe(0);
	});

	it("names the live reaper's own command, not the dry one, on a live row", () => {
		reapRun(dir, { live: { mode: "live", startedAt: ago(30) } });

		const { out } = run("--only", "reap");

		expect(out).toContain("node scripts/reap-finished-sessions.js\n");
		expect(out).not.toContain("reap-finished-sessions.js --dry-run");
	});

	it("names the dry reaper's own command on a dry row", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });

		expect(run("--only", "reap").out).toContain(
			"node scripts/reap-finished-sessions.js --dry-run",
		);
	});

	it("does not read a run still in flight as a run that died", () => {
		reapRun(dir, { live: { mode: "live", startedAt: ago(0) } });

		const { out, status } = run("--only", "reap");

		expect(out).not.toContain("never finished");
		expect(status).toBe(0);
	});

	it("treats an absent record as nothing to check, never as a finding", () => {
		const { out, status } = run("--only", "reap");

		expect(out).toContain("no wfc-reap-run.json under any config dir");
		expect(out).not.toContain("never finished");
		expect(status).toBe(0);
	});

	it("reads the record of a plan other than the one running", () => {
		reapRun(second, { dry: { mode: "dry", startedAt: ago(30) } });

		const res = runUnder(dir, "--only", "reap");

		expect(res.out).toContain("never finished");
		expect(res.status).toBe(0);
	});

	it("says a standing cancellation once, not at every session start", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });

		expect(run("--notify", "--only", "reap").stdout).toContain(
			"never finished",
		);
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(20) } });
		expect(run("--notify", "--only", "reap").stdout).not.toContain(
			"never finished",
		);
	});

	it("says a cancellation again once a second mode joins the set", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });
		expect(run("--notify", "--only", "reap").stdout).toContain("the dry reap");

		reapRun(dir, {
			dry: { mode: "dry", startedAt: ago(30) },
			live: { mode: "live", startedAt: ago(30) },
		});
		expect(run("--notify", "--only", "reap").stdout).toContain("the live reap");
	});

	it("names the record it could not read, and calls it a record not a hook", () => {
		reapRun(dir, {}, { raw: "{ not json" });

		const { out, status } = run("--only", "reap");

		expect(out).toContain("wfc-reap-run.json");
		expect(out).toContain("could not be read");
		expect(out).toContain("a reap that died mid-run cannot be seen here");
		expect(out).toContain("WARN: 1 reap run record that could not be read");
		expect(out).not.toContain("hook that is wired and not running");
		expect(status).toBe(0);
	});

	it("says a fault again when its record goes away and comes back identical", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });
		expect(run("--notify", "--only", "reap").stdout).toContain("the dry reap");

		fs.rmSync(path.join(dir, "wfc-reap-run.json"));
		run("--notify", "--only", "reap");
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });

		expect(run("--notify", "--only", "reap").stdout).toContain("the dry reap");
	});

	it("stays silent when its record goes unreadable and comes back with the same fault", () => {
		const at = reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });
		expect(run("--notify", "--only", "reap").stdout).toContain("the dry reap");

		fs.chmodSync(at, 0o000);
		let locked: { stdout: string };
		try {
			locked = run("--notify", "--only", "reap");
		} finally {
			fs.chmodSync(at, 0o644);
		}

		expect(locked.stdout).toContain("could not be read");

		expect(run("--notify", "--only", "reap").stdout).not.toContain(
			"the dry reap",
		);
	});

	it("still dedupes an open reap while another plan's record is unreadable", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });
		const other = reapRun(second, { dry: { mode: "dry", startedAt: ago(30) } });
		fs.chmodSync(other, 0o000);
		try {
			expect(run("--notify", "--only", "reap").stdout).toContain(
				"the dry reap",
			);
			expect(run("--notify", "--only", "reap").stdout).not.toContain(
				"the dry reap",
			);
		} finally {
			fs.chmodSync(other, 0o644);
		}
	});

	it("clears the stamp on a record read whole and found to be the wrong shape", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });
		expect(run("--notify", "--only", "reap").stdout).toContain("the dry reap");

		reapRun(dir, {}, { raw: "[]" });
		expect(run("--notify", "--only", "reap").stdout).toContain(
			"not an object keyed by mode",
		);

		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });
		expect(run("--notify", "--only", "reap").stdout).toContain("the dry reap");
	});

	it("is on the --notify surface", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });
		transcript(dir, "s1", []);
		plugin(dir, { cached: null, upstream: null });

		expect(run("--notify").stdout).toContain("the dry reap recorded in");
	});

	it("survives a row that is not an object of its own", () => {
		reapRun(dir, {}, { raw: JSON.stringify({ dry: "cancelled", live: null }) });

		const { out, status } = run("--only", "reap");

		expect(out).not.toContain("never finished");
		expect(out).toContain("1 reap run record(s) read");
		expect(status).toBe(0);
	});

	it("passes over a row whose start stamp is missing or not a string", () => {
		reapRun(dir, {
			dry: { mode: "dry" },
			live: { mode: "live", startedAt: 2026 },
		});

		expect(run("--only", "reap").out).not.toContain("never finished");
	});

	it("passes over a row whose start stamp will not parse as a date", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: "the other day" } });

		expect(run("--only", "reap").out).not.toContain("never finished");
	});

	it("keeps the general noun where an unreadable record joins a real fault", () => {
		reapRun(dir, { dry: { mode: "dry", startedAt: ago(30) } });
		reapRun(second, {}, { raw: "{ not json" });

		const { out } = run("--only", "reap");

		expect(out).toContain("hook that is wired and not running");
		expect(out).not.toContain("reap run record that could not be read");
	});

	it("names a record that parsed to something other than rows by mode", () => {
		reapRun(dir, {}, { raw: "[]" });

		const { out, status } = run("--only", "reap");

		expect(out).toContain("not an object keyed by mode");
		expect(status).toBe(0);
	});
});

describe("check-hook-liveness — a live reap cancelled at consecutive session starts (mantahostels#1952)", () => {
	function reapRun(cfg: string, rows: Record<string, Record<string, unknown>>) {
		const at = path.join(cfg, "wfc-reap-run.json");
		fs.mkdirSync(cfg, { recursive: true });
		fs.writeFileSync(at, JSON.stringify(rows, null, "\t"));
		return at;
	}

	it("reports a live row seen unfinished across enough starts, however young its own stamp", () => {
		reapRun(dir, {
			live: {
				mode: "live",
				startedAt: new Date().toISOString(),
				openedSince: new Date(Date.now() - 20 * 60_000).toISOString(),
				deaths: 3,
			},
		});

		const { out, status } = run("--only", "reap");

		expect(out).toContain("the live reap recorded in");
		expect(out).toContain("3 consecutive session starts");
		expect(out).not.toContain("never finished");
		expect(status).toBe(0);
	});

	it("says nothing below the threshold", () => {
		reapRun(dir, {
			live: {
				mode: "live",
				startedAt: new Date().toISOString(),
				openedSince: new Date(Date.now() - 5 * 60_000).toISOString(),
				deaths: 2,
			},
		});

		expect(run("--only", "reap").out).not.toContain(
			"consecutive session starts",
		);
	});

	it("says nothing once the row closes, whatever it last counted", () => {
		reapRun(dir, {
			live: {
				mode: "live",
				startedAt: new Date().toISOString(),
				finishedAt: new Date().toISOString(),
				openedSince: new Date().toISOString(),
				deaths: 5,
			},
		});

		expect(run("--only", "reap").out).not.toContain(
			"consecutive session starts",
		);
	});

	it("names the live reaper's own command to run by hand", () => {
		reapRun(dir, {
			live: {
				mode: "live",
				startedAt: new Date().toISOString(),
				deaths: 4,
			},
		});

		const out = run("--only", "reap").out;
		expect(out).toContain("node scripts/reap-finished-sessions.js\n");
		expect(out).not.toContain("reap-finished-sessions.js --dry-run");
	});

	it("says a standing cancellation once, not at every session start", () => {
		reapRun(dir, {
			live: { mode: "live", startedAt: new Date().toISOString(), deaths: 3 },
		});
		expect(run("--notify", "--only", "reap").stdout).toContain(
			"consecutive session starts",
		);

		reapRun(dir, {
			live: { mode: "live", startedAt: new Date().toISOString(), deaths: 4 },
		});
		expect(run("--notify", "--only", "reap").stdout).not.toContain(
			"consecutive session starts",
		);
	});

	it("says a cancellation again once the row closes and reopens chronically later", () => {
		reapRun(dir, {
			live: { mode: "live", startedAt: new Date().toISOString(), deaths: 3 },
		});
		expect(run("--notify", "--only", "reap").stdout).toContain(
			"consecutive session starts",
		);

		reapRun(dir, {
			live: {
				mode: "live",
				startedAt: new Date().toISOString(),
				finishedAt: new Date().toISOString(),
				deaths: 0,
			},
		});
		run("--notify", "--only", "reap");

		reapRun(dir, {
			live: { mode: "live", startedAt: new Date().toISOString(), deaths: 3 },
		});
		expect(run("--notify", "--only", "reap").stdout).toContain(
			"consecutive session starts",
		);
	});

	it("ignores a dry row's own deaths — dry ages into the single-row check above instead", () => {
		reapRun(dir, {
			dry: { mode: "dry", startedAt: new Date().toISOString(), deaths: 3 },
		});

		const { out, status } = run("--only", "reap");
		expect(out).not.toContain("consecutive session starts");
		expect(out).not.toContain("never finished");
		expect(status).toBe(0);
	});
});

describe("check-hook-liveness — the detached run record", () => {
	function detachedRun(
		cfg: string,
		rows: Record<string, Record<string, unknown>>,
		{ raw }: { raw?: string } = {},
	) {
		const at = path.join(cfg, "wfc-detached-run.json");
		fs.mkdirSync(cfg, { recursive: true });
		fs.writeFileSync(at, raw ?? JSON.stringify(rows, null, "\t"));
		return at;
	}

	const buildDead = (deaths: number) => ({
		deaths,
		lastFinishedAt: new Date(Date.now() - 3_600_000).toISOString(),
	});

	it("treats an absent record as nothing to check, never as a finding", () => {
		const { out, status } = run("--only", "detached");

		expect(out).toContain("no wfc-detached-run.json under any config dir");
		expect(out).not.toContain("consecutive session starts");
		expect(status).toBe(0);
	});

	it("says nothing about a job still short of the reporting floor", () => {
		detachedRun(dir, { "prune-markers": buildDead(2) });

		const { out, status } = run("--only", "detached");

		expect(out).toContain("1 detached run record(s) read");
		expect(out).not.toContain("consecutive session starts");
		expect(status).toBe(0);
	});

	it("reports a job that has reached the floor, and how to run it in front of you", () => {
		detachedRun(dir, { "prune-markers": buildDead(3) });

		const { out, status } = run("--only", "detached");

		expect(out).toContain("the detached prune-markers recorded in");
		expect(out).toContain("failed to return on 3 consecutive session starts");
		expect(out).toContain("\n  node scripts/session-arbiter.js prune-markers");
		expect(status).toBe(0);
	});

	it("says a row has never completed rather than printing an absent stamp", () => {
		detachedRun(dir, { "retire-stale-containers": { deaths: 4 } });

		const { out } = run("--only", "detached");

		expect(out).toContain("last completed: never recorded");
	});

	it("passes over a row that is not an object, and one whose deaths will not parse", () => {
		detachedRun(dir, {
			"prune-markers": null as unknown as Record<string, unknown>,
			"retire-stale-containers": { deaths: "many" },
		});

		const { out, status } = run("--only", "detached");

		expect(out).toContain("1 detached run record(s) read");
		expect(out).not.toContain("consecutive session starts");
		expect(status).toBe(0);
	});

	it("reads the record of a plan other than the one running", () => {
		detachedRun(second, { "retire-stale-containers": buildDead(5) });

		const { out } = runUnder(dir, "--only", "detached");

		expect(out).toContain("the detached retire-stale-containers recorded in");
	});

	it("names the record it could not read, and calls it a record not a hook", () => {
		detachedRun(dir, {}, { raw: "{ not json" });

		const { out, status } = run("--only", "detached");

		expect(out).toContain("wfc-detached-run.json");
		expect(out).toContain("could not be read");
		expect(out).toContain(
			"a detached session-start child that died cannot be seen here",
		);
		expect(out).toContain("WARN: 1 detached run record that could not be read");
		expect(out).not.toContain("hook that is wired and not running");
		expect(status).toBe(0);
	});

	it("names a record that parsed to something other than rows by job", () => {
		detachedRun(dir, {}, { raw: "[]" });

		const { out, status } = run("--only", "detached");

		expect(out).toContain("not an object keyed by job");
		expect(status).toBe(0);
	});

	it("says so rather than guessing where the job is not one it knows", () => {
		detachedRun(dir, { "some-old-job": buildDead(3) });

		const { out, status } = run("--only", "detached");

		expect(out).toContain("the detached some-old-job recorded in");
		expect(out).toContain(
			"\n  (unknown job — check scripts/lib/detached-run.js",
		);
		expect(status).toBe(0);
	});

	it("stays silent where a plan's config dir is a plain file, not a directory", () => {
		detachedRun(dir, { "prune-markers": buildDead(1) });
		const notADir = path.join(path.dirname(dir), "plan-is-a-file");
		fs.writeFileSync(notADir, "");

		const { out, status } = runWithEnv(
			{ WFC_CLAUDE_CONFIG_B: notADir },
			"--only",
			"detached",
		);

		expect(out).toContain("1 detached run record(s) read");
		expect(out).not.toContain("could not be read");
		expect(status).toBe(0);
	});

	it("is on both default surfaces, not only under --only", () => {
		detachedRun(dir, { "prune-markers": buildDead(3) });

		const notify = run("--notify");
		expect(notify.stdout).toContain("the detached prune-markers recorded in");
		expect(notify.status).toBe(0);

		const unflagged = run();
		expect(unflagged.out).toContain("the detached prune-markers recorded in");
		expect(unflagged.status).toBe(0);
	});

	it("reports a dead job under every config dir it can read, not just the first", () => {
		detachedRun(dir, { "prune-markers": buildDead(3) });
		detachedRun(second, { "retire-stale-containers": buildDead(4) });

		const { out, status } = run("--only", "detached");

		expect(out).toContain("the detached prune-markers recorded in");
		expect(out).toContain("the detached retire-stale-containers recorded in");
		expect(status).toBe(0);
	});

	it("says a dead job once under --notify, not at every session start", () => {
		detachedRun(dir, { "prune-markers": buildDead(3) });

		expect(run("--notify", "--only", "detached").stdout).toContain(
			"the detached prune-markers",
		);
		expect(run("--notify", "--only", "detached").stdout).not.toContain(
			"the detached prune-markers",
		);
	});

	it("speaks again under --notify when a second job joins the set", () => {
		detachedRun(dir, { "prune-markers": buildDead(3) });
		run("--notify", "--only", "detached");

		detachedRun(dir, {
			"prune-markers": buildDead(4),
			"retire-stale-containers": buildDead(3),
		});

		expect(run("--notify", "--only", "detached").stdout).toContain(
			"the detached retire-stale-containers",
		);
	});

	it("says a fault again when its record goes away and comes back identical", () => {
		detachedRun(dir, { "prune-markers": buildDead(3) });
		expect(run("--notify", "--only", "detached").stdout).toContain(
			"the detached prune-markers",
		);

		fs.rmSync(path.join(dir, "wfc-detached-run.json"));
		run("--notify", "--only", "detached");
		detachedRun(dir, { "prune-markers": buildDead(3) });

		expect(run("--notify", "--only", "detached").stdout).toContain(
			"the detached prune-markers",
		);
	});

	it("stays silent when its record goes unreadable and comes back with the same fault", () => {
		const at = detachedRun(dir, { "prune-markers": buildDead(3) });
		expect(run("--notify", "--only", "detached").stdout).toContain(
			"the detached prune-markers",
		);

		fs.chmodSync(at, 0o000);
		let locked: { stdout: string };
		try {
			locked = run("--notify", "--only", "detached");
		} finally {
			fs.chmodSync(at, 0o644);
		}

		expect(locked.stdout).toContain("could not be read");

		expect(run("--notify", "--only", "detached").stdout).not.toContain(
			"the detached prune-markers",
		);
	});

	it("still dedupes a dead job while another plan's record is unreadable", () => {
		detachedRun(dir, { "prune-markers": buildDead(3) });
		const other = detachedRun(second, {
			"retire-stale-containers": buildDead(3),
		});
		fs.chmodSync(other, 0o000);
		try {
			expect(run("--notify", "--only", "detached").stdout).toContain(
				"the detached prune-markers",
			);
			expect(run("--notify", "--only", "detached").stdout).not.toContain(
				"the detached prune-markers",
			);
		} finally {
			fs.chmodSync(other, 0o644);
		}
	});

	it("clears the stamp on a record read whole and found to be the wrong shape", () => {
		detachedRun(dir, { "prune-markers": buildDead(3) });
		expect(run("--notify", "--only", "detached").stdout).toContain(
			"the detached prune-markers",
		);

		detachedRun(dir, {}, { raw: "[]" });
		expect(run("--notify", "--only", "detached").stdout).toContain(
			"not an object keyed by job",
		);

		detachedRun(dir, { "prune-markers": buildDead(3) });
		expect(run("--notify", "--only", "detached").stdout).toContain(
			"the detached prune-markers",
		);
	});
});
