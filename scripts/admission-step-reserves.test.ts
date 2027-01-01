// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readTreePssKb } from "./lib/admission.js";
import {
	dir,
	FLOOR,
	GROWN,
	GROWN_PSS,
	HELD,
	HOST_DRAW,
	type Machine,
	mbKb,
	PAIR,
	run,
	WHOLE_LANDER,
} from "./lib/admission-machine-testkit.ts";
import { SELF, writeProcRoot } from "./lib/admission-testkit.ts";
import { chargeMb as launchChargeMb } from "./lib/launch-charge.js";

const buildRepo = (name: string, configText: string) => {
	const root = path.join(dir, name);
	fs.mkdirSync(path.join(root, ".git"), { recursive: true });
	fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		configText,
	);
	return root;
};

describe("the heavy-step reserve (#8192)", () => {
	const Peak = 2000;
	const Suite = "sh scripts/test.sh";
	const declared = {
		...HOST_DRAW,
		heavySteps: [
			{ name: "full suite", command: "scripts/test\\.sh", peakMb: Peak },
		],
	};
	const buildMachine = (m: Machine): Machine => ({
		mb: 3000 + HELD + PAIR + Peak,
		hostConfig: declared,
		...m,
	});

	it("holds a step under another session at its whole peak, that session's PSS already crediting its tree", () => {
		const running = buildMachine({
			sessions: [SELF, GROWN],
			psLines: ["701 1000 claude", `9200 1000 ${Suite}`],
			pss: { ...GROWN_PSS, "9200": mbKb(500) },
			parents: { "9200": "701" },
		});
		const { json } = run(running);
		const { stdout } = run({ ...running, json: false });
		expect(json.heavyStepMb).toBe(Peak);
		expect(json.reason).toMatch(
			new RegExp(
				`holding ${Peak} MB for the heavy steps running: full suite \\(pid 9200, its tree credited through its session's PSS\\) ${Peak} MB`,
			),
		);
		expect(stdout).toMatch(new RegExp(`− ${Peak} heavy step − ${FLOOR} floor`));
		expect(stdout).toMatch(/− 1140 MB they already hold/);
	});

	it("holds a step under this session at its peak less its tree's PSS", () => {
		const { json } = run(
			buildMachine({
				sessions: [`${SELF}@600`, GROWN],
				psLines: ["600 1000 claude", "701 1000 claude", `9200 1000 ${Suite}`],
				pss: { ...GROWN_PSS, "9200": mbKb(300), "9201": mbKb(200) },
				parents: { "9200": "600", "9201": "9200" },
			}),
		);
		expect(json.heavyStepMb).toBe(Peak - 500);
	});

	it("holds a step under an ended session at its peak less its tree's PSS, as no draw credits it", () => {
		const host = path.join(dir, "host");
		const { json } = run(
			buildMachine({
				agentsRaw: JSON.stringify([
					{ sessionId: SELF, cwd: host },
					{
						sessionId: "other",
						pid: 701,
						kind: "background",
						state: "done",
						cwd: host,
					},
				]),
				psLines: ["701 1000 claude", `9200 1000 ${Suite}`],
				pss: { ...GROWN_PSS, "9200": mbKb(500) },
				parents: { "9200": "701" },
			}),
		);
		expect(json.heavyStepMb).toBe(Peak - 500);
	});

	it("holds nothing for a malformed declaration, and says so", () => {
		const { json } = run(
			buildMachine({
				hostConfig: {
					...HOST_DRAW,
					heavySteps: [{ name: "full suite", command: "(", peakMb: Peak }],
				},
				sessions: [SELF, GROWN],
				psLines: ["701 1000 claude", `9200 1000 ${Suite}`],
				pss: GROWN_PSS,
				parents: { "9200": "701" },
			}),
		);
		expect(json.heavyStepMb).toBe(0);
		expect(json.reason).toMatch(
			/holding 0 MB for the heavy steps running: none; a repo's declared heavySteps went unread, so its steps hold nothing: .*"heavySteps" is not/,
		);
	});

	it("holds nothing for a session whose repo's config will not parse, and says so", () => {
		const broken = buildRepo("broken", "{");
		const { json } = run(
			buildMachine({
				agentsRaw: JSON.stringify([
					{ sessionId: SELF, cwd: path.join(dir, "host") },
					{ sessionId: "other", pid: 701, cwd: broken },
				]),
				psLines: ["701 1000 claude", `9200 1000 ${Suite}`],
				pss: GROWN_PSS,
				parents: { "9200": "701" },
			}),
		);
		expect(json.heavyStepMb).toBe(0);
		expect(json.reason).toMatch(
			new RegExp(
				`heavySteps went unread, so its steps hold nothing: ${broken}: `,
			),
		);
	});

	it("holds nothing once the step has ended", () => {
		const { json } = run(
			buildMachine({
				sessions: [SELF, GROWN],
				psLines: ["701 1000 claude"],
				pss: GROWN_PSS,
				parents: { "9200": "701" },
			}),
		);
		expect(json.heavyStepMb).toBe(0);
	});

	it.each([
		["holds nothing of its own for", "9200", 0],
		["still holds", "1", 3600],
	])(
		"%s a step its shell matches, going by where the large launcher sits",
		(_what, launcher, held) => {
			const { json } = run(
				buildMachine({
					hostConfig: {
						...HOST_DRAW,
						heavySteps: [
							{ name: "cut-out", command: "cut\\.py", peakMb: 3600 },
						],
					},
					sessions: [SELF, GROWN],
					psLines: ["701 1000 claude", "9200 1000 sh -c cut.py"],
					parents: { "9200": "701", [process.pid]: launcher },
					largeJobs: [{ pid: process.pid, chargeMb: 6000, spawned: true }],
					pss: GROWN_PSS,
				}),
			);
			expect(json.heavyStepMb).toBe(held);
		},
	);

	it("holds nothing for a step its repo does not declare", () => {
		const { json } = run(
			buildMachine({
				hostConfig: HOST_DRAW,
				sessions: [SELF, GROWN],
				psLines: ["701 1000 claude", `9200 1000 ${Suite}`],
				pss: GROWN_PSS,
				parents: { "9200": "701" },
			}),
		);
		expect(json.heavyStepMb).toBe(0);
	});

	describe("steps sharing a group, which serialise on one lock (#8340)", () => {
		const modelCommand = "python3 scripts/suspects.py";
		const calibrateCommand = "python3 scripts/suspects_calibrate.py";
		const buildGrouped = (group?: string) => ({
			...HOST_DRAW,
			heavySteps: [
				{ name: "model run", command: "suspects\\.py", peakMb: 3600, group },
				{
					name: "calibration",
					command: "suspects_calibrate\\.py",
					peakMb: 1500,
					group,
				},
			],
		});
		const buildTwoSessions = (first: string, second: string, group?: string) =>
			buildMachine({
				hostConfig: buildGrouped(group),
				sessions: [SELF, GROWN, "third@702"],
				psLines: [
					"701 1000 claude",
					"702 1000 claude",
					`9200 1000 ${first}`,
					`9300 1000 ${second}`,
				],
				pss: { ...GROWN_PSS, "702": mbKb(640), "9300": mbKb(77) },
				parents: { "9200": "701", "9300": "702" },
			});

		it("holds two drawn matches of one grouped step one peak between them, naming both as sharing it", () => {
			const { json } = run(
				buildTwoSessions(modelCommand, modelCommand, "model"),
			);
			expect(json.heavyStepMb).toBe(3600);
			expect(json.reason).toMatch(
				/the heavy steps running: group "model" 3600 MB, shared by model run \(pid 9200[^)]*\), model run \(pid 9300[^)]*\)/,
			);
		});

		it("holds two steps of one group at the larger peak", () => {
			const { json } = run(
				buildTwoSessions(calibrateCommand, modelCommand, "model"),
			);
			expect(json.heavyStepMb).toBe(3600);
		});

		it("still holds two ungrouped matches a peak each", () => {
			const { json } = run(buildTwoSessions(modelCommand, modelCommand));
			expect(json.heavyStepMb).toBe(7200);
		});

		it("credits a grouped match's tree PSS where no draw credits it against the group's one peak", () => {
			const { json } = run(
				buildMachine({
					hostConfig: buildGrouped("model"),
					sessions: [`${SELF}@600`, GROWN],
					psLines: [
						"600 1000 claude",
						"701 1000 claude",
						`9100 1000 ${modelCommand}`,
						`9200 1000 ${modelCommand}`,
					],
					pss: { ...GROWN_PSS, "9100": mbKb(3000) },
					parents: { "9100": "600", "9200": "701" },
				}),
			);
			expect(json.heavyStepMb).toBe(600);
		});

		it("holds one peak for a group two repos both declare", () => {
			const other = buildRepo(
				"other-repo",
				JSON.stringify(buildGrouped("model")),
			);
			const { json } = run(
				buildMachine({
					hostConfig: buildGrouped("model"),
					agentsRaw: JSON.stringify([
						{ sessionId: SELF, cwd: path.join(dir, "host") },
						{ sessionId: "other", pid: 701, cwd: path.join(dir, "host") },
						{ sessionId: "third", pid: 702, cwd: other },
					]),
					psLines: [
						"701 1000 claude",
						"702 1000 claude",
						`9200 1000 ${modelCommand}`,
						`9300 1000 ${modelCommand}`,
					],
					pss: { ...GROWN_PSS, "702": mbKb(640) },
					parents: { "9200": "701", "9300": "702" },
				}),
			);
			expect(json.heavyStepMb).toBe(3600);
		});
	});

	it("holds the largest declared peak, and says why, where `ps` will not list", () => {
		const { json } = run(
			buildMachine({ sessions: [SELF, GROWN], pss: GROWN_PSS, psFails: true }),
		);
		expect(json.heavyStepMb).toBe(Peak);
		expect(json.reason).toMatch(
			/the heavy steps running, as the largest declared step's peak: `ps` would not list/,
		);
	});
});

