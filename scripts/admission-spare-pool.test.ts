// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	GROWN,
	GROWN_PSS,
	HELD,
	idleAt,
	PAIR,
	run,
} from "./lib/admission-machine-testkit.ts";
import { SELF } from "./lib/admission-testkit.ts";
import { chargeMb as launchChargeMb } from "./lib/launch-charge.js";

describe("daemon + spare-pool reservation", () => {
	it("prices the reserved pair without the daemon process, shrinking the slot count (#2283)", () => {
		const { json } = run({
			mb: 4000,
			psLines: [
				"110 305000 claude bg-pty-host --bg-pty-host /tmp/x/spare/abc.pty.sock",
				"111 300000 claude bg-spare --bg-spare /tmp/x/spare/abc.claim.sock",
				"112 223000 claude daemon run --origin transient",
				"113 400000 /home/u/.local/share/claude/versions/2.1.241 --session-id abc123",
			],
			cwds: idleAt("111"),
		});
		expect(json.reservedMb).toBe(590);
		expect(json.memory.pool.mb).toBe(808);
		expect(json.slots).toBe(2);
	});

	it("does not reserve a live session's own host, only the idle spare pool", () => {
		const { json } = run({
			mb: 4000,
			psLines: [
				"113 400000 /home/u/.local/share/claude/versions/2.1.241 --session-id abc123",
			],
		});
		expect(json.reservedMb).toBe(PAIR);
		expect(json.slots).toBe(3);
	});

	it("prices a process by its PSS, not its far larger RSS", () => {
		const { json } = run({
			mb: 4000,
			psLines: [
				"111 700000 claude bg-spare --bg-spare /tmp/x/spare/abc.claim.sock",
				"112 700000 claude bg-spare --bg-spare /tmp/x/spare/def.claim.sock",
			],
			pss: { "111": 200_000, "112": 200_000 },
			cwds: idleAt("111", "112"),
		});
		expect(json.reservedMb).toBe(195);
	});

	it("falls back to RSS for a process whose rollup cannot be read", () => {
		const { json } = run({
			mb: 4000,
			psLines: [
				"111 700000 claude bg-spare --bg-spare /tmp/x/spare/abc.claim.sock",
				"112 700000 claude bg-spare --bg-spare /tmp/x/spare/def.claim.sock",
			],
			pss: { "111": 200_000 },
			cwds: idleAt("111", "112"),
		});
		expect(json.reservedMb).toBe(439);
	});

	it("reserves one idle pair, not the whole pool, which the breakdown still shows", () => {
		const { json } = run({
			mb: 4000,
			psLines: [
				"111 300000 claude bg-spare --bg-spare /tmp/x/spare/abc.claim.sock",
				"112 300000 claude bg-spare --bg-spare /tmp/x/spare/def.claim.sock",
				"113 300000 claude bg-spare --bg-spare /tmp/x/spare/ghi.claim.sock",
			],
			cwds: idleAt("111", "112", "113"),
		});
		expect(json.reservedMb).toBe(292);
		expect(json.memory.pool.mb).toBe(878);
		expect(json.slots).toBe(3);
	});

	it("ignores a non-claude process whose command line merely names /spare/ or `daemon run`", () => {
		const { json } = run({
			mb: 4000,
			psLines: [
				"111 900000 awk {print} /tmp/x/spare/abc.claim.sock",
				"112 900000 /bin/bash -c grep /spare/ somewhere",
				"113 900000 /bin/bash -c claude daemon run",
			],
			cwds: idleAt("111", "112"),
		});
		expect(json.reservedMb).toBe(PAIR);
		expect(json.memory.pool.mb).toBe(0);
		expect(json.slots).toBe(3);
	});

	const claimedAndIdle = [
		"111 300000 claude bg-spare --bg-spare /tmp/x/spare/abc.claim.sock",
		"110 100000 claude bg-pty-host --bg-pty-host /tmp/x/spare/abc.pty.sock 200 50 --",
		"333 300000 claude bg-spare --bg-spare /tmp/x/spare/def.claim.sock",
		"332 100000 claude bg-pty-host --bg-pty-host /tmp/x/spare/def.pty.sock 200 50 --",
	];
	it.each([
		["listed", [`${SELF}@111`, "other@222"]],
		["unlisted", [SELF]],
	])("prices only the idle pair, a %s claimed pair left out", (_, sessions) => {
		const { json } = run({
			mb: 4000,
			sessions,
			psLines: claimedAndIdle,
			cwds: { "111": "/home/u/repo", ...idleAt("333") },
		});
		expect(json.reservedMb).toBe(390);
		expect(json.memory.pool.mb).toBe(390);
	});

	it("puts a claimed listed pair in working, not the pool", () => {
		const { json } = run({
			mb: 4000,
			sessions: [SELF, "other@111"],
			states: { other: "working" },
			psLines: claimedAndIdle,
			pss: { "111": 102_400, "110": 51_200, "333": 102_400, "332": 51_200 },
			cwds: { "111": "/home/u/repo", ...idleAt("333") },
		});
		expect(json.memory.live).toMatchObject({ count: 2, mb: 150 });
		expect(json.memory.pool.mb).toBe(150);
	});

	it("counts a pair whose spare's cwd will not read as claimed", () => {
		const { json } = run({
			mb: 4000,
			psLines: claimedAndIdle,
			cwds: idleAt("333"),
		});
		expect(json.memory.pool.mb).toBe(390);
	});

	it("averages the reserved pair over the idle pairs alone", () => {
		const { json } = run({
			mb: 4000,
			psLines: [
				...claimedAndIdle,
				"444 300000 claude bg-spare --bg-spare /tmp/x/spare/ghi.claim.sock",
				"443 100000 claude bg-pty-host --bg-pty-host /tmp/x/spare/ghi.pty.sock 200 50 --",
			],
			pss: { "111": 900_000, "333": 200_000, "444": 100_000 },
			cwds: { "111": "/home/u/repo", ...idleAt("333", "444") },
		});
		expect(json.reservedMb).toBe(244);
	});

	it("fails open to no reservation where the overhead scan cannot run", () => {
		const { json, status } = run({
			mb:
				4000 +
				launchChargeMb({ kind: "biome" }) -
				launchChargeMb({ kind: "precommit-dispatch" }),
			psFails: true,
		});
		expect(status).toBe(0);
		expect(json.reservedMb).toBe(0);
		expect(json.slots).toBe(3);
	});
});

