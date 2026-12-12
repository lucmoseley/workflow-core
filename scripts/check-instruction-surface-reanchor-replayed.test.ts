// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
const headSha = () => git("rev-parse", "HEAD").trim();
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

describe("re-anchoring a row whose payloads replay unchanged since its anchor (#7775)", () => {
	const { libCoreRepo } = gitRepoFixture();

	it("re-anchors a row a lib change left printing the same, with the new digest, anchor commit and a replay source", () => {
		startFrom(libCoreRepo);
		anchorPayloads(tried);
		const was = readRow();
		labelled(SAME_OUTPUT);
		commit("restructure the lib, same output");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toContain(`Re-anchored at ${headSha().slice(0, 9)}`);
		const now = readRow();
		expect(now.digest).not.toBe(was.digest);
		expect(now.anchoredAt).toBe(headSha());
		expect(now.source).toBe(`replay @${headSha().slice(0, 9)}`);
		expect([now.verdict, now.selfSufficient]).toEqual([
			was.verdict,
			was.selfSufficient,
		]);
		expect(run().out).not.toMatch(/GUARD-CHANGED/);
	});

	it("replaces a row's earlier replay mark, keeping the rest of its source", () => {
		startFrom(libCoreRepo);
		anchorPayloads(tried);
		const live = JSON.parse(fs.readFileSync(path.join(dir, BASELINE), "utf8"));
		live.guards[LIB_CORE].source = "#1716; replay @abc123456";
		write(BASELINE, JSON.stringify(live, null, "\t"));
		labelled(SAME_OUTPUT);
		commit("restructure the lib, same output");
		expect(run("--reanchor-replayed").status).toBe(0);
		expect(readRow().source).toBe(`#1716; replay @${headSha().slice(0, 9)}`);
	});

	it("compares a row already stale before the tip against its anchor commit, not the tip's parent", () => {
		startFrom(libCoreRepo);
		anchorPayloads(tried);
		const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
		labelled(NEW_OUTPUT);
		commit("reword the lib");
		labelled(`[${JSON.stringify("Say what you tried, ")}, word].join("")`);
		commit("restructure the reworded lib, same output as its parent");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(
			/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js has changed since it was measured .*: census payload tried prints differently at [0-9a-f]{9} than at its anchor/,
		);
		expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
		const touched = run("--touched-by", "HEAD");
		expect(touched.out).toMatch(
			/Its census payload tried prints differently at HEAD than at its anchor [0-9a-f]{9}, so the lander will not re-anchor it\./,
		);
		expect(touched.out).not.toContain("No re-measure is owed");
	});

	it("leaves a row whose payload output moved expired, naming the hand re-measure", () => {
		startFrom(libCoreRepo);
		anchorPayloads(tried);
		const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
		labelled(NEW_OUTPUT);
		commit("reword the lib");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/issue-create-label/);
		expect(r.out).toContain("prints differently");
		expect(r.out).toContain("Re-measure a guard: feed it a triggering payload");
		expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
	});

	it("leaves a row with no payloads expired", () => {
		startFrom(libCoreRepo);
		anchorPayloads(undefined);
		const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
		labelled(SAME_OUTPUT);
		commit("restructure the lib, same output");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(
			/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js .*it carries no payloads to replay/,
		);
		expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
	});
});
