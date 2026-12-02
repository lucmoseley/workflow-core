// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcess } from "./lib/run-in-process.js";
import { writeSystemctl } from "./lib/systemctl-fake.ts";

const SCRIPT = path.join(__dirname, "start-orphan-sweep-timer.js");

let dir: string;
let calls: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "orphan-sweep-timer-"));
	calls = path.join(dir, "calls");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function standIn(name: string, body: string) {
	const file = path.join(dir, name);
	fs.writeFileSync(
		file,
		`#!/bin/sh\nprintf '%s ' ${name} "$@" >> ${calls}; echo >> ${calls}\n${body}\n`,
		{ mode: 0o755 },
	);
	return file;
}

function systemctl(active: boolean, exec = "") {
	return writeSystemctl(dir, {
		units: {
			"wfc-orphan-sweep.timer": { active: active ? "active" : "inactive" },
			"wfc-orphan-sweep.service": { properties: { ExecStart: exec } },
		},
	});
}

function run(env: Record<string, string>) {
	return runInProcess(SCRIPT, [], { env: { ...process.env, ...env } });
}

const logged = () =>
	fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : [];

describe("start-orphan-sweep-timer", () => {
	it("starts the reaper's timer where none runs, from the host root", () => {
		const res = run({
			WFC_SYSTEMCTL: systemctl(false),
			WFC_SYSTEMD_RUN: standIn("systemd-run", "exit 0"),
		});

		expect(res.status).toBe(0);
		const start = logged().find((l) => l.startsWith("systemd-run"));
		expect(start).toContain("--unit=wfc-orphan-sweep ");
		expect(start).toContain("--on-active=5min ");
		expect(start).toContain("--on-unit-inactive=5min ");
		expect(start).not.toContain("WFC_NOTIFY_PERSIST");
		expect(start).toMatch(/--working-directory=\/\S+ /);
		expect(start).toMatch(
			/ -- \S+node\S* \S+\/scripts\/reap-orphan-hooks\.js --notify/,
		);
		const named = /(\S+\/reap-orphan-hooks\.js)/.exec(start ?? "")?.[1] ?? "";
		expect(fs.existsSync(named)).toBe(true);
	});

	it("leaves a timer alone whose other script is newer than its own", () => {
		const other = path.join(dir, "scripts/reap-orphan-hooks.js");
		fs.mkdirSync(path.dirname(other));
		fs.writeFileSync(other, "");
		const res = run({
			WFC_SYSTEMCTL: systemctl(
				true,
				`{ path=/usr/bin/node ; argv[]=/usr/bin/node ${other} --notify ; ignore_errors=no }`,
			),
			WFC_SYSTEMD_RUN: standIn("systemd-run", "exit 0"),
		});

		expect(res.status).toBe(0);
		expect(logged().some((l) => l.startsWith("systemd-run"))).toBe(false);
	});

	it("replaces a timer whose other script is older than its own, a superseded install's", () => {
		const other = path.join(dir, "scripts/reap-orphan-hooks.js");
		fs.mkdirSync(path.dirname(other));
		fs.writeFileSync(other, "");
		fs.utimesSync(other, new Date(0), new Date(0));
		const res = run({
			WFC_SYSTEMCTL: systemctl(
				true,
				`{ path=/usr/bin/node ; argv[]=/usr/bin/node ${other} --notify ; ignore_errors=no }`,
			),
			WFC_SYSTEMD_RUN: standIn("systemd-run", "exit 0"),
		});

		expect(res.status).toBe(0);
		expect(logged().some((l) => l.startsWith("systemd-run"))).toBe(true);
	});

	it("replaces a timer whose script is gone, a pruned worktree's", () => {
		const res = run({
			WFC_SYSTEMCTL: systemctl(
				true,
				"{ path=/usr/bin/node ; argv[]=/usr/bin/node /gone/scripts/reap-orphan-hooks.js --notify ; ignore_errors=no }",
			),
			WFC_SYSTEMD_RUN: standIn("systemd-run", "exit 0"),
		});

		expect(res.status).toBe(0);
		const order = logged().map((l) => l.split(" ").slice(0, 3).join(" "));
		expect(order).toEqual([
			"systemctl --user is-active",
			"systemctl --user show",
			"systemctl --user stop",
			"systemctl --user reset-failed",
			expect.stringMatching(/^systemd-run --user /),
		]);
	});

	it("stays green where no user manager answers, and where a concurrent start won", () => {
		for (const refusal of [
			"Failed to connect to bus: No medium found",
			"Unit wfc-orphan-sweep.timer was already loaded or has a fragment file.",
		]) {
			fs.rmSync(calls, { force: true });
			const res = run({
				WFC_SYSTEMCTL: systemctl(false),
				WFC_SYSTEMD_RUN: standIn(
					"systemd-run",
					`echo '${refusal}' >&2; exit 1`,
				),
			});
			expect(res.status).toBe(0);
		}
	});

	it("exits 1, saying why, on any other refusal", () => {
		const res = run({
			WFC_SYSTEMCTL: systemctl(false),
			WFC_SYSTEMD_RUN: standIn(
				"systemd-run",
				"echo 'Invalid property' >&2; exit 1",
			),
		});

		expect(res.status).toBe(1);
		expect(res.stderr).toContain("wfc-orphan-sweep.timer not started");
		expect(res.stderr).toContain("Invalid property");
	});
});
