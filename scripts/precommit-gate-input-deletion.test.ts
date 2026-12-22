// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	DIGEST,
	ESCAPE,
	fixture,
	MAP,
	NEEDLES,
	PAIR,
	ROADMAP,
	runGate,
	STUB_MARKER,
	SUPERSEDED_ANCHOR,
	SUPERSEDED_CHECKERS,
	supersededGate,
	VERSION_ANCHOR,
	VERSION_CHECKERS,
	versionGate,
} from "./lib/gate-input-deletion-testkit.ts";
import { expectFixtureSupplies } from "./lib/precommit-gate-harness.js";

const DOLLAR = "$";

describe("a staged deletion of a gate's required input", () => {
	it("supplies exactly the scripts each gate under test invokes", () => {
		expectFixtureSupplies(VERSION_ANCHOR, VERSION_CHECKERS);
		expectFixtureSupplies(SUPERSEDED_ANCHOR, SUPERSEDED_CHECKERS);
	});

	it("refuses the commit as a deletion, before the checker runs", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
			deleted: [DIGEST],
		});

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(1);
		expect(output).toContain("this commit DELETES it");
		expect(output).not.toContain(STUB_MARKER);
	});

	it("names the deleted file and the way through", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
			deleted: [DIGEST],
		});

		const { output } = runGate(root, versionGate());
		expect(output).toContain(DIGEST);
		expect(output).toContain("git checkout HEAD --");
		expect(output).toContain(`${ESCAPE}=1`);
	});

	it("refuses on a second staged_gate caller too, before the checker runs", () => {
		const { root } = fixture({
			checkers: SUPERSEDED_CHECKERS,
			committed: { [MAP]: "map\n", [NEEDLES]: "{}\n" },
			deleted: [MAP],
		});

		const { code, output } = runGate(root, supersededGate());
		expect(code).toBe(1);
		expect(output).toContain("this commit DELETES it");
		expect(output).not.toContain(STUB_MARKER);
	});

	it("carries the gate's label in the refusal", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
			deleted: [DIGEST],
		});

		expect(runGate(root, versionGate()).output).toContain(
			"the digest-version check reads",
		);
	});

	it("refuses when the file is renamed rather than deleted, naming it as deleted, before its checker runs", () => {
		const { root, git } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
		});
		git("mv", DIGEST, "docs/roadmap-digest-renamed.md");

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(1);
		expect(output).toContain("DELETES");
		expect(output).toContain(DIGEST);
		expect(output).not.toContain(STUB_MARKER);
	});

	it("refuses when the roadmap is renamed, out of docs/ included, naming the roadmap as deleted", () => {
		const { root, git } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
		});
		git("mv", ROADMAP, "elsewhere.html");

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(1);
		expect(output).toContain("DELETES");
		expect(output).toContain(ROADMAP);
	});

	it("does not arm on an ordinary rename of an ungated file", () => {
		const { root, git } = fixture({
			checkers: VERSION_CHECKERS,
			committed: { ...PAIR, "docs/notes.md": "notes\n" },
		});
		git("mv", "docs/notes.md", "docs/notes-renamed.md");

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(0);
		expect(output).not.toContain("DELETES");
		expect(output).not.toContain(STUB_MARKER);
	});

	it("names renaming as a cause when a gated path is moved", () => {
		const { root, git } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
			staged: { [DIGEST]: "digest edited\n" },
		});
		git("mv", ROADMAP, "docs/reference-roadmap-renamed.html");

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(1);
		expect(output).toContain("Renaming it?");
		expect(output).toContain(ROADMAP);
	});

	it("names only the deleted path, not one that was never in the index", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: { [ROADMAP]: "html\n", [DIGEST]: "digest\n" },
			deleted: [DIGEST, ROADMAP],
		});

		const { output } = runGate(root, versionGate());
		expect(output).toContain(DIGEST);
		expect(output).toContain(ROADMAP);
	});
});

describe("the escape", () => {
	it("lets the deletion through when it is set", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
			deleted: [DIGEST],
		});

		const { code, output } = runGate(root, versionGate(), { [ESCAPE]: "1" });
		expect(code).toBe(0);
		expect(output).toContain(`${ESCAPE} is set`);
		expect(output).toContain(`to delete ${DIGEST}.`);
		expect(output).toContain("skipped the digest-version check");
		expect(output).not.toContain(STUB_MARKER);
	});

	it("takes any non-empty value", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
			deleted: [DIGEST],
		});

		expect(runGate(root, versionGate(), { [ESCAPE]: "yes" }).code).toBe(0);
	});

	it("does not stand the gate down when it is empty", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
			deleted: [DIGEST],
		});

		expect(runGate(root, versionGate(), { [ESCAPE]: "" }).code).toBe(1);
	});
});

describe("mutations of the library are caught by the cases above", () => {
	const mutate = (find: string | RegExp, replace: string): string => {
		const original = versionGate();
		const mutant = original.replace(find, replace);
		expect(mutant, `mutation '${find}' did not apply`).not.toBe(original);
		return mutant;
	};

	const deletedFixture = () =>
		fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
			deleted: [DIGEST],
		}).root;

	it("stops refusing when the refusal is dropped", () => {
		const mutant = mutate(
			'gate_refuse_deleted "$1"\n    gate_refuse 1\n',
			'gate_refuse_deleted "$1"\n',
		);
		expect(runGate(deletedFixture(), mutant).code).toBe(0);
	});

	it("stops refusing when GATE_DELETED is never populated", () => {
		const mutant = mutate(
			'GATE_DELETED="$GATE_DELETED, $gate_p"',
			'GATE_DELETED="$GATE_DELETED"',
		);
		expect(runGate(deletedFixture(), mutant).code).toBe(0);
	});

	it("refuses a never-present path as deleted when the deletion test is unconditional", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: { [ROADMAP]: "html\n" },
			staged: { [ROADMAP]: "html edited\n" },
		});

		const mutant = mutate('[ -n "$gate_del" ]', "true");
		const { code, output } = runGate(root, mutant);
		expect(code).toBe(1);
		expect(output).toContain("DELETES");
	});

	it("stops honouring the escape when its test is inverted", () => {
		const escapeTest = (flag: string) => `[ ${flag} "${DOLLAR}{${ESCAPE}:-}" ]`;
		const mutant = mutate(escapeTest("-z"), escapeTest("-n"));
		expect(runGate(deletedFixture(), mutant, { [ESCAPE]: "1" }).code).toBe(1);
	});
});
