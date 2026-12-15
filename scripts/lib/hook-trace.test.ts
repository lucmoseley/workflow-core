import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { hookMs, readTracedHooks } from "./hook-trace.mts";
import { registerTempCleanup } from "./precommit-gate-harness.js";

const temps = registerTempCleanup();
const tmpDir = () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-trace-"));
	temps.push(dir);
	return dir;
};

it("reads the hooks the caller's own git ran from its trace2 file, never a hook's nested git, and sums each hook's ms", () => {
	const file = path.join(tmpDir(), "trace.json");
	const ev = (o: Record<string, unknown>) => JSON.stringify(o);
	fs.writeFileSync(
		file,
		[
			ev({
				event: "child_start",
				sid: "a",
				child_id: 0,
				child_class: "hook",
				hook_name: "pre-commit",
			}),
			ev({
				event: "child_start",
				sid: "a/b",
				child_id: 0,
				child_class: "hook",
				hook_name: "post-checkout",
			}),
			ev({ event: "child_exit", sid: "a/b", child_id: 0, t_rel: 0.5, code: 0 }),
			ev({
				event: "child_start",
				sid: "a",
				child_id: 1,
				child_class: "?",
				argv: ["x"],
			}),
			ev({ event: "child_exit", sid: "a", child_id: 1, t_rel: 0.1, code: 0 }),
			ev({ event: "child_exit", sid: "a", child_id: 0, t_rel: 1.234, code: 1 }),
			"not json",
			ev({
				event: "child_start",
				sid: "c",
				child_id: 0,
				child_class: "hook",
				hook_name: "pre-commit",
			}),
			ev({ event: "child_exit", sid: "c", child_id: 0, t_rel: 0.766, code: 0 }),
			"",
		].join("\n"),
	);

	const ran = readTracedHooks(file);

	expect(ran).toEqual([
		{ hook: "pre-commit", ms: 1234, code: 1 },
		{ hook: "pre-commit", ms: 766, code: 0 },
	]);
	expect(hookMs(ran, (h) => h === "pre-commit")).toBe(2000);
	expect(hookMs(ran, (h) => h !== "commit-msg")).toBe(2000);
	expect(hookMs(ran, (h) => h === "commit-msg")).toBeNull();
	expect(readTracedHooks(path.join(tmpDir(), "none"))).toEqual([]);
});