describe("the type-check reserve (#5703)", () => {
	const chargeMb = launchChargeMb({ kind: "tsc" });
	const pid = String(process.pid);
	const big = {
		mb: 9000,
		sessions: [SELF, GROWN],
		pss: GROWN_PSS,
	};

	it("holds none with no type-check queued or running, and a queued one's charge less the live sessions' suite share", () => {
		const without = run(big).json;
		expect(without.typecheckReserveMb).toBe(0);
		const { json } = run({
			...big,
			typechecks: [{ pid: process.pid, chargeMb }],
		});
		expect(json.typecheckReserveMb).toBe(chargeMb - 123);
		expect(json.budgetMb).toBe(without.budgetMb - json.typecheckReserveMb);
	});

	it("holds a running type-check's charge less the PSS its tree already holds", () => {
		const queued = run({
			...big,
			typechecks: [{ pid: process.pid, chargeMb }],
		}).json;
		const { json } = run({
			...big,
			typechecks: [{ pid: process.pid, chargeMb, spawned: true }],
			pss: { ...GROWN_PSS, "9001": mbKb(600) },
			parents: { "9001": pid },
		});
		expect(json.typecheckReserveMb).toBe(queued.typecheckReserveMb - 600);
	});

	it("holds the full charge for a type-check a session started, whose PSS the session's draw already counts", () => {
		const queued = run({
			...big,
			typechecks: [{ pid: process.pid, chargeMb }],
		}).json;
		const { json } = run({
			...big,
			typechecks: [{ pid: process.pid, chargeMb, spawned: true }],
			pss: { ...GROWN_PSS, "9001": mbKb(600) },
			parents: { [pid]: "701", "9001": pid },
		});
		expect(json.typecheckReserveMb).toBe(queued.typecheckReserveMb);
	});

	it("subtracts the PSS of a running type-check the admitting session started, whose own PSS no draw counts", () => {
		const queued = run({
			...big,
			typechecks: [{ pid: process.pid, chargeMb }],
		}).json;
		const { json } = run({
			...big,
			sessions: [`${SELF}@702`, GROWN],
			typechecks: [{ pid: process.pid, chargeMb, spawned: true }],
			pss: { ...GROWN_PSS, "9001": mbKb(600) },
			parents: { [pid]: "702", "9001": pid },
		});
		expect(json.typecheckReserveMb).toBe(queued.typecheckReserveMb - 600);
	});

	it("charges a memory-held type-check once, by the held-run reserve", () => {
		const { json } = run({
			...big,
			typechecks: [{ pid: process.pid, chargeMb, memoryHeld: true }],
		});
		expect(json.typecheckReserveMb).toBe(0);
		expect(json.heldRunMb).toBe(chargeMb);
	});

	it("holds none for a dead type-check's marker", () => {
		expect(
			run({ ...big, typechecks: [{ pid: 2 ** 22 + 1, chargeMb }] }).json
				.typecheckReserveMb,
		).toBe(0);
	});
});

