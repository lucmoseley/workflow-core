import { describe, expect, it } from "vitest";
import { decideDueIssue, type MapComment } from "./duet-dispatch-due.mts";

const at = (iso: string) => Date.parse(iso);
const NOW_10AM_PST = at("2026-12-15T18:00:00Z");
const PROCEDURE = "`docs/agents/duet-dispatch.md`";

const buildRunRecord = (createdAt: string): MapComment => ({
	body: "**Duet run:** mantahostels\nCredit before $75, after $40.",
	createdAt,
});

describe("decideDueIssue", () => {
	it("files a body pointing at the procedure on a day with no run", () => {
		const action = decideDueIssue(NOW_10AM_PST, PROCEDURE, () => [
			buildRunRecord("2026-12-14T20:00:00Z"),
		]);
		expect(action).toMatchObject({ kind: "file", today: "2026-12-15" });
		expect(action.kind === "file" && action.body).toContain(PROCEDURE);
		expect(action.kind === "file" && action.body).toContain(
			"once step 7 records the run on the Duet credit map (#7869)",
		);
	});

	it("closes on a run recorded today, Pacific, across two UTC days", () => {
		const recordedAt1amPst = "2026-12-15T09:00:00Z";
		const readAt8pmPst = at("2026-12-16T04:00:00Z");
		expect(
			decideDueIssue(readAt8pmPst, PROCEDURE, () => [
				buildRunRecord(recordedAt1amPst),
			]),
		).toEqual({
			kind: "close",
			reason: "A Duet run is recorded on #7869 for 2026-12-15",
		});
	});

	it.each([
		["a comment without the run line", "a note on the map"],
		["a run line in a code block", "    **Duet run:** mantahostels"],
	])("takes %s for no run", (_what, body) => {
		expect(
			decideDueIssue(NOW_10AM_PST, PROCEDURE, () => [
				{ body, createdAt: "2026-12-15T18:00:00Z" },
			]).kind,
		).toBe("file");
	});

	it("files on 8 Jan 2027 at 23:00 PST", () => {
		expect(
			decideDueIssue(at("2027-01-09T07:00:00Z"), PROCEDURE, () => []),
		).toMatchObject({
			kind: "file",
			today: "2027-01-08",
		});
	});

	it("closes after 8 Jan 2027, Pacific, reading no comment", () => {
		expect(
			decideDueIssue(at("2027-01-09T08:00:00Z"), PROCEDURE, () => {
				throw new Error("read the map after the credit ended");
			}),
		).toEqual({
			kind: "close",
			reason: "The Duet credit ended on 8 Jan 2027 11:59 PM PST",
		});
	});
});
