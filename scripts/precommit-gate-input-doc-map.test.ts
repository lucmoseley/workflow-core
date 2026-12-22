// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PROGRAM } from "./lib/doc-map-gate-program.js";
import {
	ESCAPE,
	fixture,
	MAP,
	NEEDLES,
	runGate,
	STUB_MARKER,
	SUPERSEDED_CHECKERS,
	supersededGate,
	temps,
	write,
} from "./lib/gate-input-deletion-testkit.ts";
import { dispatch } from "./lib/precommit-dispatch.js";
import { buildTempRepo, type TempRepo } from "./lib/precommit-gate-harness.js";
import { buildRepoPorts, HOOK, ROOT } from "./lib/precommit-gate-testkit.ts";
import { GATES, type PrecommitGate } from "./lib/precommit-gates.js";

const DOC_MAP_ROW = GATES.find((g) => g.id === "doc-map") as PrecommitGate;
async function runDocMapRow(
	cwd: string,
	env: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
	let output = "";
	const code = await dispatch({
		rows: [DOC_MAP_ROW],
		gates: "batch",
		ports: buildRepoPorts(cwd, {
			load: () => () => PROGRAM({ cwd, env: { ...process.env, ...env } }),
			write: (_fd: number, text: string) => {
				output += text;
			},
		}),
	});
	return { code, output };
}
const DOC_MAP_CHECKERS = [
	"scripts/check-doc-map.js",
	"scripts/checker-new-faults.js",
];
function badBlobMap(): TempRepo {
	const { root, git } = buildTempRepo(
		"gate-input-deletion-map-badblob-",
		temps,
	);
	for (const c of DOC_MAP_CHECKERS)
		write(root, c, `console.log("${STUB_MARKER}");\nprocess.exit(1);\n`);
	write(root, MAP, "map\n");
	git("add", "--", ".");
	git("commit", "-qm", "seed");
	git(
		"update-index",
		"--add",
		"--cacheinfo",
		"100644,1111111111111111111111111111111111111111,docs/doc-map.md",
	);
	return { root, git };
}
function conflictedMap(): TempRepo {
	const { root, git } = buildTempRepo("gate-input-deletion-map-merge-", temps);
	for (const c of DOC_MAP_CHECKERS)
		write(root, c, `console.log("${STUB_MARKER}");\nprocess.exit(1);\n`);
	write(root, MAP, "base\n");
	git("add", "--", ".");
	git("commit", "-qm", "seed");
	git("checkout", "-q", "-b", "other");
	write(root, MAP, "theirs\n");
	git("commit", "-qm", "theirs", "--", MAP);
	git("checkout", "-q", "-");
	write(root, MAP, "ours\n");
	git("commit", "-qm", "ours", "--", MAP);
	try {
		git("merge", "--no-edit", "other");
		throw new Error("the fixture's merge was expected to conflict");
	} catch (e) {
		if ((e as Error).message.includes("expected to conflict")) throw e;
	}
	return { root, git };
}

