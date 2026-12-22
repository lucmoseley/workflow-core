// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parkedPromptOf } from "./lib/loop-prompts.js";
import {
	at,
	fakeResumeClaude,
	LISTED,
	markerPath,
	readLines,
	refillSandbox,
	repo,
	run,
	scripts,
	seat,
	settled,
	stub,
	writesCopyRecord,
	writesWokenRecord,
} from "./lib/refill-loop-run-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import {
	buildShortlist,
	buildShortlistRow,
	buildShortlistStub,
} from "./lib/shortlist-fake.ts";

const PARKED_PROMPT = parkedPromptOf(undefined);

refillSandbox();

describe("a parked ticket in a normal-mode loop (#3621)", () => {
	const Job = "job5";
	const ParkedRun = "run with a parked ticket";

	const seed = (parker = true, parkSeat = seat) => {
		stub(
			"pick-next.js",
			buildShortlistStub(
				buildShortlist({
					frontier: [
						buildShortlistRow({
							labels: ["takes:implement", "parked"],
							parkedAt: "2026-10-28T07:41:00Z",
						}),
					],
				}),
			),
		);
		if (!parker) return;
		writeMarker(`seat ${parkSeat}\njob ${Job}\ncwd ${repo}\n5\n`);
		const jobDir = path.join(parkSeat, "jobs", Job);
		fs.mkdirSync(jobDir, { recursive: true });
		fs.writeFileSync(
			path.join(jobDir, "state.json"),
			JSON.stringify({ state: "stopped", sessionId: "s-job5", cwd: repo }),
		);
	};

	const writeMarker = (text: string) => {
		const file = markerPath("s-job5");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, text);
	};

	const stopOnResume = () =>
		`node ${shellQuote(path.join(scripts, "request-stop.js"))};`;

	const launches = () =>
		JSON.parse(fs.readFileSync(at(".refill-loop-state.json"), "utf8")).launches;

	const wakesInPlace = () =>
		fakeResumeClaude(
			Job,
			[LISTED],
			`${stopOnResume()} ${writesWokenRecord(path.join(seat, "jobs", Job, "state.json"), "s-job5")}`,
			{ resumeAs: "woke" },
		);

	it("resumes the session that parked it, in place, from its marker though the loop never launched it, and dispatches nothing", async () => {
		seed();
		wakesInPlace();
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(readLines(at("calls"))).toEqual([
			`--bg --resume s-job5 ${PARKED_PROMPT}`,
		]);
		expect(readLines(at("dispatches"))).toEqual([]);
		expect(r.stdout).toContain(
			`resumed parked ${path.basename(repo)} /implement 5, woken in place`,
		);
		expect(launches().at(-1)).toMatchObject({
			root: repo,
			issues: [5],
			seat,
			jobId: Job,
			finishedAt: null,
			sessionId: "s-job5",
		});
	});

	it("resumes a park on the prompt its marker's cause picks, noting one with nothing to repeat (#3949)", async () => {
		seed();
		writeMarker(`seat ${seat}\njob ${Job}\ncwd ${repo}\ncause LIMIT\n5\n`);
		wakesInPlace();
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(readLines(at("calls"))).toEqual([
			`--bg --resume s-job5 ${parkedPromptOf("LIMIT")}`,
		]);
		expect(launches().at(-1).nothingToRepeat).toBe(true);
	});

	it("hands the old session's marker to the copy, whose typing or ending then takes the label off (#3940)", async () => {
		seed();
		fakeResumeClaude(
			Job,
			[LISTED],
			`${stopOnResume()} ${writesCopyRecord(JSON.stringify({ state: "working", sessionId: "s-copy" }))}`,
		);
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(fs.existsSync(markerPath("s-job5"))).toBe(false);
		expect(readLines(markerPath("s-copy"))).toEqual(
			expect.arrayContaining([`seat ${seat}`, `cwd ${repo}`, "5"]),
		);
	});

	it("keeps the old session's marker, logged, where the copy's will not write (#3940)", async () => {
		seed();
		fs.mkdirSync(markerPath("s-copy"));
		fakeResumeClaude(
			Job,
			[LISTED],
			`${stopOnResume()} ${writesCopyRecord(JSON.stringify({ state: "working", sessionId: "s-copy" }))}`,
		);
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(fs.existsSync(markerPath("s-job5"))).toBe(true);
		expect(r.stdout).toContain("marker of s-job5 not moved");
	});

	it("launches afresh on its takes: command where the resume names no job", async () => {
		seed();
		fakeResumeClaude(Job, [LISTED]);
		fs.writeFileSync(at("bg-stdout"), "");
		fs.writeFileSync(at("bg-stderr"), "");
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(readLines(at("calls"))).toEqual([
			`--bg --resume s-job5 ${PARKED_PROMPT}`,
		]);
		expect(readLines(at("dispatches"))).toEqual(["opus /implement 5"]);
		expect(r.stdout).toMatch(
			/parked .* \/implement 5 not resumed: the launcher never said what it started/,
		);
	});
});