describe("the browser-check reserve (#8575)", () => {
	const chargeMb = 1500;
	const big = { mb: 9000, sessions: [SELF, GROWN], pss: GROWN_PSS };

	it("holds a running check's charge less the PSS its tree already holds, and none for one still waiting", () => {
		const without = run(big).json;
		expect(without.browserMb).toBe(0);
		const { json } = run({
			...big,
			browserChecks: [
				{ pid: process.pid, chargeMb, spawned: true },
				{ pid: process.ppid, chargeMb },
			],
			pss: { ...GROWN_PSS, "9001": mbKb(600) },
			parents: { "9001": String(process.pid) },
		});
		expect(json.browserMb).toBe(chargeMb - 600);
		expect(json.budgetMb).toBe(without.budgetMb - (chargeMb - 600));
	});

	it("leaves a memory-held check to the held-run reserve", () => {
		const { json } = run({
			...big,
			browserChecks: [{ pid: process.pid, chargeMb, memoryHeld: true }],
		});
		expect(json.browserMb).toBe(0);
		expect(json.heldRunMb).toBe(chargeMb);
	});
});

describe("the large-job reserve (#8747)", () => {
	const chargeMb = 6000;
	const big = { mb: 9000, sessions: [SELF, GROWN], pss: GROWN_PSS };

	it("holds the cap less the job's draw, which no session is credited with", () => {
		const without = run(big).json;
		expect(without.largeMb).toBe(0);
		const { json } = run({
			...big,
			largeJobs: [{ pid: process.pid, chargeMb, spawned: true }],
			pss: { ...GROWN_PSS, "9001": mbKb(600) },
			parents: { "9001": String(process.pid), [process.pid]: "9000" },
		});
		expect(json.largeMb).toBe(chargeMb - 600);
	});

	it("holds none for a dead launcher's marker", () => {
		const { json } = run({
			...big,
			largeJobs: [{ pid: 2 ** 22 + 1, chargeMb, spawned: true }],
		});
		expect(json.largeMb).toBe(0);
	});

	it("leaves a memory-held job to the held-run reserve", () => {
		const { json } = run({
			...big,
			largeJobs: [{ pid: process.pid, chargeMb, memoryHeld: true }],
		});
		expect(json.largeMb).toBe(0);
		expect(json.heldRunMb).toBe(chargeMb);
	});
});

