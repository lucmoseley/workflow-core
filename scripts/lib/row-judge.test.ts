// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildJudge } from "./row-judge.js";

let tmp = "";
beforeEach(() => {
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "row-judge-")));
});
afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

const line = (...rows: object[]) =>
	JSON.stringify({ format: 18, at: "x", sha: "y", tree: null, files: rows });

function fakeReader() {
	const lib = path.join(tmp, "reader", "scripts", "lib");
	fs.mkdirSync(lib, { recursive: true });
	fs.writeFileSync(
		path.join(lib, "read-audit.js"),
		`const fs = require("node:fs"), path = require("node:path");
module.exports.readAudits = (dir) => new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(dir, "audits.json"), "utf8"))));`,
	);
	fs.writeFileSync(
		path.join(lib, "pass-store.js"),
		`const fs = require("node:fs"), path = require("node:path");
module.exports.record = (run, { storeRoot, err }) => {
	for (const [rel, lines] of Object.entries(run.shards)) {
		fs.mkdirSync(path.dirname(path.join(storeRoot, rel)), { recursive: true });
		fs.appendFileSync(path.join(storeRoot, rel), lines.map((l) => l + "\\n").join(""));
	}
	err.write("recorded " + run.sha + "\\n");
};`,
	);
	return lib;
}

function keptBatch(
	name: string,
	audits: object,
	shards: Record<string, string[]>,
) {
	const dir = path.join(tmp, name);
	fs.mkdirSync(dir);
	fs.writeFileSync(path.join(dir, "audits.json"), JSON.stringify(audits));
	return {
		dir,
		run: {
			sha: name,
			at: "x",
			tree: null,
			root: tmp,
			files: [],
			shared: [],
			clean: true,
			steadiness: null,
			shards,
			keptMark: null,
		},
	};
}

describe("buildJudge", () => {
	it("caches a file whose shard holds a keyed pass, anywhere in the store, and no fail, voiding row or bad line", () => {
		const judge = buildJudge(fakeReader());
		judge.add(
			keptBatch(
				"one",
				{},
				{
					"a.jsonl": [line({ file: "a", outcome: "pass", inputs: {} })],
					"b.jsonl": [
						line({ file: "b", outcome: "fail", voiding: true, inputs: {} }),
					],
					"c.jsonl": [
						"{not json",
						"",
						line({ file: "c", outcome: "fail", inputs: {} }),
					],
					"e.jsonl": [
						line({ file: "e", outcome: "pass", voiding: true }),
						line({ file: "e", outcome: "pass", inputs: {} }),
					],
					"f.jsonl": [JSON.stringify({ format: 18, files: "none" })],
					"other/layout/g.jsonl": [line({ file: "g", outcome: "pass" })],
				},
			),
		);
		expect([...judge.read().rows].sort()).toEqual(["a", "e", "g"]);
		judge.dispose();
	});

	it("records every kept batch through the reader's pass store, off its audit's reads", () => {
		const judge = buildJudge(fakeReader());
		judge.add(
			keptBatch(
				"one",
				{ a: { reads: {} }, b: { doubt: "a child left no log" } },
				{ "a.jsonl": [line({ file: "a", outcome: "pass" })] },
			),
		);
		judge.add(
			keptBatch(
				"two",
				{ c: { reads: {} } },
				{ "c.jsonl": [line({ file: "c", outcome: "pass" })] },
			),
		);
		const got = judge.read();
		expect([...got.rows].sort()).toEqual(["a", "c"]);
		expect([...got.audited].sort()).toEqual(["a", "b", "c"]);
		expect(Object.fromEntries(got.doubts)).toEqual({
			b: "a child left no log",
		});
		expect(got.said).toEqual(["recorded one\n", "recorded two\n"]);
		judge.dispose();
	});
});
