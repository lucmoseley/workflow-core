// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchoredRepos,
	buildCoreSaying,
	expectOwed,
	RULE,
	SAID,
} from "./lib/check-instruction-surface-own-testkit.ts";
import {
	BASELINE,
	commit,
	dir,
	editAnchors,
	git,
	LIB_CORE,
	labelTakes,
	NEW_TRIED_OUTPUT,
	readLibCoreRow,
	run,
	startFrom,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

const headSha = () => git("rev-parse", "HEAD").trim();
const anchorsText = () => fs.readFileSync(path.join(dir, BASELINE), "utf8");

const OWN_MOVED =
	/Its census payload own prints differently at HEAD than at its anchor [0-9a-f]{9}, with its own code or a rule file it prints: own still exit 0, stdout, its wording moved, so the lander will not re-anchor it\./;

const expectLeftByLander = () => {
	const before = anchorsText();
	const r = run("--reanchor-replayed");
	expect(r.status).toBe(0);
	expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/);
	expect(r.out).toContain(
		", its own code or a rule file it prints moved with them",
	);
	expect(anchorsText()).toBe(before);
};

describe("--touched-by on a row whose own code or rule file moved (#8179)", () => {
	const { ownRepo, triedRepo } = anchoredRepos();

	it("reads an edit to the guard's own code that rewords its output as own-moved, owed", () => {
		startFrom(ownRepo);
		write(LIB_CORE, buildCoreSaying(`"Now: " + ${SAID}`));
		commit("reword the guard's own code");
		expect(expectOwed().out).toMatch(OWN_MOVED);
		expectLeftByLander();
	});

	it("reads an edit to a rule file the guard prints that rewords its output as own-moved, owed", () => {
		startFrom(ownRepo);
		write(RULE, "Rule one, reworded.\n");
		commit("reword the rule");
		const r = expectOwed();
		expect(r.out).toMatch(OWN_MOVED);
		expectLeftByLander();
	});

	it("reads an edit to the guard's own code that prints the same as unchanged, which the lander re-anchors and nobody owes", () => {
		startFrom(ownRepo);
		const was = readLibCoreRow();
		write(LIB_CORE, buildCoreSaying(`[${SAID}].join("")`));
		commit("restructure the guard's own code, same output");
		const r = run("--touched-by", "HEAD");
		expect(r.status).toBe(0);
		expect(r.out).toContain(`${LIB_CORE} (anchored ${was.digest}, now `);
		expect(r.out).toMatch(
			/its payloads print the same at HEAD as at its anchor [0-9a-f]{9}\. No re-measure is owed\./,
		);
		expect(r.out).toContain(
			"HEAD left no census row owing a re-measure: 1 replay unchanged and 0 reworded, for the lander to re-anchor.",
		);
		expect(r.out).not.toMatch(/GUARD-CHANGED/);
		expect(r.out).not.toContain("re-measure it:");

		const landed = run("--reanchor-replayed");
		expect(landed.status).toBe(0);
		expect(landed.out).toContain(`Re-anchored at ${headSha().slice(0, 9)}`);
		const now = readLibCoreRow();
		expect(now.anchoredAt).toBe(headSha());
		expect(now.source).toBe(`replay @${headSha().slice(0, 9)}`);
		expect(now.ownDigest).not.toBe(was.ownDigest);
		expect(now.verdict).toBe(was.verdict);
		expect(run().out).not.toMatch(/GUARD-CHANGED/);
	});

	it("reads a row with no own digest whose payload a library only reworded as own-moved, owed", () => {
		startFrom(triedRepo);
		editAnchors((live) => {
			delete live.guards[LIB_CORE].ownDigest;
		});
		commit("drop the own digest");
		labelTakes(NEW_TRIED_OUTPUT);
		commit("reword the lib");
		const r = expectOwed();
		expect(r.out).toMatch(
			/Its census payload tried prints differently at HEAD than at its anchor [0-9a-f]{9}, with its own code or a rule file it prints: tried still exit 0, stdout, its wording moved, so the lander will not re-anchor it\./,
		);
		expectLeftByLander();
		expect(readLibCoreRow().ownDigest).toBeUndefined();
	});
});
