// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { newFaultItems, newFaults } from "./fault-diff.js";
import { runInProcess } from "./run-in-process.js";

interface Finding {
	severity: string;
	tag: string;
	file: string;
	message: string;
}

interface Over {
	tag: string;
	surface: string;
	total: number;
	message: string;
}

const finding = (i: unknown): Finding => {
	if (
		typeof i === "object" &&
		i !== null &&
		"severity" in i &&
		typeof i.severity === "string" &&
		"tag" in i &&
		typeof i.tag === "string" &&
		"file" in i &&
		typeof i.file === "string" &&
		"message" in i &&
		typeof i.message === "string"
	)
		return {
			severity: i.severity,
			tag: i.tag,
			file: i.file,
			message: i.message,
		};
	throw new Error(`not a finding: ${JSON.stringify(i)}`);
};

const reading = (i: unknown): Over => {
	if (
		typeof i === "object" &&
		i !== null &&
		"tag" in i &&
		typeof i.tag === "string" &&
		"surface" in i &&
		typeof i.surface === "string" &&
		"total" in i &&
		typeof i.total === "number" &&
		"message" in i &&
		typeof i.message === "string"
	)
		return {
			tag: i.tag,
			surface: i.surface,
			total: i.total,
			message: i.message,
		};
	throw new Error(`not an over-cap reading: ${JSON.stringify(i)}`);
};

const findingsOnly = {
	keys: (k: string) => k === "findings",
	identity: (i: unknown) => {
		const f = finding(i);
		return JSON.stringify([f.severity, f.tag, f.file]);
	},
	gating: (i: unknown) => finding(i).severity === "FAIL",
	label: (i: unknown) => finding(i).message,
};

const buildFinding = (over: Record<string, unknown> = {}) => ({
	severity: "FAIL",
	tag: "T",
	file: "a.ts",
	message: "a.ts is broken",
	...over,
});

describe("newFaults", () => {
	it("compares only the keys the profile names", () => {
		const staged = {
			findings: [buildFinding()],
			other: [buildFinding({ file: "b.ts" })],
		};

		expect(
			newFaults(staged, { findings: [buildFinding()] }, findingsOnly),
		).toEqual([]);
	});

	it("names a fault the baseline does not carry, through the profile's label", () => {
		const staged = {
			findings: [buildFinding(), buildFinding({ file: "b.ts" })],
		};

		expect(
			newFaults(staged, { findings: [buildFinding()] }, findingsOnly),
		).toEqual(["findings: a.ts is broken"]);
	});

	it("ignores the fields identity leaves out", () => {
		const staged = {
			findings: [buildFinding({ message: "anchored 7c36 now b751" })],
		};
		const baseline = {
			findings: [buildFinding({ message: "anchored b751 now 0000" })],
		};

		expect(newFaults(staged, baseline, findingsOnly)).toEqual([]);
	});

	it("never gates on a non-gating item, however new it is", () => {
		const staged = {
			findings: [buildFinding({ severity: "WARN", file: "new.ts" })],
		};

		expect(newFaults(staged, { findings: [] }, findingsOnly)).toEqual([]);
	});

	it("never compares an indexOnly item, gating or not, which the baseline side never computes", () => {
		const staged = {
			findings: [buildFinding({ tag: "LOOKUP" }), buildFinding()],
		};
		const profile = {
			...findingsOnly,
			indexOnly: (i: unknown) => finding(i).tag === "LOOKUP",
		};

		expect(newFaults(staged, { findings: [] }, profile)).toEqual([
			"findings: a.ts is broken",
		]);
	});

	it("reads the baseline on the same terms, so a WARN cannot excuse a FAIL", () => {
		const staged = { findings: [buildFinding()] };
		const baseline = { findings: [buildFinding({ severity: "WARN" })] };

		expect(newFaults(staged, baseline, findingsOnly)).toEqual([
			"findings: a.ts is broken",
		]);
	});

	it("refuses the added fault of a commit that also repaired an inherited one", () => {
		const staged = { findings: [buildFinding({ file: "b.ts", message: "b" })] };
		const baseline = { findings: [buildFinding()] };

		expect(newFaults(staged, baseline, findingsOnly)).toEqual(["findings: b"]);
	});

	it("gates every item when the profile names no `gating`", () => {
		const staged = { findings: [buildFinding({ severity: "WARN" })] };

		expect(
			newFaults(
				staged,
				{ findings: [] },
				{
					keys: findingsOnly.keys,
					identity: findingsOnly.identity,
				},
			),
		).toEqual([
			`findings: ${JSON.stringify(buildFinding({ severity: "WARN" }))}`,
		]);
	});

	it("treats a key absent from the baseline as carrying nothing", () => {
		expect(newFaults({ findings: [buildFinding()] }, {}, findingsOnly)).toEqual(
			["findings: a.ts is broken"],
		);
	});

	it("skips a key whose staged value is not an array", () => {
		expect(newFaults({ findings: 3 }, {}, findingsOnly)).toEqual([]);
	});

	it("prints a string item as itself and an object as JSON, by default", () => {
		const unlabelled = {
			keys: findingsOnly.keys,
			identity: (i: unknown) => JSON.stringify(i),
		};
		expect(newFaults({ findings: ["a.md", { a: 1 }] }, {}, unlabelled)).toEqual(
			["findings: a.md", 'findings: {"a":1}'],
		);
	});
});

