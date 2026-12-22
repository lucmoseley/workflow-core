// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	armedBy,
	fixture,
	gateId,
	hook,
	SCRIPT,
} from "./lib/precommit-dispatch-testkit.ts";
import { REGENERATED_FILES } from "./lib/regenerated-files.js";

describe("the hook's dispatcher line", () => {
	it("passes a commit staging a test file beside a stale read-edges manifest, loading no generator of a file the lander regenerates (#6226)", () => {
		const r = hook({
			"a.test.ts": 'it("reads", () => readFileSync("docs/a.md"));\n',
			"docs/a.md": "x\n",
			"docs/test-read-edges.json": '{ "edges": {} }\n',
		});
		expect(r.code).toBe(0);
		const generators = [...REGENERATED_FILES.values()].map((f) =>
			gateId(f.generator),
		);
		expect(generators.length).toBeGreaterThan(0);
		expect(r.loaded.filter((id) => generators.includes(id))).toEqual([]);
	});

	it("arms the rule-fragments row on a source its generator scans", () => {
		const source = "docs/agents/issue-tracker.md";
		const r = hook({ [source]: "x\n" });
		expect(r.code).toBe(0);
		expect(r.loaded).toContain("generate-rule-fragments");
		expect(armedBy(source, ["every", "merge", "batch", "none"])).not.toContain(
			"generate-rule-fragments",
		);
	});

	it.each([
		["--gates=merge", ["every", "merge"]],
		["--gates=batch", ["every", "batch"]],
	])("passes %s through, running that lander set", (arg, sets) => {
		const r = hook(SCRIPT, { args: [arg] });
		expect(r.code).toBe(0);
		expect(r.loaded).toEqual(armedBy("scripts/a.js", sets));
	});

	it("refuses a --gates value naming no gate set with its usage, running no row (#8106)", () => {
		const r = hook(SCRIPT, { args: ["--gates=bogus"] });
		expect(r.code).toBe(2);
		expect(r.loaded).toEqual([]);
		expect(r.err).toContain("--gates names no gate set");
		expect(r.err).toContain("[--gates=commit|range|all|merge|batch|tested]");
	});

	it("refuses the commit where the dispatcher cannot start", () => {
		const empty = path.join(fixture({}).root, "no-plugin");
		fs.mkdirSync(empty);
		const r = hook(SCRIPT, { pluginRoot: empty });
		expect(r.code).not.toBe(0);
		expect(r.err).toContain("precommit-dispatch.js");
	});
});
