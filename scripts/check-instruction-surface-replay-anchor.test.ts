// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readCensusExpiry } from "./lib/census-digest.js";
import {
	anchorPayloads,
	BASELINE,
	buildPrinting,
	commit,
	dir,
	git,
	gitRepoFixture,
	LIB_CORE,
	run,
	startFrom,
	TAKES_LABEL,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

const readRow = () =>
	JSON.parse(fs.readFileSync(path.join(dir, BASELINE), "utf8")).guards[
		LIB_CORE
	];
const tried = [
	{
		name: "tried",
		...buildPrinting(`require("./${TAKES_LABEL}").TRIED_WAY`),
	},
];
const labelled = (expr: string) =>
	write(
		TAKES_LABEL,
		`const { word } = require("./words.json");\nmodule.exports = { TRIED_WAY: ${expr} };\n`,
	);
const SAME_OUTPUT = '["List what you tried, ", word].join("")';
const NEW_OUTPUT = '"Say what you tried, " + word';

describe("a census row anchored at a commit, before the lander re-anchors it (#7775)", () => {
	const { libCoreRepo } = gitRepoFixture();

	it("records the commit --rebaseline anchored each row at", () => {
		startFrom(libCoreRepo);
		anchorPayloads(tried);
		expect(readRow().anchoredAt).toBe(git("rev-parse", "HEAD^").trim());
	});

	it("refuses while the anchors file differs from HEAD's", () => {
		startFrom(libCoreRepo);
		anchorPayloads(tried);
		write(BASELINE, `${fs.readFileSync(path.join(dir, BASELINE), "utf8")} `);
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(2);
		expect(r.out).toContain(`${BASELINE} differs from HEAD's`);
	});

	it("tells --touched-by that a digest-moved row replaying unchanged owes no re-measure", () => {
		startFrom(libCoreRepo);
		anchorPayloads(tried);
		labelled(SAME_OUTPUT);
		commit("restructure the lib, same output");
		const r = run("--touched-by", "HEAD");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/^OK: HEAD left no census row owing a re-measure/m);
		expect(r.out).toContain("No re-measure is owed.");
		expect(r.out).not.toMatch(/GUARD-CHANGED/);
	});

	it("lets a ticket close past a row its commit moved when the payloads replay unchanged since its anchor", () => {
		startFrom(libCoreRepo);
		anchorPayloads(tried);
		labelled(SAME_OUTPUT);
		commit("restructure the lib, same output (#42)");
		expect(readCensusExpiry(dir, 42, { since: "2000-01-01" }).rows).toEqual([]);
	});

	it("still refuses a ticket's close past a row whose payload output its commit moved", () => {
		startFrom(libCoreRepo);
		anchorPayloads(tried);
		labelled(NEW_OUTPUT);
		commit("reword the lib (#42)");
		expect(readCensusExpiry(dir, 42, { since: "2000-01-01" }).rows).toEqual([
			{ rel: LIB_CORE, kind: "unanchored" },
		]);
	});
});