describe("the lander's suite reserve (#2416)", () => {
	const LanderDraw = WHOLE_LANDER.chargeMb;
	const big = {
		mb: 6000 + HELD + PAIR,
		sessions: [SELF, GROWN],
		pss: GROWN_PSS,
		hostConfig: { sessionMeanMb: 2000, sessionSigmaMb: 200, sessionSkew: 0 },
	};

	it("admits one fewer session while a lander's marker is live", () => {
		const without = run(big).json;
		const withLander = run({ ...big, landers: [WHOLE_LANDER] }).json;
		expect(without.slots).toBe(2);
		expect(withLander.landerMb).toBe(LanderDraw);
		expect(withLander.budgetMb).toBe(6000 - LanderDraw);
		expect(withLander.slots).toBe(1);
		expect(withLander.reason).toMatch(
			new RegExp(`holding ${LanderDraw} MB for the lander's suite`),
		);
	});

	it("holds the charge the lander's marker carries (#3323)", () => {
		const named = { pid: process.pid, chargeMb: 600 };
		expect(run({ ...big, landers: [named] }).json.landerMb).toBe(600);
	});

	it("samples a tester run's tree peak as the PSS of its root and every process under it (#3323)", () => {
		vi.stubEnv(
			"WFC_PROC",
			writeProcRoot(dir, {
				pss: { "50": 100, "51": 200, "52": 300, "60": 9000 },
				parents: { "51": "50", "52": "51", "60": "1" },
			}),
		);
		expect(readTreePssKb(50)).toBe(600);
	});

	it("credits the lander's suite its current PSS, so it counts once, and the lander itself none", () => {
		const pid = String(process.pid);
		const { json } = run({
			...big,
			landers: [WHOLE_LANDER],
			pss: { ...GROWN_PSS, [pid]: mbKb(200), "9001": mbKb(800) },
			parents: { "9001": pid },
		});
		expect(json.landerMb).toBe(LanderDraw - 800);
	});

	it("credits a lander a session started nothing, the session's PSS already crediting it", () => {
		const pid = String(process.pid);
		const { json } = run({
			...big,
			landers: [WHOLE_LANDER],
			pss: { ...GROWN_PSS, "9001": mbKb(800) },
			parents: { [pid]: "701", "9001": pid },
		});
		expect(json.landerMb).toBe(LanderDraw);
	});

	it("holds nothing for a dead lander's marker", () => {
		expect(
			run({ ...big, landers: [{ ...WHOLE_LANDER, pid: 2 ** 22 + 1 }] }).json
				.landerMb,
		).toBe(0);
	});

	it("prints the reserve in the slot arithmetic", () => {
		const { stdout } = run({ ...big, landers: [WHOLE_LANDER], json: false });
		expect(stdout).toMatch(
			new RegExp(`− ${PAIR} pool − ${LanderDraw} lander − ${FLOOR} floor`),
		);
	});
});

