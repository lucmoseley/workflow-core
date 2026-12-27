// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	dir,
	FLOOR,
	GROWN,
	GROWN_PSS,
	HELD,
	mbKb,
	PAIR,
	run,
	WHOLE_LANDER,
} from "./lib/admission-machine-testkit.ts";
import { SELF } from "./lib/admission-testkit.ts";
import { GATE_SEAT_DEFAULT_MB } from "./lib/gate-seat.js";
import { chargeMb as launchChargeMb } from "./lib/launch-charge.js";
import { writePsStub } from "./lib/ps-stub.ts";

describe("the gate-seat reserve (#5274, spec #5273 §2)", () => {
	const Undeclared = GATE_SEAT_DEFAULT_MB;
	const big = {
		mb: Undeclared + 3000 + HELD + PAIR,
		sessions: [SELF, GROWN],
		pss: GROWN_PSS,
	};
	const pid = String(process.pid);

	it("holds the whole-suite rung for a gate seat declaring no charge, queued or running", () => {
		const without = run(big).json;
		const { json } = run({ ...big, gates: [{ pid: process.pid }] });
		expect(Undeclared).toBe(3350);
		expect(without.gateMb).toBe(0);
		expect(json.gateMb).toBe(Undeclared);
		expect(json.budgetMb).toBe(without.budgetMb - Undeclared);
		expect(json.slots).toBeLessThan(without.slots);
		expect(json.reason).toMatch(
			new RegExp(`holding ${Undeclared} MB for the gate seat`),
		);
	});

	it("holds the gateSeatMb charge the seat's marker carries", () => {
		expect(
			run({ ...big, gates: [{ pid: process.pid, chargeMb: 1800 }] }).json
				.gateMb,
		).toBe(1800);
	});

	it("holds one reserve, the largest charge, never a sum", () => {
		const { json } = run({
			...big,
			gates: [
				{ pid: process.pid, chargeMb: 1800 },
				{ pid: 1, chargeMb: 1200 },
			],
		});
		expect(json.gateMb).toBe(1800);
	});

	it("holds the largest charge less a running seat's draw while another waits, never the draw twice", () => {
		const { json } = run({
			...big,
			gates: [
				{ pid: process.pid, chargeMb: Undeclared, spawned: true },
				{ pid: 1, chargeMb: Undeclared },
			],
			pss: { ...GROWN_PSS, "9001": mbKb(3000) },
			parents: { "9001": pid },
		});
		expect(json.gateMb).toBe(Undeclared - 3000);
	});

	it("credits a queued seat nothing, its holder having started no command", () => {
		const { json } = run({
			...big,
			gates: [{ pid: process.pid, chargeMb: 1800 }],
			pss: { ...GROWN_PSS, "9001": mbKb(500) },
			parents: { "9001": pid },
		});
		expect(json.gateMb).toBe(1800);
	});

	it("floors the reserve at nothing where a running seat draws past its charge", () => {
		const { json } = run({
			...big,
			gates: [{ pid: process.pid, chargeMb: 1800, spawned: true }],
			pss: { ...GROWN_PSS, "9001": mbKb(2500) },
			parents: { "9001": pid },
		});
		expect(json.gateMb).toBe(0);
	});

	it("reduces the reserve by the PSS of the processes the seat started, the holder itself earning none", () => {
		const { json } = run({
			...big,
			gates: [{ pid: process.pid, chargeMb: 1800, spawned: true }],
			pss: {
				...GROWN_PSS,
				[pid]: mbKb(200),
				"9001": mbKb(500),
				"9002": mbKb(300),
			},
			parents: { "9001": pid, "9002": "9001" },
		});
		expect(json.gateMb).toBe(1800 - 800);
	});

	it("reduces the reserve by a gate a session started, and credits the session none of the gate's subtree", () => {
		const machine = {
			...big,
			pss: { ...GROWN_PSS, [pid]: mbKb(200), "9001": mbKb(800) },
			parents: { [pid]: "701", "9001": pid },
		};
		const ungated = run(machine).json;
		expect(ungated.memory.live.mb).toBe(640 + 200 + 800);
		const { json } = run({
			...machine,
			gates: [{ pid: process.pid, chargeMb: 1800, spawned: true }],
		});
		expect(json.gateMb).toBe(1800 - 800);
		expect(json.memory.live.mb).toBe(640);
		expect(json.drawNeedMb).toBe(ungated.drawNeedMb + 200 + 800);
	});

	it("holds nothing for a dead gate seat's marker", () => {
		expect(run({ ...big, gates: [{ pid: 2 ** 22 + 1 }] }).json.gateMb).toBe(0);
	});

	it("holds both reserves' default charges, and says why, where the suite queue will not read (#5301)", () => {
		const without = run(big).json;
		const { json } = run({
			...big,
			gates: [{ pid: process.pid, chargeMb: 1800 }],
			queueUnreadable: true,
		});
		const lander = launchChargeMb({ kind: "lander", files: [] });
		expect(json.gateMb).toBe(Undeclared);
		expect(json.landerMb).toBe(lander);
		expect(json.budgetMb).toBe(without.budgetMb - Undeclared - lander);
		expect(json.reason).toMatch(
			new RegExp(
				`holding ${lander} MB for the lander's suite, as the suite queue .* would not read \\(EACCES`,
			),
		);
		expect(json.reason).toMatch(
			new RegExp(
				`holding ${Undeclared} MB for the gate seat, as the suite queue .* would not read \\(EACCES`,
			),
		);
	});

	it("prints the reserve in the slot arithmetic beside the lander's", () => {
		const { stdout } = run({
			...big,
			landers: [WHOLE_LANDER],
			gates: [{ pid: 1, chargeMb: 1800 }],
			json: false,
		});
		expect(stdout).toMatch(
			new RegExp(
				`− ${PAIR} pool − ${WHOLE_LANDER.chargeMb} lander − 1800 gate seat − ${FLOOR} floor`,
			),
		);
	});
});

