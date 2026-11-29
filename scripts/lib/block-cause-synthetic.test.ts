// @vitest-environment node
import { describe, expect, it } from "vitest";
import { syntheticStopAt } from "./block-cause.js";
import {
	buildApiRequestRow,
	buildDoneJob,
	buildFounderRow,
	buildReplyRow,
	buildSyntheticRow,
	buildToolCallRow,
	buildToolResultRow,
	STOP_AT,
	stoppedRows,
} from "./synthetic-stop-fixture.js";

const at = Date.parse(STOP_AT);
const read = (job: unknown, rows: unknown) => syntheticStopAt({ job, rows });

describe("a job the harness ended on a synthetic reply", () => {
	it("reads the synthetic record's time where it is the last turn row", () => {
		expect(read(buildDoneJob(), stoppedRows())).toBe(at);
	});

	it("reads it on a job the reaper has since stopped", () => {
		expect(read(buildDoneJob({ state: "stopped" }), stoppedRows())).toBe(at);
	});

	it("reads it past rows that are no turn rows", () => {
		const rows = [
			...stoppedRows(),
			{ type: "attachment", attachment: { type: "output_style" } },
			{ type: "custom-title" },
		];
		expect(read(buildDoneJob(), rows)).toBe(at);
	});
});

describe("no synthetic stop", () => {
	it("reads none where a user row follows it, the founder's prompt included", () => {
		expect(
			read(buildDoneJob(), [...stoppedRows(), buildFounderRow()]),
		).toBeNull();
	});

	it("reads none where a later turn row follows it", () => {
		const rows = [
			...stoppedRows(),
			buildApiRequestRow("2026-11-17T02:48:00.000Z"),
		];
		expect(read(buildDoneJob(), rows)).toBeNull();
		const ended = [
			...stoppedRows(),
			{ type: "system", subtype: "turn_duration", timestamp: STOP_AT },
		];
		expect(read(buildDoneJob(), ended)).toBeNull();
	});

	it("reads none where the synthetic record carries other text", () => {
		const rows = [
			buildToolCallRow(),
			buildToolResultRow(),
			buildSyntheticRow(STOP_AT, "API Error: 529 overloaded"),
		];
		expect(read(buildDoneJob(), rows)).toBeNull();
	});

	it("reads none where it is an API-error or a limit record", () => {
		const apiError = buildSyntheticRow(STOP_AT, "No response requested.", {
			isApiErrorMessage: true,
		});
		expect(read(buildDoneJob(), [buildToolCallRow(), apiError])).toBeNull();
		const limit = buildSyntheticRow(STOP_AT, "You've hit your session limit");
		expect(read(buildDoneJob(), [buildToolCallRow(), limit])).toBeNull();
	});

	it("reads none where the last assistant row a model wrote is a real reply", () => {
		expect(
			read(buildDoneJob(), [buildToolResultRow(), buildReplyRow("done")]),
		).toBeNull();
	});

	it.each(["result: shipped", "needs input: Q1 above — waits on you: #1"])(
		"reads none where the last real reply before it governs with %s",
		(marker) => {
			const rows = [
				buildReplyRow(`All done.\n\n${marker}`),
				buildSyntheticRow(),
			];
			expect(read(buildDoneJob(), rows)).toBeNull();
		},
	);

	it("reads a stop where the last real reply carries only a waiting: marker", () => {
		const rows = [
			buildReplyRow("waiting: the suite runs"),
			buildSyntheticRow(),
		];
		expect(read(buildDoneJob(), rows)).toBe(at);
	});

	it.each(["working", "blocked"])("reads none on a %s job", (state) => {
		expect(read(buildDoneJob({ state }), stoppedRows())).toBeNull();
	});
});

describe("unread, on which nothing acts", () => {
	it("reads unread on an unread job record or one with no state", () => {
		expect(read(null, stoppedRows())).toBe("unread");
		expect(read({ detail: "done" }, stoppedRows())).toBe("unread");
	});

	it("reads unread on an unread transcript", () => {
		expect(read(buildDoneJob(), null)).toBe("unread");
	});

	it("reads unread on malformed rows", () => {
		expect(read(buildDoneJob(), [...stoppedRows(), 7])).toBe("unread");
		expect(read(buildDoneJob(), [{ type: "custom-title" }])).toBe("unread");
	});

	it("reads unread on a synthetic record with no readable time", () => {
		expect(
			read(buildDoneJob(), [buildToolCallRow(), buildSyntheticRow("never")]),
		).toBe("unread");
	});
});
