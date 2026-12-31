// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ANCHORS,
	codeStandardsSandbox,
	DOC,
	doc,
	git,
	readAnchors,
	repo,
	run,
	SUBJECT,
	track,
} from "./lib/code-standards-testkit.ts";

codeStandardsSandbox();

describe("the standards base beside the local file (#963)", () => {
	const basePath = "docs/code-standards-base.md";
	const anchorsPath = "scripts/code-standards-base-anchors.json";
	const base = (body: string) => track(basePath, body);
	const readBytes = (file: string) => fs.readFileSync(path.join(repo, file));
	const dead =
		"function spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n";

	it("reads both documents in one run, each finding once, under the document that carries it", () => {
		track("lib/a.ts", SUBJECT);
		track("scripts/b.js", SUBJECT);
		track("scripts/dead.js", dead);
		doc("Rule — `lib/a.ts:40`\n");
		base("Rule — `scripts/b.js:40`\n");
		const r = run("--json");
		expect(r.status).toBe(0);
		const envelope = JSON.parse(r.out);
		expect(envelope.documents).toEqual([DOC, basePath]);
		expect(
			envelope.citations_stale.map(
				(f: { doc: string; pin: string }) => `${f.doc} ${f.pin}`,
			),
		).toEqual([`${DOC} lib/a.ts:40`, `${basePath} scripts/b.js:40`]);
		expect(envelope.exports_dead).toHaveLength(1);
	});

	it("names both documents in the OK line when both are read", () => {
		track("scripts/b.js", SUBJECT);
		doc('Rule — `scripts/b.js:2-4` *"the quoted sentence lives here"*\n');
		base('Rule — `scripts/b.js:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`2 citation(s) across 1 file(s) in ${DOC} and ${basePath} resolve`,
		);
	});

	it("reads the local file alone where the repo has no base, as an adopter's run does", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:40`\n");
		const envelope = JSON.parse(run("--json").out);
		expect(envelope.documents).toEqual([DOC]);
		expect(run().out).not.toContain(basePath);
	});

	it("reads the base alone where the repo keeps no local file, rather than skipping", () => {
		track("scripts/b.js", SUBJECT);
		base("Rule — `scripts/b.js:40`\n");
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("SKIP");
		expect(r.out).toContain(`OUT-OF-RANGE  ${basePath}:1  scripts/b.js:40`);
	});

	it("warns, exit 0, on a base line pin into a file the release leaves behind, naming the base line and the pin", () => {
		track("scripts/release-contains.js", SUBJECT);
		doc("Rule — see the base\n");
		base(
			'Rule — `scripts/release-contains.js:2-4` *"the quoted sentence lives here"*\n',
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`UNSHIPPED  ${basePath}:1  scripts/release-contains.js:2-4`,
		);
		expect(r.out).toContain(
			"the release leaves scripts/release-contains.js behind",
		);
	});

	it("warns on a base line pin into a test file, which no release ships, naming the base line and the pin and asking for a shipped file", () => {
		track("scripts/a.test.ts", SUBJECT);
		doc("Rule — see the base\n");
		base('Rule — `scripts/a.test.ts:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(`UNSHIPPED  ${basePath}:1  scripts/a.test.ts:2-4`);
		expect(r.out).toContain("pin a shipped file");
	});

	it("warns on a base line pin cited by bare file name, which opens nothing at the plugin root", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base('Rule — `b.js:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("UNSHIPPED");
		expect(r.out).toContain("cite scripts/b.js in full");
	});

	it("never calls a shipped base line pin UNSHIPPED", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base('Rule — `scripts/b.js:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.out).toContain("OK:");
		expect(r.out).not.toContain("UNSHIPPED");
	});

	it("never calls a shipped root-level file's line pin a bare name — it opens at the plugin root as cited", () => {
		track("ruff.toml", SUBJECT);
		doc("Rule — see the base\n");
		base('Rule — `ruff.toml:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.out).toContain("OK:");
		expect(r.out).not.toContain("UNSHIPPED");
	});

	it("warns UNSHIPPED on a base line pin naming no file, or a missing one, which the release refuses too (#1259)", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base("Absent — `scripts/gone.js:1`.\nNo path — `:4`.\n");
		const r = run();
		expect(r.out).toContain(`UNSHIPPED  ${basePath}:1  scripts/gone.js:1`);
		expect(r.out).toContain("no file opens at scripts/gone.js");
		expect(r.out).toContain(`UNSHIPPED  ${basePath}:2  :4`);
		expect(r.out).toContain("it names no file");
		expect(r.out).toContain("pin a shipped file");
	});

	it("warns UNSHIPPED on exactly the base line pins the release refuses (#1259)", async () => {
		const { buildTree } = await import("./lib/plugin-tree.js");
		track("scripts/b.js", SUBJECT);
		track("scripts/release-contains.js", SUBJECT);
		track("scripts/a.test.ts", SUBJECT);
		track("ruff.toml", SUBJECT);
		doc("Rule — see the base\n");
		base(
			[
				"Shipped — `scripts/b.js:2-4`.",
				"Left behind — `scripts/release-contains.js:2`.",
				"A test — `scripts/a.test.ts:2`.",
				"Bare name — `b.js:2`.",
				"Absent — `scripts/gone.js:1`.",
				"No path — `:4`.",
				"A directory — `scripts:1`.",
				"Shipped at the root — `ruff.toml:2`.",
				'Whole file — `scripts/a.test.ts` *"the quoted sentence lives here"*.',
				"",
			].join("\n"),
		);
		const warned = JSON.parse(run("--json").out)
			.citations_stale.filter((f: { kind: string }) => f.kind === "UNSHIPPED")
			.map((f: { docLine: number }) => f.docLine);
		track("self-plugin/hooks/hooks.json", JSON.stringify({ hooks: {} }));
		let message = "";
		try {
			buildTree(repo, path.join(repo, "out"));
		} catch (err) {
			message = (err as Error).message;
		}
		const pinFault =
			message
				.split("\n")
				.find((l) => l.startsWith(`${basePath} carries line pins`)) ?? "";
		const refused = [...pinFault.matchAll(/\(line (\d+)\)/g)].map((m) =>
			Number(m[1]),
		);
		expect(refused).toEqual([2, 3, 4, 5, 6, 7, 9]);
		expect(pinFault).toContain("`scripts/a.test.ts` (line 9)");
		expect(warned).toEqual(refused);
	});

	it("says which document went unread when the other one was read", () => {
		track("scripts/b.js", SUBJECT);
		base('Rule — `scripts/b.js:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(`${DOC} could not be read`);
		expect(r.out).toContain("its citations go unchecked");
	});

	it("never judges the local file's line pins for shipping — they are read in the repo", () => {
		track("scripts/release-contains.js", SUBJECT);
		doc(
			'Rule — `scripts/release-contains.js:2-4` *"the quoted sentence lives here"*\n',
		);
		base("Rule — no pins\n");
		expect(run().out).not.toContain("UNSHIPPED");
	});

	it("names the base's own anchors file and --review command for an unanchored base line pin", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base("Rule — `scripts/b.js:5-6`\n");
		const r = run();
		expect(r.out).toContain(`no entry in ${anchorsPath}`);
		expect(r.out).toContain(`--review ${basePath} scripts/b.js:5-6`);
	});

	it("re-anchors the base alone on --review naming it, leaving the local anchors file byte-identical", () => {
		track("lib/a.ts", SUBJECT);
		track("scripts/b.js", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		base("Rule — `scripts/b.js:5-6`\n");
		expect(run("--review").status).toBe(0);
		const local = readBytes(ANCHORS);
		expect(run("--review", basePath).status).toBe(0);
		expect(readBytes(ANCHORS).equals(local)).toBe(true);
		expect(Object.keys(JSON.parse(readBytes(anchorsPath).toString()))).toEqual([
			"scripts/b.js:5-6",
		]);
		expect(run().out).toContain("OK:");
	});

	it("re-anchors the local file alone on a bare --review, leaving the base anchors file byte-identical", () => {
		track("lib/a.ts", SUBJECT);
		track("scripts/b.js", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		base("Rule — `scripts/b.js:5-6`\n");
		expect(run("--review", basePath).status).toBe(0);
		const kept = readBytes(anchorsPath);
		expect(run("--review").status).toBe(0);
		expect(readBytes(anchorsPath).equals(kept)).toBe(true);
		expect(Object.keys(readAnchors())).toEqual(["lib/a.ts:5-6"]);
	});

	it("scopes --touching by the base's own changed lines, not the local file's", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base("Rule — nothing yet\n");
		git("commit", "-q", "-m", "both documents");
		base("Rule — nothing yet\nRule — `scripts/b.js:40`\n");
		const r = run("--touching", "HEAD");
		expect(r.out).toContain(`OUT-OF-RANGE  ${basePath}:2  scripts/b.js:40`);
	});
});