describe("family and worse, for a fault that carries a measurement", () => {
	const capped = {
		keys: (k: string) => k === "findings",
		identity: (i: unknown) => {
			const o = reading(i);
			return JSON.stringify([o.tag, o.surface, o.total]);
		},
		family: (i: unknown) => {
			const o = reading(i);
			return JSON.stringify([o.tag, o.surface]);
		},
		worse: (a: unknown, b: unknown) => reading(a).total > reading(b).total,
		label: (i: unknown) => reading(i).message,
	};
	const buildOver = (total: number) => ({
		severity: "WARN",
		tag: "OVER-POOL",
		surface: "pool",
		total,
		message: `pool is ${total} B`,
	});

	it("calls a reading that GREW a new fault", () => {
		expect(
			newFaults(
				{ findings: [buildOver(600)] },
				{ findings: [buildOver(500)] },
				capped,
			),
		).toEqual(["findings: pool is 600 B"]);
	});

	it("calls an unchanged reading inherited", () => {
		expect(
			newFaults(
				{ findings: [buildOver(500)] },
				{ findings: [buildOver(500)] },
				capped,
			),
		).toEqual([]);
	});

	it("calls a reading that SHED bytes inherited, though it is still over cap", () => {
		expect(
			newFaults(
				{ findings: [buildOver(400)] },
				{ findings: [buildOver(500)] },
				capped,
			),
		).toEqual([]);
	});

	it("calls a surface the baseline never breached a new fault", () => {
		expect(
			newFaults({ findings: [buildOver(600)] }, { findings: [] }, capped),
		).toEqual(["findings: pool is 600 B"]);
	});

	it("compares each surface only against its own family", () => {
		const inj = {
			...buildOver(10),
			tag: "OVER-INJECTION",
			surface: "injection",
		};
		expect(
			newFaults(
				{ findings: [buildOver(400), inj] },
				{ findings: [buildOver(500)] },
				capped,
			),
		).toEqual(["findings: pool is 10 B"]);
	});

	it("falls back to identity when a profile sets neither", () => {
		const plain = { keys: capped.keys, identity: capped.identity };
		expect(
			newFaults(
				{ findings: [buildOver(400)] },
				{ findings: [buildOver(500)] },
				plain,
			),
		).toEqual([`findings: ${JSON.stringify(buildOver(400))}`]);
	});

	it("refuses a profile that sets `worse` without `family`", () => {
		const lame = {
			keys: capped.keys,
			identity: capped.identity,
			worse: capped.worse,
		};
		expect(() =>
			newFaults(
				{ findings: [buildOver(400)] },
				{ findings: [buildOver(500)] },
				lame,
			),
		).toThrow(/must set `family` too/);
	});
});

describe("newFaultItems, the item behind the line", () => {
	const capped = {
		keys: (k: string) => k === "findings",
		identity: (i: unknown) => {
			const o = reading(i);
			return JSON.stringify([o.tag, o.surface, o.total]);
		},
		label: (i: unknown) => reading(i).message,
		measure: (
			_i: unknown,
			_k: string,
			envelope: Record<string, unknown>,
		): number | undefined =>
			typeof envelope.total === "number" ? envelope.total : undefined,
		unit: "B",
	};
	const buildOver = (total: number) => ({
		severity: "WARN",
		tag: "OVER-POOL",
		surface: "pool",
		total,
		message: `pool is ${total} B`,
	});

	it("carries the envelope key, the item itself and the line", () => {
		expect(
			newFaultItems({ findings: [buildOver(600)] }, { findings: [] }, capped),
		).toEqual([
			{
				key: "findings",
				item: buildOver(600),
				line: "findings: pool is 600 B",
			},
		]);
	});

	it("agrees line for line with newFaults, which projects it", () => {
		const staged = { findings: [buildOver(600), buildOver(700)] };
		expect(newFaults(staged, {}, capped)).toEqual(
			newFaultItems(staged, {}, capped).map((f: { line: string }) => f.line),
		);
	});

	it("refuses a profile that sets `measure` without `unit`", () => {
		const { unit: _unit, ...bare } = capped;
		expect(() =>
			newFaultItems({ findings: [buildOver(600)] }, {}, bare),
		).toThrow(/must set `unit` too/);
	});
});

