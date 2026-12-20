// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchorPayloads,
	BASELINE,
	commit,
	dir,
	editAnchors,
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

	it("re-anchors a row whose verdict is over the cap (#8297)", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		editAnchors((live) => {
			live.guards[LIB_CORE] = {
				...live.guards[LIB_CORE],
				verdict: "x".repeat(8001),
			};
		});
		labelTakes(SAME_TRIED_OUTPUT);
		commit("restructure the lib, same output");
		expect(run("--reanchor-replayed").status).toBe(0);
		expect(readLibCoreRow().anchoredAt).toBe(headSha());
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
		labelTakes(SILENT_TRIED_OUTPUT);
		commit("silence the lib");
		labelTakes('[""].join("")');
		commit("restructure the silenced lib, same output as its parent");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(
			/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js has changed since it was measured .*: census payload tried prints differently at [0-9a-f]{9} than at its anchor [0-9a-f]{9}: tried from exit 0, stdout to exit 0, no stdout/,
		);
		expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
		const touched = run("--touched-by", "HEAD");
		expect(touched.out).toContain("already owed a re-measure before it");
		expect(touched.out).not.toContain("No re-measure is owed");
	});

	it("re-anchors a row whose payload only reworded, marking it reworded beside its replay mark and keeping its verdict (#8179)", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		editAnchors((live) => {
			live.guards[LIB_CORE].source =
				"#1716; replay @abc123456; reworded @def123456";
		});
		commit("mark the row");
		const was = readLibCoreRow();
		labelTakes(NEW_TRIED_OUTPUT);
		commit("reword the lib");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`Re-anchored at ${headSha().slice(0, 9)} and marked reworded`,
		);
		const now = readLibCoreRow();
		expect(now.anchoredAt).toBe(headSha());
		expect(now.ownDigest).toBe(was.ownDigest);
		expect(now.source).toBe(
			`#1716; replay @abc123456; reworded @${headSha().slice(0, 9)}`,
		);
		expect([now.verdict, now.selfSufficient]).toEqual([
			was.verdict,
			was.selfSufficient,
		]);
		expect(run("--rebaseline", "--only", LIB_CORE, "--no-claim").status).toBe(
			0,
		);
		expect(readLibCoreRow().source).toBe("#1716");
	});

	it("writes the own digest of a fresh row that lacks one (#8179)", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		const own = readLibCoreRow().ownDigest;
		expect(own).toMatch(/^[0-9a-f]+$/);
		editAnchors((live) => {
			delete live.guards[LIB_CORE].ownDigest;
		});
		commit("drop the own digest");
		const r = run("--reanchor-replayed");
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`Own digest written for 1 fresh row(s) that lacked one: ${LIB_CORE}.`,
		);
		expect(readLibCoreRow().ownDigest).toBe(own);
	});

	it("leaves a row whose payload outcome moved expired, naming the hand re-measure", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
		labelTakes(SILENT_TRIED_OUTPUT);
		commit("silence the lib");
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