describe("the doc-map gate, which spells itself out", () => {
	it("supplies exactly the scripts the gate under test invokes", () => {
		const ports = fs.readFileSync(
			path.join(ROOT, "scripts/lib/doc-map-gate-ports.js"),
			"utf8",
		);
		const invoked = [
			...new Set([...ports.matchAll(/"([\w-]+\.js)"/g)].map((m) => m[1])),
		]
			.map((n) => `scripts/${n}`)
			.sort();
		expect(invoked).toEqual([...DOC_MAP_CHECKERS].sort());
	});

	it("refuses the commit as a deletion, before the checker runs", async () => {
		const { root } = fixture({
			checkers: DOC_MAP_CHECKERS,
			committed: { [MAP]: "map\n" },
			deleted: [MAP],
		});

		const { code, output } = await runDocMapRow(root);
		expect(code).toBe(1);
		expect(output).toContain("this commit DELETES it");
		expect(output).not.toContain(STUB_MARKER);
	});

	it("refuses when the map is renamed out of docs/, naming it as deleted, before the checker runs", async () => {
		const { root, git } = fixture({
			checkers: DOC_MAP_CHECKERS,
			committed: { [MAP]: "map\n" },
		});
		git("mv", MAP, "elsewhere.md");

		const { code, output } = await runDocMapRow(root);
		expect(code).toBe(1);
		expect(output).toContain("this commit DELETES it");
		expect(output).toContain(MAP);
		expect(output).not.toContain(STUB_MARKER);
	});

	it("names the deleted file and the way through", async () => {
		const { root } = fixture({
			checkers: DOC_MAP_CHECKERS,
			committed: { [MAP]: "map\n" },
			deleted: [MAP],
		});

		const { output } = await runDocMapRow(root);
		expect(output).toContain(MAP);
		expect(output).toContain("git checkout HEAD --");
		expect(output).toContain(`${ESCAPE}=1`);
		expect(output).toContain("the doc-map check reads");
	});

	it("lets the deletion through when the escape is set", async () => {
		const { root } = fixture({
			checkers: DOC_MAP_CHECKERS,
			committed: { [MAP]: "map\n" },
			deleted: [MAP],
		});

		const { code, output } = await runDocMapRow(root, { [ESCAPE]: "1" });
		expect(code).toBe(0);
		expect(output).toContain(`${ESCAPE} is set`);
		expect(output).toContain("skipped the doc-map check");
		expect(output).not.toContain(STUB_MARKER);
	});

	it("skips and passes when the map was never in the index", async () => {
		const { root } = fixture({
			checkers: DOC_MAP_CHECKERS,
			committed: { "docs/other.md": "x\n" },
			staged: { "docs/other.md": "x edited\n" },
		});

		const { code, output } = await runDocMapRow(root);
		expect(code).toBe(0);
		expect(output).toContain("skipped the doc-map check");
		expect(output).not.toContain("DELETES");
	});

	it("skips and passes when checkout-index fails on a missing blob", async () => {
		const { root } = badBlobMap();

		const { code, output } = await runDocMapRow(root);
		expect(code).toBe(0);
		expect(output).toContain("skipped the doc-map check");
		expect(output).not.toContain("DELETES");
	});

	it("skips and passes on an unmerged map mid-conflict", async () => {
		const { root } = conflictedMap();

		const { code, output } = await runDocMapRow(root);
		expect(code).toBe(0);
		expect(output).toContain("skipped the doc-map check");
		expect(output).not.toContain("DELETES");
	});

	it("runs the checker normally when nothing is deleted", async () => {
		const { root } = fixture({
			checkers: DOC_MAP_CHECKERS,
			committed: { [MAP]: "map\n" },
			staged: { [MAP]: "map edited\n" },
		});

		const { output } = await runDocMapRow(root);
		expect(output).toContain(STUB_MARKER);
		expect(output).not.toContain("DELETES");
	});
});

describe("a rename of a gated document", () => {
	it("refuses when the superseded gate's map is renamed, naming the map and the check that reads it, before the checker runs", () => {
		const { root, git } = fixture({
			checkers: SUPERSEDED_CHECKERS,
			committed: { [MAP]: "map\n", [NEEDLES]: "{}\n" },
		});
		git("mv", MAP, "elsewhere.md");

		const { code, output } = runGate(root, supersededGate());
		expect(code).toBe(1);
		expect(output).toContain("the superseded-needle check reads");
		expect(output).toContain(MAP);
		expect(output).not.toContain(STUB_MARKER);
	});

	const IndexRead =
		/\bgit (?:-\S+ )*(?:diff(?:-index)?\b[^\n]*--(?:cached|staged)|ls-files)\b/;
	const rawReads = (text: string) =>
		text
			.split("\n")
			.filter((l) => !l.trimStart().startsWith("#") && IndexRead.test(l));

	it("holds no raw read of the index in .husky/pre-commit (#1504)", () => {
		expect(rawReads(HOOK)).toEqual([]);
	});

	it.each([
		"git diff --cached --name-only",
		"git diff --staged --name-only",
		"git diff-index --cached --name-only HEAD",
		"git ls-files",
	])("reports a raw `%s` put back into the hook", (read) => {
		const gate = "armed '^skills-lock\\.json$'; then";
		expect(HOOK).toContain(gate);
		const mutant = HOOK.replace(
			gate,
			`${read} | grep -q '^skills-lock\\.json$'; then`,
		);
		expect(rawReads(mutant)).toHaveLength(1);
	});
});
