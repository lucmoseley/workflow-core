// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readCensusExpiry } from "./lib/census-close.js";
import {
	anchorPayloads,
	BASELINE,
	commit,
	dir,
	git,
	gitRepoFixture,
	LIB_CORE,
	labelTakes,
	NEW_TRIED_OUTPUT,
	readLibCoreRow,
	run,
	SAME_TRIED_OUTPUT,
	SILENT_TRIED_OUTPUT,
	startFrom,
	TRIED_PAYLOADS,
	WORDS,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

const {
	CeilingPassed,
	NO_CEILING,
}: typeof import("./lib/git-ceiling.js") = require("./lib/git-ceiling.js");
const buildReplayOnlyCeiling = () => ({
	msLeft: () => Number.POSITIVE_INFINITY,
	git: (args: string[], opts: object, what: string) => {
		if (what === "git clone --shared")
			throw new CeilingPassed("the replay passed its ceiling");
		return NO_CEILING.git(args, opts, what);
	},
});

describe("a census row anchored at a commit, before the lander re-anchors it (#7775)", () => {
	const { libCoreRepo } = gitRepoFixture();

	it("records the commit --rebaseline anchored each row at", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		expect(readLibCoreRow().anchoredAt).toBe(git("rev-parse", "HEAD^").trim());
	});

	it("refuses while the anchors file differs from HEAD's", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		write(BASELINE, `${fs.readFileSync(path.join(dir, BASELINE), "utf8")} `);
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(2);
		expect(r.out).toContain(`${BASELINE} differs from HEAD's`);
	});

	it("tells --touched-by that a digest-moved row replaying unchanged owes no re-measure", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		labelTakes(SAME_TRIED_OUTPUT);
		commit("restructure the lib, same output");
		const r = run("--touched-by", "HEAD");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/^OK: HEAD left no census row owing a re-measure/m);
		expect(r.out).toContain("No re-measure is owed.");
		expect(r.out).not.toMatch(/GUARD-CHANGED/);
	});

	it("lets a ticket close past a row its commit moved when the payloads replay unchanged since its anchor", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		labelTakes(SAME_TRIED_OUTPUT);
		commit("restructure the lib, same output (#42)");
		expect(readCensusExpiry(dir, 42, { since: "2000-01-01" }).rows).toEqual([]);
	});

	it("still refuses a ticket's close past a row whose payload outcome its commit moved", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		labelTakes(SILENT_TRIED_OUTPUT);
		commit("silence the lib (#42)");
		expect(
			readCensusExpiry(dir, 42, { since: "2000-01-01" }).rows,
		).toMatchObject([
			{ rel: LIB_CORE, kind: "unanchored", class: { why: "outcome-moved" } },
		]);
	});

	it("lets a ticket close past a row whose commit moved only its payload wording, owing it to the lander", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		labelTakes(NEW_TRIED_OUTPUT);
		commit("reword the lib (#42)");
		const expiry = readCensusExpiry(dir, 42, { since: "2000-01-01" });
		expect(expiry.rows).toEqual([]);
		expect(expiry.reworded).toMatchObject([{ rows: [LIB_CORE] }]);
	});

	it("tells a reached row with payloads but no anchor commit to re-anchor, not to gain payloads", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		const live = JSON.parse(fs.readFileSync(path.join(dir, BASELINE), "utf8"));
		delete live.guards[LIB_CORE].anchoredAt;
		write(BASELINE, JSON.stringify(live, null, "\t"));
		commit("drop the anchor commit");
		write(WORDS, '{ "word": "two" }\n');
		commit("change the data");
		const r = run("--touched-by", "HEAD");
		expect(r.status).toBe(0);
		expect(r.out).toContain(`GUARD-OUTPUT-UNCHECKED  ${LIB_CORE}`);
		expect(r.out).toContain(
			`re-anchor that row alone with  node scripts/check-instruction-surface.js --rebaseline --only ${LIB_CORE}  and commit`,
		);
		expect(r.out).not.toContain(`Give ${LIB_CORE} payloads`);
	});

	it("refuses a ticket's close when the replay passes the close's ceiling", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		labelTakes(SAME_TRIED_OUTPUT);
		commit("restructure the lib, same output (#42)");
		expect(
			readCensusExpiry(dir, 42, {
				since: "2000-01-01",
				ceiling: buildReplayOnlyCeiling(),
			}).rows,
		).toEqual([{ rel: LIB_CORE, kind: "unanchored" }]);
	});
});