describe("spare shape drift (#2502)", () => {
	const sock = (id: string, made: boolean) => {
		const d = path.join(dir, "daemon", "spare");
		fs.mkdirSync(d, { recursive: true });
		const p = path.join(d, `${id}.claim.sock`);
		if (made) fs.writeFileSync(p, "");
		return p;
	};
	const pair = (pid: number, id: string, made = true) => [
		`${pid} 100000 claude bg-spare --bg-spare ${sock(id, made)}`,
		`${pid + 1} 100000 claude bg-pty-host --bg-pty-host ${path.dirname(sock(id, made))}/${id}.pty.sock`,
	];
	const spareDir = () => path.join(dir, "daemon", "spare");
	const driftLines = (stdout: string) =>
		stdout.split("\n").filter((l) => l.includes("spare shape drift"));

	it("names a daemon holding more than one idle pair", () => {
		const r = run({
			json: false,
			psLines: [...pair(110, "aaa"), ...pair(120, "bbb")],
			cwds: { "110": spareDir(), "120": spareDir() },
		});
		expect(driftLines(r.stdout)).toEqual([
			`    spare shape drift: ${spareDir()} holds 2 idle pairs, where its daemon keeps one`,
		]);
	});

	it("names a claimed pair that keeps its claim socket", () => {
		const r = run({
			json: false,
			psLines: pair(110, "aaa"),
			cwds: { "110": "/home/u/repo" },
		});
		expect(driftLines(r.stdout)).toEqual([
			`    spare shape drift: pair aaa reads claimed but keeps ${spareDir()}/aaa.claim.sock`,
		]);
	});

	it("reads a booting spare, its socket not yet made, as idle and no drift", () => {
		const r = run({
			mb: 4000,
			psLines: [...pair(110, "aaa"), ...pair(120, "bbb", false)],
			pss: { "110": 51_200, "111": 51_200, "120": 51_200, "121": 51_200 },
			cwds: { "110": spareDir(), "120": spareDir() },
		});
		expect(r.json.memory.pool).toEqual({ mb: 200, unknown: null, drift: [] });
		expect(r.json.reservedMb).toBe(100);
	});
});

describe("the spare pool's one pair (#5704)", () => {
	const twoIdlePairs = {
		psLines: [
			"111 700000 claude bg-spare --bg-spare /tmp/x/spare/abc.claim.sock",
			"112 700000 claude bg-pty-host --bg-pty-host /tmp/x/spare/abc.pty.sock",
			"113 700000 claude bg-spare --bg-spare /tmp/x/spare/def.claim.sock",
			"114 700000 claude bg-pty-host --bg-pty-host /tmp/x/spare/def.pty.sock",
		],
		pss: { "111": 200_000, "112": 200_000, "113": 200_000, "114": 200_000 },
		cwds: idleAt("111", "113"),
	};

	it("reserves one idle pair's price", () => {
		const { json } = run({ mb: 8000, ...twoIdlePairs });
		expect(json.reservedMb).toBe(390);
	});

	it("falls back to the measured 106 MB where no idle pair is resident", () => {
		const { json } = run({
			mb: 8000,
			psLines: ["999 100000 claude daemon run"],
			pss: { "999": 51_200 },
		});
		expect(json.reservedMb).toBe(PAIR);
	});

	it("charges the claimed pair once, inside each launch's draw, however many slots it counts", () => {
		const { json } = run({
			mb: 3300 + 390 + HELD,
			sessions: [SELF, GROWN],
			...twoIdlePairs,
			pss: { ...twoIdlePairs.pss, ...GROWN_PSS },
		});
		expect(json.reservedMb).toBe(390);
		expect(json.budgetMb).toBe(3300);
		expect(json.slots).toBe(4);
		expect(json.reason).not.toMatch(/spare pair/);
	});
});
