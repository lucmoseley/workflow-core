// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chargeMb } from "./launch-charge.js";
import { rungMb } from "./suite-ladder.js";
import {
	checkoutPeakMb,
	coldLaunch,
	isCutTscRunner,
	launchPeakMb,
	runnerPeakMb,
	tscDenial,
	tscLaunch,
	tscLaunchBin,
} from "./tsc-slot.js";

const TSC_PEAKS_MB = {
	5: chargeMb({ kind: "tsc", major: 5 }),
	7: chargeMb({ kind: "tsc", major: 7 }),
};
const HIGHEST_PEAK_MB = chargeMb({ kind: "tsc" });

const rung5 = rungMb(TSC_PEAKS_MB[5]);

const rows = (...args: string[]) => args.map((a) => ({ pid: null, args: a }));

describe("lib/tsc-slot.js", () => {
	it("prices the rung at the measured 2,045 MB peak above earlyoom's floor and the margin", () => {
		expect(rung5).toBe(3150);
	});

	const root = "/r/.claude/worktrees/w/node_modules";
	const launcher7 = `node ${root}/@typescript/native/bin/tsc -p tsconfig.json --noEmit --checkers 2`;
	const native7 = `${root}/@typescript/typescript-linux-arm64/lib/tsc -p tsconfig.json --noEmit --checkers 2`;

	it.each([
		["through `.bin`", `node ${root}/.bin/tsc --noEmit --checkers 2`],
		["by its resolved path, as typecheck-mods.js runs it", launcher7],
		["as the native compiler its launcher became", native7],
		[
			"behind a node option (#8534)",
			`nodejs --max-old-space-size=2048 ${root}/.bin/tsc --noEmit`,
		],
	])(
		"counts a TypeScript 7 runner %s as one runner (#4892)",
		(_label, line) => {
			expect(
				tscDenial([{ pid: 7, args: line }], 9000, 0, {
					peakMb: HIGHEST_PEAK_MB,
				}),
			).toEqual({
				limb: "count",
				pids: [7],
			});
		},
	);

	it("counts a launcher and the native child it spawned without `execve` as one runner (#4892)", () => {
		const pair = [
			{ pid: 7, args: launcher7 },
			{ pid: 8, args: native7 },
		];
		expect(tscDenial(pair, 9000, 0, { peakMb: HIGHEST_PEAK_MB })).toEqual({
			limb: "count",
			pids: [7],
		});
		const other = native7.replace("/w/", "/v/");
		expect(
			tscDenial([...pair, { pid: 9, args: other }], 9000, 0, {
				peakMb: HIGHEST_PEAK_MB,
			}),
		).toEqual({
			limb: "count",
			pids: [7, 9],
		});
	});

	it("pairs a launcher through a linked `node_modules`, by a relative path, with its native child (#4892)", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-slot-"));
		try {
			const store = path.join(dir, "store", "node_modules");
			const at = (rel: string) => {
				fs.mkdirSync(path.dirname(path.join(store, rel)), { recursive: true });
				fs.writeFileSync(path.join(store, rel), "");
			};
			at("@typescript/native/bin/tsc");
			at("@typescript/typescript-linux-arm64/lib/tsc");
			fs.mkdirSync(path.join(store, ".bin"));
			fs.symlinkSync(
				"../@typescript/native/bin/tsc",
				path.join(store, ".bin", "tsc"),
			);
			fs.mkdirSync(path.join(dir, "wt"));
			fs.symlinkSync(store, path.join(dir, "wt", "node_modules"));
			const bin = path.relative(
				process.cwd(),
				path.join(dir, "wt", "node_modules", ".bin", "tsc"),
			);
			const pair = [
				{ pid: process.pid, args: `node ${bin} --noEmit` },
				{
					pid: 8,
					args: `${store}/@typescript/typescript-linux-arm64/lib/tsc --noEmit`,
				},
			];
			expect(tscDenial(pair, 9000, 0, { peakMb: HIGHEST_PEAK_MB })).toEqual({
				limb: "count",
				pids: [process.pid],
			});
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("never counts a 7.0 waiter's or wrapper's line (#3276, #4892)", () => {
		const decoys = rows(
			`node scripts/queue-run.js --tsc -- ${native7}`,
			`node scripts/queue-run.js --tsc -- ${launcher7}`,
			`sh -c ${native7}`,
			`timeout 300 ${native7}`,
		);
		expect(tscDenial(decoys, 9000, 0, { peakMb: HIGHEST_PEAK_MB })).toBeNull();
	});

	it("reads a command memwatch cut inside the native compiler's path as a runner, and no other (#5217)", () => {
		const store =
			"/home/u/workflow-core/.claude/worktrees/.dep-stores/8a38214acca573b5/node_modules";
		for (const cut of [
			`${store}/@typescr`,
			`${store}/@typescri`,
			`${store}/@typescript/typescript-linux-ar`,
			`${store}/@typescript/typescript-linux-arm64/lib/t`,
			native7,
			`node ${root}/.bin/tsc --noEmit`,
		])
			expect(isCutTscRunner(cut), cut).toBe(true);
		for (const other of [
			`${store}/`,
			`${store}/@t`,
			`${store}/@types`,
			`${store}/@typesc`,
			`${store}/@esbuild/linux-arm64/bin/es`,
			`${store}/@typescript-eslint/pa`,
			`${store}/@typescript/typescript-linux-arm64/bin/t`,
			`${store}/@typescr --noEmit`,
			`node scripts/queue-run.js --tsc -- ${store}/@typescr`,
			`sh -c ${store}/@typescr`,
		])
			expect(isCutTscRunner(other), other).toBe(false);
	});

	it("charges a running `tsc` its own compiler's peak (#4892)", () => {
		const major = (m: number | null) => () => m;
		const buildLine = (args: string, pid: number | null = null) => ({
			pid,
			args,
		});
		expect(runnerPeakMb(buildLine(native7), major(null))).toBe(TSC_PEAKS_MB[7]);
		expect(runnerPeakMb(buildLine(launcher7), major(7))).toBe(TSC_PEAKS_MB[7]);
		const bin = "node /r/node_modules/.bin/tsc";
		expect(runnerPeakMb(buildLine(bin), major(5))).toBe(TSC_PEAKS_MB[5]);
		expect(runnerPeakMb(buildLine(bin), major(null))).toBe(HIGHEST_PEAK_MB);
		expect(runnerPeakMb(buildLine(`${bin}6`), major(6))).toBe(HIGHEST_PEAK_MB);
	});

	it("reads a relative launcher path against its own process's directory, never the reader's (#4892)", () => {
		const seen: string[] = [];
		const read = (bin: string) => {
			seen.push(bin);
			return 7;
		};
		const relative = "node node_modules/.bin/tsc --noEmit";
		expect(runnerPeakMb({ pid: 42, args: relative }, read)).toBe(
			TSC_PEAKS_MB[7],
		);
		expect(seen).toEqual(["/proc/42/cwd/node_modules/.bin/tsc"]);
		expect(runnerPeakMb({ pid: null, args: relative }, read)).toBe(
			HIGHEST_PEAK_MB,
		);
		expect(seen).toHaveLength(1);
	});

	it("charges a launch the peak of the compiler `.bin/tsc` resolves to from its directory up (#4892)", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-slot-"));
		try {
			const tree = (name: string, version: string) => {
				const pkg = path.join(dir, name, "node_modules", "pkg");
				fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
				fs.writeFileSync(
					path.join(pkg, "package.json"),
					JSON.stringify({ version }),
				);
				fs.writeFileSync(path.join(pkg, "bin", "tsc"), "");
				const bin = path.join(dir, name, "node_modules", ".bin");
				fs.mkdirSync(bin);
				fs.symlinkSync("../pkg/bin/tsc", path.join(bin, "tsc"));
				fs.mkdirSync(path.join(dir, name, "sub"));
				return path.join(dir, name, "sub");
			};
			expect(launchPeakMb(tree("seven", "7.0.2"))).toBe(TSC_PEAKS_MB[7]);
			const six = tree("six", "6.0.3");
			fs.renameSync(
				path.join(dir, "six", "node_modules", ".bin", "tsc"),
				path.join(dir, "six", "node_modules", ".bin", "tsc6"),
			);
			expect(launchPeakMb(six, { bin: "tsc6" })).toBe(HIGHEST_PEAK_MB);
			expect(launchPeakMb(tree("five", "5.9.3"))).toBe(TSC_PEAKS_MB[5]);
			expect(launchPeakMb(dir)).toBe(HIGHEST_PEAK_MB);
			expect(checkoutPeakMb(path.join(dir, "seven", "sub"))).toBe(
				TSC_PEAKS_MB[7],
			);
			expect(checkoutPeakMb(dir)).toBe(0);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("holds a launch on its own compiler's rung (#4892)", () => {
		const lightPeakMb = TSC_PEAKS_MB[5] - 200;
		const lightRung = rungMb(lightPeakMb);
		expect(lightRung).toBeLessThan(rung5);
		expect(
			tscDenial(rows("bash -l"), lightRung, 0, { peakMb: lightPeakMb }),
		).toBeNull();
		expect(
			tscDenial(rows("bash -l"), lightRung - 1, 0, { peakMb: lightPeakMb }),
		).toEqual({ limb: "memory", mb: lightRung - 1, rungMb: lightRung });
		expect(
			tscDenial(rows("bash -l"), lightRung, 0, { peakMb: TSC_PEAKS_MB[5] }),
		).toMatchObject({
			limb: "memory",
			rungMb: rung5,
		});
	});

	it("counts a `tsc` by its runner path, never npm's, a shell's, a wrapper's or a queued waiter's line", () => {
		const decoys = rows(
			"sh -c tsc --noEmit && tsc -p tsconfig.strict.json --noEmit",
			"npm exec tsc --noEmit",
			"vim tsconfig.json",
			"timeout 300 node /r/node_modules/.bin/tsc",
			"node scripts/queue-run.js --tsc -- node_modules/.bin/tsc -p . --noEmit",
		);
		expect(tscDenial(decoys, 9000, 0, { peakMb: HIGHEST_PEAK_MB })).toBeNull();
		for (const runner of [
			"node /r/node_modules/.bin/tsc --noEmit",
			"/usr/bin/node /r/node_modules/typescript/bin/tsc -p hooks/tsconfig.json",
			"node /r/.claude/worktrees/implement-1-3fa9c1/node_modules/.bin/tsc --noEmit",
		])
			expect(
				tscDenial([...decoys, ...rows(runner)], 9000, 0, {
					peakMb: HIGHEST_PEAK_MB,
				}),
			).toEqual({
				limb: "count",
				pids: [null],
			});
	});

	it.each([
		[
			"one running, naming its PID (#4359)",
			[{ pid: 4242, args: "node /r/node_modules/.bin/tsc" }],
			9000,
			{ limb: "count", pids: [4242] },
		],
		[
			"MemAvailable under the rung",
			rows("bash -l"),
			rung5 - 1,
			{ limb: "memory", mb: rung5 - 1, rungMb: rung5 },
		],
		[
			"one running under the rung, naming both (#4359)",
			[{ pid: 4242, args: "node /r/node_modules/.bin/tsc" }],
			rung5 - 1,
			{
				limb: "count",
				pids: [4242],
				memory: { mb: rung5 - 1, rungMb: rung5 },
			},
		],
		["neither", rows("bash -l"), rung5, null],
		["`ps` and MemAvailable both unread", null, null, null],
	])("denies on %s", (_label, ps, mb, expected) => {
		expect(tscDenial(ps, mb, 0, { peakMb: HIGHEST_PEAK_MB })).toEqual(expected);
	});

	it("charges what a climbing suite has yet to draw on the rung, naming it apart (#3416)", () => {
		const mb = rung5 + 250;
		expect(
			tscDenial(rows("bash -l"), mb, 251, { peakMb: HIGHEST_PEAK_MB }),
		).toEqual({
			limb: "memory",
			mb,
			rungMb: rung5,
			climbMb: 251,
		});
		expect(
			tscDenial(rows("bash -l"), mb, 250, { peakMb: HIGHEST_PEAK_MB }),
		).toBeNull();
	});

	it("holds a `tsc` the guest admits while Windows is under its floor (#4557, #4850)", () => {
		const buildWindows = (mb: number) => ({
			state: "fresh" as const,
			mb,
			ageS: 30,
		});
		expect(
			tscDenial(rows("bash -l"), 9000, 100, {
				windows: buildWindows(749),
				peakMb: HIGHEST_PEAK_MB,
			}),
		).toEqual({
			limb: "windows",
			mb: 749,
		});
		expect(
			tscDenial(rows("bash -l"), 9000, 100, {
				windows: buildWindows(750),
				peakMb: HIGHEST_PEAK_MB,
			}),
		).toBeNull();
		expect(
			tscDenial(rows("bash -l"), rung5 - 1, 0, {
				windows: buildWindows(10),
				peakMb: HIGHEST_PEAK_MB,
			}),
		).toMatchObject({
			limb: "memory",
		});
	});

	it("fails open on a Windows reading that is stale or absent (#4557)", () => {
		for (const windows of [
			{ state: "absent" as const },
			{ state: "stale" as const, why: "old" },
		])
			expect(
				tscDenial(rows("bash -l"), 9000, 0, {
					windows,
					peakMb: HIGHEST_PEAK_MB,
				}),
			).toBeNull();
	});

	it.each([
		["tsc --noEmit", true],
		["node_modules/.bin/tsc", true],
		["npx tsc -p x", true],
		["npm exec tsc", true],
		["node /r/node_modules/typescript/bin/tsc -p x", true],
		["node /r/node_modules/@typescript/native/bin/tsc -p x", true],
		["/r/node_modules/@typescript/typescript-linux-arm64/lib/tsc -p x", true],
		["node_modules/.bin/tsc6 -p tsconfig.build.json", true],
		["npx tsc6", true],
		["npx tsx a.ts", false],
		["npm run typecheck", false],
		["node scripts/queue-run.js --tsc -- tsc", false],
		["cat tsconfig.json", false],
	])("reads `%s` as a tsc launch: %s", (command, expected) => {
		expect(tscLaunchBin(command.split(" ")) !== null).toBe(expected);
	});

	it.each([
		["nodejs node_modules/.bin/tsc", "tsc"],
		["/usr/bin/node node_modules/.bin/tsc", "tsc"],
		[
			"node --max-old-space-size=2048 node_modules/typescript/bin/tsc --noEmit",
			"tsc",
		],
		["node --import tsx node_modules/.bin/tsc6", "tsc6"],
		["node --check node_modules/.bin/tsc", null],
		["node script.js node_modules/.bin/tsc", null],
	])("finds the script node runs in `%s`: %s (#8534)", (command, bin) => {
		expect(tscLaunchBin(command.split(" "))).toBe(bin);
	});

	it.each([
		["tsc --noEmit", "tsc"],
		["node_modules/.bin/tsc6 -p x", "tsc6"],
		["npm exec tsc6", "tsc6"],
		["npm run typecheck", null],
	])("names `%s`'s binary %s (#4892)", (command, bin) => {
		expect(tscLaunchBin(command.split(" "))).toBe(bin);
	});
});

describe("tscLaunch: a warm launch's charge and cap (#6090)", () => {
	const Typecheck = [
		"sh",
		"-c",
		"tsc --noEmit --checkers $C && tsc -p tsconfig.strict.json --noEmit && node scripts/typecheck-mods.js",
	];
	const warmMb = chargeMb({ kind: "tsc", major: 7, warm: true });
	const coldMb = chargeMb({ kind: "tsc", major: 7 });
	const Warm = {
		major: 7,
		warm: true,
		chargeMb: warmMb,
		capMb: warmMb,
		coldMb,
	};
	const Cold = { major: 7, warm: false, chargeMb: coldMb, capMb: null, coldMb };

	const checkout = () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-warm-"));
		const pkg = path.join(dir, "node_modules", "typescript");
		fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
		fs.writeFileSync(
			path.join(pkg, "package.json"),
			JSON.stringify({ version: "7.0.2" }),
		);
		fs.writeFileSync(path.join(pkg, "bin", "tsc"), "");
		fs.mkdirSync(path.join(dir, "node_modules", ".bin"));
		fs.symlinkSync(
			"../typescript/bin/tsc",
			path.join(dir, "node_modules", ".bin", "tsc"),
		);
		const old = new Date(Date.now() - 60_000);
		for (const name of ["tsconfig.json", "tsconfig.strict.json"]) {
			fs.writeFileSync(path.join(dir, name), "{}");
			fs.utimesSync(path.join(dir, name), old, old);
		}
		const info = (name: string, version = "7.0.2") =>
			fs.writeFileSync(
				path.join(dir, name),
				`{"version":"${version}","root":[1]}`,
			);
		fs.mkdirSync(path.join(dir, "sub"));
		fs.writeFileSync(path.join(dir, "sub", "tsconfig.json"), "{}");
		fs.utimesSync(path.join(dir, "sub", "tsconfig.json"), old, old);
		execFileSync("git", ["init", "-q"], { cwd: dir });
		execFileSync(
			"git",
			["add", "tsconfig.json", "tsconfig.strict.json", "sub"],
			{
				cwd: dir,
			},
		);
		info("tsconfig.tsbuildinfo");
		info("tsconfig.strict.tsbuildinfo");
		info("sub/tsconfig.tsbuildinfo");
		return { dir, info };
	};

	const within = (fn: (c: ReturnType<typeof checkout>) => void) => {
		const c = checkout();
		try {
			fn(c);
		} finally {
			fs.rmSync(c.dir, { recursive: true, force: true });
		}
	};

	it("reads the build info a pass names with --project=", () => {
		within(({ dir }) => {
			expect(
				tscLaunch(dir, ["tsc", "--project=sub"], { scoped: true }),
			).toEqual(Warm);
		});
	});

	it.each([
		["a pass in another directory", ["sh", "-c", "cd sub && tsc"]],
		["a pass in build mode", ["tsc", "-b"]],
		["a pass with --incremental false", ["tsc", "--incremental", "false"]],
		["a pass with --incremental=false", ["tsc", "--incremental=false"]],
		["a command with no tsc pass", ["node", "x.js"]],
	])("is cold for %s, whose build info is unread", (_name, words) => {
		within(({ dir }) => {
			expect(tscLaunch(dir, words, { scoped: true })).toEqual(Cold);
		});
	});

	it("charges a warm launch its warm charge, held as its cap", () => {
		within(({ dir }) => {
			expect(tscLaunch(dir, Typecheck, { scoped: true })).toEqual(Warm);
		});
	});

	it("is cold, uncapped, where no user scope can hold the cap", () => {
		within(({ dir }) => {
			expect(tscLaunch(dir, Typecheck, { scoped: false })).toEqual(Cold);
		});
	});

	it("is cold where one pass's build info is missing, as when pass 1 failed and pass 2 never wrote", () => {
		within(({ dir }) => {
			fs.rmSync(path.join(dir, "tsconfig.strict.tsbuildinfo"));
			expect(tscLaunch(dir, Typecheck, { scoped: true })).toEqual(Cold);
		});
	});

	it("is cold where a build info was written by another compiler version", () => {
		within(({ dir, info }) => {
			info("tsconfig.tsbuildinfo", "7.0.1");
			expect(tscLaunch(dir, Typecheck, { scoped: true })).toEqual(Cold);
		});
	});

	it.each([
		["beside it", "tsconfig.strict.json"],
		["anywhere in the checkout", "sub/tsconfig.json"],
	])(
		"is cold where a tsconfig*.json %s changed after a build info was written",
		(_where, name) => {
			within(({ dir }) => {
				const later = new Date(Date.now() + 60_000);
				fs.utimesSync(path.join(dir, name), later, later);
				expect(tscLaunch(dir, Typecheck, { scoped: true })).toEqual(Cold);
			});
		},
	);

	it("is cold outside a git checkout, whose tsconfig*.json files will not list", () => {
		within(({ dir }) => {
			fs.rmSync(path.join(dir, ".git"), { recursive: true });
			expect(tscLaunch(dir, Typecheck, { scoped: true })).toEqual(Cold);
		});
	});

	const packageLaunch = (command: string, major: number | null) =>
		within(({ dir }) => {
			const charged = chargeMb({ kind: "tsc", major, root: dir });
			expect(tscLaunch(dir, command.split(" "), { scoped: true })).toEqual({
				major,
				warm: false,
				chargeMb: charged,
				capMb: null,
				coldMb: charged,
			});
		});

	it.each([
		["npx -p typescript@5.4.2 tsc --noEmit", 5],
		["npx --yes --package=typescript@^6.0 tsc", 6],
		["npm exec --package typescript@~7.0.2 -- tsc", 7],
		["npx -p @typescript/native-preview@7.0.0-dev.1 tsgo", 7],
		["npx --cache /tmp/c -p typescript@5 tsc", 5],
		["npx -p ts-node@10 -p typescript@5 tsc", 5],
		["npx -p @typescript/vfs@1 -p typescript@5 tsc", 5],
	])(
		"charges `%s` as the major its compiler package pins, where `npx tsc` reads the checkout's (#7534)",
		(command, major) => packageLaunch(command, major),
	);

	it.each([
		"npx -p typescript tsc --noEmit -p tsconfig.json",
		"npx -p typescript@latest tsc",
		"npx -p typescript@>=5 tsc",
		"npx -p @typescript/native tsc",
		"npx -p typescript@5 -p typescript@7 tsc",
		"npx -p ts-node@10 tsc",
		"npx -p @typescript/vfs@1 tsc",
	])(
		"charges `%s` at no major, its compiler unread before launch, where `npx tsc` reads the checkout's (#7534)",
		(command) => packageLaunch(command, null),
	);

	it("charges a plain `npx tsc` as the checkout's own compiler", () => {
		within(({ dir }) => {
			expect(tscLaunch(dir, ["npx", "tsc"], { scoped: true })).toEqual(Warm);
		});
	});

	it("turns a warm launch cold for its retry", () => {
		expect(coldLaunch(Warm)).toEqual(Cold);
	});
});

describe("the type-check slot's Windows limb (#8734)", () => {
	it("admits a charge under the line, and holds an uncharged launch", () => {
		const windows = { state: "fresh", mb: 700, ageS: 0, pagesIn: 0 } as const;
		const denied = (peakMb: number) =>
			tscDenial([], 9000, 0, { windows, peakMb });
		expect(denied(500)).toBeNull();
		expect(denied(0)).toEqual({ limb: "windows", mb: 700 });
		expect(denied(HIGHEST_PEAK_MB)).toEqual({ limb: "windows", mb: 700 });
	});
});
