// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	CLOSE_ID,
	childDirFixture,
	close,
	closeStoreFixture,
	line,
	NOW,
	otherSeat,
	seat,
	writeRecordFile,
} from "./lib/claude-child-testkit.ts";

childDirFixture();

describe("chrome-close", () => {
	closeStoreFixture();

	it("lists held records with their seat, hold start, title and URL", () => {
		const heldSince = NOW;
		writeRecordFile({
			heldSince,
			heldTab: { tabId: 8, title: "Example", url: "https://example.com/" },
		});
		const r = close(["--held"]);
		expect(r.status).toBe(0);
		expect(line(r).held).toEqual([
			expect.objectContaining({
				sessionId: CLOSE_ID,
				seat: otherSeat(),
				heldSince,
				title: "Example",
				url: "https://example.com/",
			}),
		]);
	});

	it.each([
		["no form", [], "one of --session, --own, --sweep or --held"],
		["two forms", ["--sweep", "--held"], "one of --session"],
		["--trap alone", ["--sweep", "--trap"], "--trap goes with --session"],
		["a session that is no id", ["--session", "../x"], "not a session id"],
		[
			"a --config-dir",
			["--held", "--config-dir", "SEAT"],
			"takes no --config-dir",
		],
	])("refuses %s", (_, args, says) => {
		const r = close(args.map((a) => (a === "SEAT" ? seat : a)));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(r.stderr).toContain("usage: node");
	});
});
