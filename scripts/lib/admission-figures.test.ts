// @vitest-environment node
import { describe, expect, it } from "vitest";
import { admissionFigures, skewShiftMb } from "./admission-figures.js";

const FLOOR = 794;
const HELD = FLOOR + 300;

type Readings = NonNullable<Parameters<typeof admissionFigures>[2]>;
type Procs = Parameters<typeof admissionFigures>[1];
type Mem = Parameters<typeof admissionFigures>[0];

const host = {
	meanMb: 600,
	sigmaMb: 200,
	skew: 0,
	declared: true,
	skewDeclared: true,
};
const figures = (mem: Mem, procs: Procs, readings: Readings = {}) =>
	admissionFigures(mem, procs, { host, ...readings });
const measured = (mem: Mem, procs: Procs, readings?: Readings) => {
	const f = figures(mem, procs, readings);
	if (!f.memRead) throw new Error("memory unread");
	return f;
};

const roomy = { ok: true as const, mb: 4000 + FLOOR };
const scant = { ok: true as const, mb: 100 };
const one = { ok: true as const, sessions: 1 };
const none = { ok: true as const, sessions: 0 };
const over = { overloaded: true, load1: 60, ceiling: 48 };
const capped = {
	ceiling: 3,
	sessions: 2,
	idleSpares: 0,
	slots: 1,
	full: false,
	unknown: null,
};

describe("the CPU limb (#830, #834)", () => {
	it("holds every slot over the load ceiling, the guarantee included, keeping the memory figures", () => {
		const f = measured(roomy, one, { load: over });
		expect(f.byMemory).toBe(4);
		expect(f.memorySlots).toBe(4);
		expect(f.slots).toBe(0);
		expect(f.freeSlots).toBe(0);
		const alone = measured(scant, none, { load: over });
		expect(alone.guaranteed).toBe(true);
		expect(alone.memorySlots).toBe(1);
		expect(alone.slots).toBe(0);
	});

	it("caps the slots at the session ceiling, the guarantee included (#2141)", () => {
		const f = measured(roomy, one, { cpu: capped });
		expect(f.slots).toBe(1);
		expect(f.freeSlots).toBe(1);
		const full = { ...capped, sessions: 3, slots: 0, full: true };
		expect(measured(scant, none, { cpu: full }).slots).toBe(0);
	});

	it("changes nothing where the load and ps are unread", () => {
		const f = measured(roomy, one);
		expect(f.slots).toBe(4);
		expect(f.freeSlots).toBe(4);
	});
});

describe("the type-check reserve and the Windows limbs (#4956)", () => {
	const buildFresh = (mb: number) => ({
		state: "fresh" as const,
		mb,
		ageS: 30,
	});
	const plain = measured(roomy, one);

	it("holds back a type-check's charge, less the share each live session's draw already carries", () => {
		const live = {
			sessions: 2,
			meanMb: 1200,
			varianceMb2: 80_000,
			thirdMomentMb3: 0,
			pssMb: 1665,
			unread: 0,
			noProcessCharged: 0,
			noProcessUncharged: 0,
			problems: [],
		};
		const bare = measured(roomy, one, { live });
		const f = measured(roomy, one, { live, typecheckChargeMb: 1497 });
		expect(f.typecheckReserveMb).toBe(1497 - 2 * 123);
		expect(f.budgetMb).toBe(bare.budgetMb - f.typecheckReserveMb);
		expect(f.byMemory).toBeLessThan(bare.byMemory);
		const many = { ...live, sessions: 13 };
		expect(
			measured(roomy, one, { live: many, typecheckChargeMb: 1497 }),
		).toMatchObject({ typecheckReserveMb: 0, budgetMb: bare.budgetMb });
	});

	it("credits the type-check reserve no share for a waiting session admission charges nothing (#5283)", () => {
		const live = {
			sessions: 5,
			meanMb: 1200,
			varianceMb2: 80_000,
			thirdMomentMb3: 0,
			pssMb: 0,
			unread: 0,
			noProcessCharged: 2,
			noProcessUncharged: 3,
			problems: [],
		};
		expect(
			measured(roomy, one, { live, typecheckChargeMb: 1497 })
				.typecheckReserveMb,
		).toBe(1497 - 2 * 123);
	});

	it("takes off the budget the guest free memory Windows cannot back above its floor", () => {
		const f = measured(roomy, one, {
			windows: buildFresh(1250),
			guestFreeMb: 3000,
		});
		expect(f.windowsChargeMb).toBe(2500);
		expect(f.budgetMb).toBe(plain.budgetMb - 2500);
		expect(f.byMemory).toBe(1);
		expect(f.windowsCapped).toBe(true);
	});

	it("charges Windows nothing for a session that fits in memory the VM already holds", () => {
		for (const guestFreeMb of [0, 500]) {
			const f = measured(roomy, one, {
				windows: buildFresh(1250),
				guestFreeMb,
			});
			expect(f).toMatchObject({
				windowsChargeMb: 0,
				windowsCapped: false,
				byMemory: plain.byMemory,
				slots: plain.slots,
			});
		}
	});

	it("charges all the guest's free memory, and no page cache, where Windows is under its floor", () => {
		const f = measured(roomy, one, {
			windows: buildFresh(550),
			guestFreeMb: 100,
		});
		expect(f.windowsChargeMb).toBe(100);
		expect(
			measured(roomy, one, { windows: buildFresh(550), guestFreeMb: 0 }),
		).toMatchObject({ windowsChargeMb: 0, slots: plain.slots });
	});

	it.each([
		["a stale reading", { state: "stale" as const, why: "old" }, 3000],
		["no memwatch", { state: "absent" as const }, 3000],
		["unread guest free memory", buildFresh(1500), null],
	])("charges nothing on %s", (_name, windows, guestFreeMb) => {
		const f = measured(roomy, one, { windows, guestFreeMb });
		expect(f.windowsChargeMb).toBe(0);
		expect(f.slots).toBe(plain.slots);
	});

	it("adds no session while a queued test run is held on Windows memory, the guarantee included, keeping the memory figures", () => {
		const f = measured(roomy, one, { testsHeld: 1 });
		expect(f.byMemory).toBe(4);
		expect(f.memorySlots).toBe(4);
		expect(f.slots).toBe(0);
		expect(f.freeSlots).toBe(0);
		const alone = measured(scant, none, { testsHeld: 2 });
		expect(alone.memorySlots).toBe(1);
		expect(alone.slots).toBe(0);
	});
});

