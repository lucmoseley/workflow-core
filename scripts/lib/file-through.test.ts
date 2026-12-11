// @vitest-environment node
import { describe, expect, it } from "vitest";
import { type FilerRun, readFilerOutcome } from "./file-through.js";

const buildRun = (over: Partial<FilerRun>): FilerRun => ({
	status: 1,
	signal: null,
	stdout: "",
	stderr: "",
	...over,
});

describe("readFilerOutcome — filed, or why not (#7463)", () => {
	it("reads the Filed line as n and url", () => {
		expect(
			readFilerOutcome(
				buildRun({
					status: 0,
					stdout: "Filed #9: https://github.com/x/y/issues/9\n",
				}),
			),
		).toEqual({ n: 9, url: "https://github.com/x/y/issues/9" });
	});

	it("names trimmed stderr with the exit status", () => {
		expect(
			readFilerOutcome(buildRun({ status: 2, stderr: "  refused\n" })),
		).toEqual({ why: "refused", status: 2 });
	});

	it("falls through a whitespace-only stderr to the spawn error", () => {
		expect(
			readFilerOutcome(
				buildRun({ status: null, stderr: " \n", error: new Error("ENOENT") }),
			),
		).toEqual({ why: "ENOENT", status: null });
	});

	it("names the spawn error over stderr where the filer never exited", () => {
		expect(
			readFilerOutcome(
				buildRun({
					status: null,
					signal: "SIGTERM",
					stderr: "checking titles\n",
					error: new Error("spawnSync node ETIMEDOUT"),
				}),
			),
		).toEqual({ why: "spawnSync node ETIMEDOUT", status: null });
	});

	it("names the exit status where stderr is whitespace only", () => {
		expect(readFilerOutcome(buildRun({ stderr: "\n\t " }))).toEqual({
			why: "file-issue.js exited 1",
			status: 1,
		});
	});

	it("names the missing Filed line where the filer exited 0, over its stderr", () => {
		expect(
			readFilerOutcome(
				buildRun({
					status: 0,
					stdout: "#7 is unassigned.\n",
					stderr: "warn\n",
				}),
			),
		).toEqual({
			why: "file-issue.js exited 0 but printed no Filed #<n> line",
			status: 0,
		});
	});

	it("names the signal where the filer was killed", () => {
		expect(
			readFilerOutcome(buildRun({ status: null, signal: "SIGKILL" })),
		).toEqual({ why: "file-issue.js was killed by SIGKILL", status: null });
	});
});