describe("runCli, a crash mid-list", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const d of dirs.splice(0))
			fs.rmSync(d, { recursive: true, force: true });
	});

	it("turns a crash mid-list into exit 2, the caller's could-not-answer code, saying the list is unfinished and naming the error", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fault-diff-crash-"));
		dirs.push(dir);
		const staged = path.join(dir, "staged.json");
		const baseline = path.join(dir, "baseline.json");
		fs.writeFileSync(staged, JSON.stringify({ findings: ["docs/a.md dead"] }));
		fs.writeFileSync(baseline, JSON.stringify({ findings: [] }));
		const script = path.join(dir, "cmp.js");
		const seam = JSON.stringify(path.join(__dirname, "fault-diff.js"));
		fs.writeFileSync(
			script,
			`const fs = require("node:fs");
const inner = fs.writeSync;
let stderrFailed = false;
fs.writeSync = (fd, data, ...rest) => {
	if (fd === 1) {
		inner(1, String(data).slice(0, 16));
		throw new Error("stdout went away mid-list");
	}
	if (fd === 2 && !stderrFailed) {
		stderrFailed = true;
		throw new Error("stderr went away too");
	}
	return inner(fd, data, ...rest);
};
require(${seam}).runCli("demo", ${JSON.stringify(staged)}, ${JSON.stringify(baseline)}, {
	keys: (k) => k === "findings",
	identity: (i) => i,
});
`,
		);
		const r = runInProcess(script, []);

		expect(r.status).toBe(2);
		expect(r.stdout).toBe("findings: docs/a");
		expect(r.stderr).toContain(
			"demo: crashed before it finished the fault list",
		);
		expect(r.stderr).toContain("stderr went away too");
	});
});

describe("runCli, a short write of the fault list", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const d of dirs.splice(0))
			fs.rmSync(d, { recursive: true, force: true });
	});

	const listWrittenShort = (accepted: number) => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fault-diff-short-"));
		dirs.push(dir);
		const staged = path.join(dir, "staged.json");
		const baseline = path.join(dir, "baseline.json");
		fs.writeFileSync(
			staged,
			JSON.stringify({ findings: ["docs/a.md dead", "docs/b.md dead"] }),
		);
		fs.writeFileSync(baseline, JSON.stringify({ findings: [] }));
		const script = path.join(dir, "cmp.js");
		const seam = JSON.stringify(path.join(__dirname, "fault-diff.js"));
		fs.writeFileSync(
			script,
			`const fs = require("node:fs");
const inner = fs.writeSync;
const accepted = ${accepted};
fs.writeSync = (fd, data, offset = 0, ...rest) => {
	if (fd !== 1 || accepted < 0) return inner(fd, data, offset, ...rest);
	const cut = Buffer.from(data).subarray(offset, offset + accepted);
	inner(1, cut);
	return cut.length;
};
require(${seam}).runCli("demo", ${JSON.stringify(staged)}, ${JSON.stringify(baseline)}, {
	keys: (k) => k === "findings",
	identity: (i) => i,
});
`,
		);
		return runInProcess(script, []);
	};

	it("finishes a short write, so the whole list goes out on exit 1 (mantahostels#2329)", () => {
		const r = listWrittenShort(6);

		expect(r.status).toBe(1);
		expect(r.stdout).toBe(
			"findings: docs/a.md dead\nfindings: docs/b.md dead\n",
		);
	});

	it("leaves a whole write on exit 1, the list intact", () => {
		const r = listWrittenShort(-1);

		expect(r.status).toBe(1);
		expect(r.stdout).toContain("findings: docs/a.md dead");
		expect(r.stdout).toContain("findings: docs/b.md dead");
	});
});