describe("unread readings", () => {
	it("grants no guarantee where the session count is unread", () => {
		const f = measured(scant, { ok: false, error: "x" });
		expect(f.guaranteed).toBe(false);
		expect(f.slots).toBe(0);
	});

	it("yields no figures where memory is unread, only its error", () => {
		const f = figures({ ok: false, error: "x" }, one);
		expect(f.memRead).toBe(false);
		expect(f).toMatchObject({ error: "x" });
	});
});

describe("one pair per launch (#5704)", () => {
	it("prices k slots at k draws, each launch's claimed pair inside its own", () => {
		const f = measured(roomy, one);
		expect(f.byMemory).toBe(4);
		expect(f.needAtMb).toBe(3058);
	});
});

describe("the skew term (#5967)", () => {
	const pooled = {
		meanMb: 658,
		sigmaMb: 378,
		skew: 1.61,
		declared: false,
		skewDeclared: false,
	};
	const buildLive = (draws: (typeof pooled)[]) => ({
		sessions: draws.length,
		meanMb: draws.reduce((s, d) => s + d.meanMb, 0),
		varianceMb2: draws.reduce((s, d) => s + d.sigmaMb ** 2, 0),
		thirdMomentMb3: draws.reduce((s, d) => s + d.skew * d.sigmaMb ** 3, 0),
		pssMb: 0,
		unread: 0,
		noProcessCharged: 0,
		noProcessUncharged: 0,
		problems: [],
	});

	it("adds (z² − 1)·γ·σ/6 to one session's normal p95: 173 MB on the pooled draw", () => {
		const f = measured(roomy, one, { live: buildLive([pooled]), host: pooled });
		expect(f.drawNeedMb).toBe(1453);
	});

	it("charges the shift once over the whole sum, the same at every session count", () => {
		for (const n of [1, 2, 7, 14]) {
			const live = buildLive(new Array(n).fill(pooled));
			expect(skewShiftMb(live.varianceMb2, live.thirdMomentMb3)).toBeCloseTo(
				173.04,
				1,
			);
		}
	});

	it("weights each repo's skew by its σ³ over the sum's variance", () => {
		const symmetric = { ...pooled, sigmaMb: 100, skew: 0 };
		const live = buildLive([pooled, symmetric]);
		const shift =
			(((1.645 ** 2 - 1) / 6) * 1.61 * 378 ** 3) / (378 ** 2 + 100 ** 2);
		expect(skewShiftMb(live.varianceMb2, live.thirdMomentMb3)).toBeCloseTo(
			shift,
			6,
		);
		expect(shift).toBeCloseTo(161.7, 1);
	});

	it("sums the live sessions' moments with k launches' of another skew", () => {
		const symmetric = { ...pooled, sigmaMb: 100, skew: 0 };
		const f = measured(roomy, one, {
			live: buildLive([symmetric]),
			host: pooled,
		});
		const k = f.byMemory;
		const variance = 100 ** 2 + k * 378 ** 2;
		const third = k * 1.61 * 378 ** 3;
		expect(k).toBeGreaterThan(0);
		expect(f.needAtMb).toBe(
			Math.ceil(
				658 +
					k * 658 +
					1.645 * Math.sqrt(variance) +
					(((1.645 ** 2 - 1) / 6) * third) / variance,
			),
		);
	});

	it("adds nothing where nothing is drawn", () => {
		expect(skewShiftMb(0, 0)).toBe(0);
	});
});

describe("the lander and gate-seat reserves (#2416, #5274)", () => {
	it("takes each off the budget as its own figure, beside the other", () => {
		const f = measured(roomy, one, {
			held: [
				{ field: "landerMb", mb: 300, holding: "", term: "" },
				{ field: "gateMb", mb: 700, holding: "", term: "" },
			],
		});
		expect(f.budgetMb).toBe(4000 - 300 - 700 - 300);
		expect(f.landerMb).toBe(300);
		expect(f.gateMb).toBe(700);
		expect(f.byMemory).toBe(3);
	});
});

describe("the readings' failed reads", () => {
	it("reserves nothing for an unread pool and credits nothing unread, keeping each error", () => {
		const f = measured(roomy, one, {
			overhead: { ok: false, error: "pool" },
			reclaimable: { ok: false, error: "reap" },
		});
		expect(f.reservedMb).toBe(0);
		expect(f.reclaimedMb).toBe(0);
		expect(f.reservedError).toBe("pool");
		expect(f.reclaimableError).toBe("reap");
	});

	it("clamps memory less a reserve larger than it at 0", () => {
		const f = measured(scant, one, { overhead: { ok: true, mb: 800 } });
		expect(f.effectiveMb).toBe(0);
		expect(f.budgetMb).toBe(-HELD);
	});
});
