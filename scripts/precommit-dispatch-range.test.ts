// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	armedBy,
	hook,
	hookSignalled,
	SCRIPT,
} from "./lib/precommit-dispatch-testkit.ts";
import { STOPPED_LINE } from "./lib/precommit-gate-testkit.ts";

const RANGE = ["--gates=range"];
const PROGRAM = "generate-plugin-hooks";
const ARMED = armedBy("scripts/a.js", [
	"every",
	"merge",
	"batch",
	"none",
]).filter(
	(id) => id !== "check-main-checkout-commit" && id !== "review-hold-gate",
);

describe("the landing checks, side by side", () => {
	it("runs every armed row once and refuses on one row's fault", () => {
		const r = hook(
			{ ...SCRIPT, red: "x\n" },
			{ act: `${PROGRAM}:fail`, args: RANGE },
		);
		expect(r.code).toBe(1);
		expect(r.err).toContain(`${PROGRAM} fault`);
		expect(r.loaded.toSorted()).toEqual(ARMED.toSorted());
	});

	it("refuses with exit 2, naming the row, where its process is killed, and still runs the rest", () => {
		const r = hook(SCRIPT, { act: `${PROGRAM}:crash`, args: RANGE });
		expect(r.code).toBe(2);
		expect(r.err).toContain(
			"pre-commit: the plugin-hooks gate threw: its process ended (SIGKILL) before it gave a verdict",
		);
		expect(r.loaded.toSorted()).toEqual(ARMED.toSorted());
	});

	it("refuses with exit 2, naming the row, where it never settles", () => {
		const r = hook(SCRIPT, { act: `${PROGRAM}:never`, args: RANGE });
		expect(r.code).toBe(2);
		expect(r.err).toContain("the plugin-hooks gate threw: its process ended");
	});

	it("names a row that hangs once a signal arrives, and a second ends every process", async () => {
		const r = await hookSignalled(`${PROGRAM}:stuck`, ["SIGTERM", "SIGTERM"], {
			args: RANGE,
			bare: true,
		});
		expect(r.shell.code).toBe(143);
		expect(r.err).toMatch(
			/a signal arrived while these gates ran: .*plugin-hooks/,
		);
	});

	it("lets the rows a group signal lands in clean up, runs no row after, and exits 128 + n", async () => {
		const r = await hookSignalled(`${PROGRAM}:scratch`, ["SIGINT"], {
			args: RANGE,
		});
		expect(r.shell.signal ?? r.shell.code).toBe(
			r.shell.signal ? "SIGINT" : 130,
		);
		expect(r.scratch).toEqual([]);
		expect(r.loaded.length).toBeLessThan(ARMED.length);
		expect(r.err).toContain(STOPPED_LINE);
	});
});

it("refuses a commit with exit 2, naming the row, where it never settles in the shared process", () => {
	const r = hook(SCRIPT, { act: `${PROGRAM}:never`, args: ["--gates=all"] });
	expect(r.code).toBe(2);
	expect(r.err).toContain("pre-commit: the plugin-hooks gate never finished");
});