describe("the held-run reserve (#5555)", () => {
	const Suite = 3000;
	const room = Suite + HELD + PAIR;

	it("refuses a session that fits without the reserve while a held run's charge would not fit beside it", () => {
		const machine = { mb: room, sessions: [SELF, GROWN], pss: GROWN_PSS };
		const without = run(machine).json;
		expect(without.slots).toBeGreaterThan(0);
		const { json } = run({
			...machine,
			heldRuns: [{ pid: process.pid, chargeMb: Suite }],
		});
		expect(json.heldRunMb).toBe(Suite);
		expect(json.budgetMb).toBe(without.budgetMb - Suite);
		expect(json.slots).toBe(0);
		expect(json.reason).toMatch(
			new RegExp(
				`holding ${Suite} MB for the queued run the memory rung holds`,
			),
		);
	});

	it("still admits a session that fits beside the held run's charge", () => {
		const { json } = run({
			mb: room + Suite,
			sessions: [SELF, GROWN],
			pss: GROWN_PSS,
			heldRuns: [{ pid: process.pid, chargeMb: Suite }],
		});
		expect(json.heldRunMb).toBe(Suite);
		expect(json.slots).toBeGreaterThan(0);
	});

	it("holds the room the run's rung needs where it is more than its charge", () => {
		const { json } = run({
			mb: room + 4000,
			heldRuns: [{ pid: process.pid, chargeMb: 1929, rungMb: 3350 }],
		});
		expect(json.heldRunMb).toBe(3350 - HELD);
	});

	it("prints the reserve in the slot arithmetic", () => {
		const { stdout } = run({
			mb: room + 4000,
			heldRuns: [{ pid: process.pid, chargeMb: Suite }],
			json: false,
		});
		expect(stdout).toMatch(new RegExp(`− ${Suite} held run − ${FLOOR} floor`));
	});
});
