// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	itNamesItsRecorder,
	type Recording,
	readRecording,
	type ToolAnswer,
} from "./windows-tool-recording-testkit.ts";

type Key = "run" | "missing";

const recorded = readRecording(
	path.join(__dirname, "..", "fixtures", "schtasks.json"),
) as Recording<Record<Key, ToolAnswer>>;

const CASES: {
	key: Key;
	name: string;
	check: (a: ToolAnswer) => void;
}[] = [
	{
		key: "run",
		name: "/Run of a registered task exits 0, printing SUCCESS",
		check(a) {
			expect(a.status).toBe(0);
			expect(a.stdout).toMatch(/^SUCCESS: /);
		},
	},
	{
		key: "missing",
		name: "/Run of an absent task exits 1, printing ERROR on stderr",
		check(a) {
			expect(a.status).toBe(1);
			expect(a.stderr).toMatch(/^ERROR: /);
		},
	},
];

describe("the recorded schtasks.exe", () => {
	itNamesItsRecorder(recorded, "schtasks");
	for (const c of CASES)
		it(c.name, () => {
			const a = recorded.responses[c.key];
			expect(a.argv?.slice(0, 2)).toEqual(["/Run", "/TN"]);
			c.check(a);
		});
});
