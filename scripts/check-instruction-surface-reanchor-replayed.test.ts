// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
	startFrom,
	TRIED_PAYLOADS,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

const headSha = () => git("rev-parse", "HEAD").trim();

describe("re-anchoring a row whose payloads replay unchanged since its anchor (#7775)", () => {
	const { libCoreRepo } = gitRepoFixture();

	it("re-anchors a row a lib change left printing the same, with the new digest, anchor commit and a replay source", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		const was = readLibCoreRow();
		labelTakes(SAME_TRIED_OUTPUT);
		commit("restructure the lib, same output");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toContain(`Re-anchored at ${headSha().slice(0, 9)}`);
		const now = readLibCoreRow();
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
		anchorPayloads(TRIED_PAYLOADS);
		const live = JSON.parse(fs.readFileSync(path.join(dir, BASELINE), "utf8"));
		live.guards[LIB_CORE].source = "#1716; replay @abc123456";
		write(BASELINE, JSON.stringify(live, null, "\t"));
		labelTakes(SAME_TRIED_OUTPUT);
		commit("restructure the lib, same output");
		expect(run("--reanchor-replayed").status).toBe(0);
		expect(readLibCoreRow().source).toBe(
			`#1716; replay @${headSha().slice(0, 9)}`,
		);
	});

	it("compares a row already stale before the tip against its anchor commit, not the tip's parent", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
		labelTakes(NEW_TRIED_OUTPUT);
		commit("reword the lib");
		labelTakes(`[${JSON.stringify("Say what you tried, ")}, word].join("")`);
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
		anchorPayloads(TRIED_PAYLOADS);
		const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
		labelTakes(NEW_TRIED_OUTPUT);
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
		labelTakes(SAME_TRIED_OUTPUT);
		commit("restructure the lib, same output");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(
			/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js .*it carries no payloads to replay/,
		);
		expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
	});

	it("leaves a row whose payload cannot be read expired, naming the fault", () => {
		startFrom(libCoreRepo);
		anchorPayloads([{ name: "word", stdin: "" }]);
		labelTakes(SAME_TRIED_OUTPUT);
		commit("restructure the lib, same output");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(
			/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js .*a payload of its cannot be read \(.*payload 1 \(word\) has no argv of strings/,
		);
	});
});