describe("pre-commit's dispatcher reserve (#5936)", () => {
	const Peak = launchChargeMb({ kind: "precommit-dispatch" });
	const Dispatch = "node ./scripts/precommit-dispatch.js";
	const BiomeCharge = launchChargeMb({ kind: "biome" });
	const StagedBiome = "node /plug/scripts/biome-staged.js";
	const big = {
		mb: 3000 + HELD + PAIR,
		sessions: [SELF, GROWN],
		pss: GROWN_PSS,
	};
	const twoFormatPs = (rows: [number, string][]) =>
		writePsStub(
			dir,
			rows.map(([pid, args]) => `${pid} 1000 ${args}`),
			{ argsOnly: rows.map(([pid, args]) => `${pid} ${args}`) },
		);

	it("holds nothing while no dispatcher runs", () => {
		const { json } = run({ ...big, psPath: twoFormatPs([[701, "claude"]]) });
		expect(json.precommitMb).toBe(0);
	});

	it("holds a running dispatcher's peak less its tree's PSS, and says so", () => {
		const without = run(big).json;
		const running = {
			...big,
			psPath: twoFormatPs([
				[9200, Dispatch],
				[9201, "git rev-parse HEAD"],
			]),
			pss: { ...GROWN_PSS, "9200": mbKb(150), "9201": mbKb(20) },
			parents: { "9201": "9200" },
		};
		const { json } = run(running);
		const { stdout } = run({ ...running, json: false });
		expect(json.precommitMb).toBe(Peak - 170);
		expect(json.budgetMb).toBe(without.budgetMb - (Peak - 170));
		expect(json.reason).toMatch(
			new RegExp(
				`holding ${Peak - 170} MB for pre-commit's running dispatchers and Biome launches`,
			),
		);
		expect(stdout).toMatch(
			new RegExp(`− ${Peak - 170} pre-commit − ${FLOOR} floor`),
		);
	});

	it("holds a running staged Biome check at its own charge less its tree's PSS (#7304)", () => {
		const { json } = run({
			...big,
			mb: 3000 + HELD + PAIR + BiomeCharge,
			psPath: twoFormatPs([
				[9200, StagedBiome],
				[9201, "/r/node_modules/@biomejs/cli-linux-arm64/biome check a.js"],
			]),
			pss: { ...GROWN_PSS, "9200": mbKb(40), "9201": mbKb(260) },
			parents: { "9201": "9200" },
		});
		expect(json.precommitMb).toBe(BiomeCharge - 300);
	});

	it.each([
		["dispatcher", Dispatch, Peak],
		["Biome launch", StagedBiome, BiomeCharge],
	])(
		"holds a %s under another session at its full charge, that session's PSS already crediting its tree (#8614)",
		(_, launch, charge) => {
			const { json } = run({
				...big,
				mb: 3000 + HELD + PAIR + charge,
				psPath: twoFormatPs([
					[701, "claude"],
					[9200, launch],
					[9201, "git rev-parse HEAD"],
				]),
				pss: { "701": mbKb(100), "9200": mbKb(280), "9201": mbKb(20) },
				parents: { "9200": "701", "9201": "9200" },
			});
			expect(json.precommitMb).toBe(charge);
		},
	);

	it("leaves the budget less the live sessions' need no higher as another session's dispatcher draws (#8614)", () => {
		const headroomAt = (drawnMb: number) => {
			const { json } = run({
				...big,
				mb: 4000 + HELD + PAIR - drawnMb,
				psPath: twoFormatPs([
					[701, "claude"],
					[9200, Dispatch],
				]),
				pss: { "701": mbKb(100), "9200": mbKb(drawnMb) },
				parents: { "9200": "701" },
			});
			return json.budgetMb - json.drawNeedMb;
		};
		expect(headroomAt(Peak)).toBeLessThanOrEqual(headroomAt(0));
	});

	it("credits a dispatcher under an ended session still listed its PSS, as no draw credits it (#8614)", () => {
		const { json } = run({
			...big,
			agentsRaw: JSON.stringify([
				{ sessionId: SELF, cwd: dir },
				{
					sessionId: "other",
					pid: 701,
					kind: "background",
					state: "done",
					tempo: "active",
					cwd: dir,
				},
			]),
			psPath: twoFormatPs([
				[701, "claude"],
				[9200, Dispatch],
			]),
			pss: { ...GROWN_PSS, "9200": mbKb(300) },
			parents: { "9200": "701" },
		});
		expect(json.precommitMb).toBe(Peak - 300);
	});

	it("credits a dispatcher under this session its own and its children's PSS (#8614)", () => {
		const { json } = run({
			...big,
			sessions: [`${SELF}@600`, GROWN],
			psPath: twoFormatPs([
				[600, "claude"],
				[701, "claude"],
				[9200, Dispatch],
				[9201, "git rev-parse HEAD"],
			]),
			pss: { ...GROWN_PSS, "9200": mbKb(150), "9201": mbKb(20) },
			parents: { "9200": "600", "9201": "9200" },
		});
		expect(json.precommitMb).toBe(Peak - 170);
	});

	it("sums the dispatchers running at once, each floored at nothing", () => {
		const { json } = run({
			...big,
			psPath: twoFormatPs([
				[9200, Dispatch],
				[9300, `node --max-semi-space-size=4 ${Dispatch.slice(5)}`],
				[9400, Dispatch],
			]),
			pss: {
				...GROWN_PSS,
				"9200": mbKb(100),
				"9300": mbKb(200),
				"9400": mbKb(Peak + 50),
			},
		});
		expect(json.precommitMb).toBe(Peak - 100 + Peak - 200);
	});

	it("holds the larger pre-commit stage's peak, and says why, where `ps` will not list", () => {
		const { json } = run({ ...big, psFails: true });
		expect(json.precommitMb).toBe(BiomeCharge);
		expect(json.reason).toMatch(
			/pre-commit's running dispatchers and Biome launches, as one pre-commit stage's peak: `ps` would not list/,
		);
	});

	it("holds nothing for a dispatcher that has exited, or one a test run started", () => {
		const { json } = run({
			...big,
			psPath: twoFormatPs([
				[9200, Dispatch],
				[9500, "node /r/node_modules/.bin/vitest run"],
				[9501, Dispatch],
			]),
			pss: { ...GROWN_PSS, "9501": mbKb(20) },
			parents: { "9501": "9500" },
		});
		expect(json.precommitMb).toBe(0);
	});
});
