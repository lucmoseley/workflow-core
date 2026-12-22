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
	it("runs every armed row once, and prints each row's fault, its direct stderr and a repeated WARN in row order (#8309)", () => {
		const [first, second, third] = ARMED;
		const r = hook(
			{ ...SCRIPT, red: "x\n" },
			{ act: `${first}:fail,${second}:speak,${third}:speak`, args: RANGE },
		);
		expect(r.code).toBe(1);
		expect(r.loaded.toSorted()).toEqual(ARMED.toSorted());
		const said = r.err.slice(r.err.indexOf(`${first} fault`));
		expect(
			said.split("\n").filter((l) => /^WARN said| alone$/.test(l)),
		).toEqual(["WARN said straight out", `${second} alone`, `${third} alone`]);
	});

	it("refuses with exit 2, naming each row, where one's process is killed and another never settles, and still runs the rest", () => {
		const r = hook(SCRIPT, {
			act: `${ARMED[1]}:crash,${PROGRAM}:never`,
			args: RANGE,
		});
		expect(r.code).toBe(2);
		expect(r.err).toContain(
			"pre-commit: the context-budget gate threw: its process ended (SIGKILL) before it gave a verdict",
		);
		expect(r.err).toContain(
			"pre-commit: the plugin-hooks gate threw: its process ended (exit 0) before it gave a verdict",
		);
		expect(r.loaded.toSorted()).toEqual(ARMED.toSorted());
	});

	it("names a row still running at a signal, and lets it clean up where a second reaches the dispatcher alone (#8309)", async () => {
		const r = await hookSignalled(
			`${PROGRAM}:scratch`,
			["SIGTERM", "SIGTERM"],
			{ args: RANGE, bare: true },
		);
		expect(r.shell.code).toBe(143);
		expect(r.err).toMatch(
			/a signal arrived while these gates ran: .*plugin-hooks/,
		);
		expect(r.scratch).toEqual([]);
	});

	it("lets the rows a group signal lands in clean up, runs no row after, and exits 128 + n", async () => {
		const held = ARMED.slice(1, 5);
		const r = await hookSignalled(
			held.map((id) => `${id}:scratch`).join(","),
			["SIGINT"],
			{ args: RANGE },
		);
		expect(r.shell.signal ?? r.shell.code).toBe(
			r.shell.signal ? "SIGINT" : 130,
		);
		expect(r.scratch).toEqual([]);
		expect(r.loaded.toSorted()).toEqual(ARMED.slice(0, 5).toSorted());
		expect(r.err).toContain(STOPPED_LINE);
	});
});

it("refuses a commit with exit 2, naming the row, where it never settles in the shared process (#8309); 'the failure policy' in precommit-dispatch.test.ts holds the passing pair", () => {
	const r = hook(SCRIPT, { act: `${PROGRAM}:never`, args: ["--gates=all"] });
	expect(r.code).toBe(2);
	expect(r.err).toContain("pre-commit: the plugin-hooks gate never finished");
});
