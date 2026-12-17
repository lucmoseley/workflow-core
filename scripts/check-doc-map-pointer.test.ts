// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baselineRows,
	CLASSES,
	check,
	git,
	HIGH_WATER,
	MAP,
	mapDoc,
	NO_POINTER,
	pointer,
	RESTATEMENTS,
	RETIRED_VOCABULARY,
	type RestatementEntry,
	repo,
	repoPerCase,
	SUPERSEDED,
	type SupersededEntry,
	track,
	write,
	writeHighWater,
	writeMap,
	writeRestatements,
	writeRetiredVocabulary,
	writeSuperseded,
} from "./lib/check-doc-map-testkit.ts";
import { mkScratchDir } from "./lib/git-fixture.ts";

repoPerCase();

describe("Section B pointer shape", () => {
	const marker = " ⚠ **Restated-in is known incomplete**.";
	const supersedes = "- **Supersedes:** see `docs/doc-map-superseded.json`.";
	const entry = (id: string, ...bullets: string[]) =>
		[`### ${id} · A figure`, "", "- **Settled at #1**", ...bullets].join("\n");

	const fixture = (
		body: string,
		restatements: Record<string, RestatementEntry>,
		superseded: Record<string, SupersededEntry> = {},
	) => {
		writeMap(baselineRows, body, { rawEntries: true });
		writeRestatements(restatements);
		writeSuperseded(superseded);
		track(MAP, mapDoc(baselineRows, body));
		writeHighWater();
	};

	const oneNeedle = { text: "the old value", needles: [] as never[] };

	it("passes the counted pointer, the `none` form and the Supersedes pointer", () => {
		fixture(
			[
				entry("B1", pointer(2)),
				entry("B2", NO_POINTER),
				entry("B3", pointer(1), supersedes),
			].join("\n\n"),
			{
				B1: { paths: [{ path: "docs/notes.md" }, { path: "CLAUDE.md" }] },
				B3: { paths: [{ path: "docs/notes.md" }] },
			},
			{ B3: oneNeedle },
		);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("sidecar-agreeing pointer");
	});

	it("passes the bare known-incomplete marker as a suffix on either form", () => {
		fixture(
			[
				entry("B1", `${pointer(1)}${marker}`),
				entry("B2", `${NO_POINTER.slice(0, -1)}${marker}`),
			].join("\n\n"),
			{ B1: { paths: [{ path: "docs/notes.md" }] } },
		);
		expect(check().status).toBe(0);
	});

	it("fails a pointer whose count disagrees with its key, naming both figures", () => {
		fixture(entry("B1", pointer(3)), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("B1 — pointer says 3 path(s), the sidecar holds 1");
	});

	it("fails a pointer naming a key the sidecar does not hold", () => {
		fixture([entry("B1", pointer(1)), entry("B2", pointer(1))].join("\n\n"), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("B2 — points at doc-map-restatements.json");
		expect(r.out).toContain("holds no key for it");
	});

	it("fails a sidecar key whose entry carries no `Restated in` bullet", () => {
		fixture(entry("B1"), { B1: { paths: [{ path: "docs/notes.md" }] } });
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("carries no `Restated in` bullet");
	});

	it("fails a `none` bullet on an entry the sidecar does key, naming the entry", () => {
		fixture(entry("B1", NO_POINTER), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("B1 — says `none` while");
	});

	it("fails the pre-migration em-dash bullet, prose and all, saying the Restated in bullet matches no template", () => {
		fixture(
			entry(
				"B1",
				"- **Restated in — 1 path, in `docs/doc-map-restatements.json`:** `docs/notes.md` §1.",
			),
			{ B1: { paths: [{ path: "docs/notes.md" }] } },
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("`Restated in` matches no template");
	});

	it("fails a `Supersedes` bullet still carrying its prose", () => {
		fixture(
			entry("B1", pointer(1), "- **Supersedes:** the old **$18** figure."),
			{ B1: { paths: [{ path: "docs/notes.md" }] } },
			{ B1: oneNeedle },
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("`Supersedes` matches no template");
	});

	it("passes the parenthetical `Supersedes` spelling §B8 needs", () => {
		fixture(
			entry(
				"B1",
				pointer(1),
				"- **Supersedes (basis, not figure):** see `docs/doc-map-superseded.json`.",
			),
			{ B1: { paths: [{ path: "docs/notes.md" }] } },
			{ B1: oneNeedle },
		);
		expect(check().status).toBe(0);
	});

	it("fails a `Supersedes` pointer with no key in the superseded file, naming doc-map-superseded.json", () => {
		fixture(entry("B1", pointer(1), supersedes), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("doc-map-superseded.json, which holds no key");
	});

	it("is BROKEN on a superseded file that holds no object", () => {
		fixture(entry("B1", pointer(1)), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		write(SUPERSEDED, "[]");
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("does not hold an object keyed by figure");
	});

	it("fails a superseded key whose entry carries no `Supersedes` bullet", () => {
		fixture(
			entry("B1", pointer(1)),
			{ B1: { paths: [{ path: "docs/notes.md" }] } },
			{ B1: oneNeedle },
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("carries no `Supersedes` bullet");
	});

	it("fails a superseded key naming no §B entry", () => {
		fixture(
			entry("B1", pointer(1), supersedes),
			{ B1: { paths: [{ path: "docs/notes.md" }] } },
			{ B1: oneNeedle, B9: oneNeedle },
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("B9 — doc-map-superseded.json keys it");
		expect(r.out).toContain("holds no such entry");
	});

	it("skips the key half, and says so, when the superseded file is absent", () => {
		fixture(
			entry("B1", pointer(1), supersedes),
			{ B1: { paths: [{ path: "docs/notes.md" }] } },
			{ B1: oneNeedle },
		);
		fs.rmSync(path.join(repo, "docs", "doc-map-superseded.json"));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("was not reconciled");
		expect(r.out).not.toContain("holds no key for it");
	});

	it("WARNs rather than FAILs while the map is dirty, naming the entry and reading it as a live session mid-edit", () => {
		fixture(entry("B1", pointer(3)), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		const r = check({}, MAP, "--map-dirty");
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
		expect(r.out).toContain("B1 — pointer says 3 path(s)");
		expect(r.out).toContain("half-rewritten entry is a live session mid-edit");
	});

	it("WARNs off its own git read, with no --map-dirty flag, naming the entry and its pointer count", () => {
		fixture(entry("B1", pointer(1)), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		git("commit", "-qm", "base");
		track(MAP, mapDoc(baselineRows, entry("B1", pointer(3))));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
		expect(r.out).toContain("B1 — pointer says 3 path(s)");
	});

	it("FAILs on an out-of-repo copy of a dirty map, absent the flag, naming the entry and its pointer count", () => {
		fixture(entry("B1", pointer(1)), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		git("commit", "-qm", "base");
		track(MAP, mapDoc(baselineRows, entry("B1", pointer(3))));
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-copy-"));
		for (const f of [
			MAP,
			RESTATEMENTS,
			SUPERSEDED,
			HIGH_WATER,
			CLASSES,
			RETIRED_VOCABULARY,
		])
			fs.writeFileSync(
				path.join(dir, path.basename(f)),
				fs.readFileSync(path.join(repo, f)),
			);
		const r = check({}, path.join(dir, "doc-map.md"), "--data-dir", dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("B1 — pointer says 3 path(s)");
	});

	it("names the host's own sidecars in the templates, though the plugin ships them too, the mover case pinning the core half (#5598)", () => {
		const plugin = mkScratchDir("plugin-");
		fs.mkdirSync(path.join(plugin, "docs"));
		for (const f of [RESTATEMENTS, SUPERSEDED])
			fs.writeFileSync(path.join(plugin, f), "{}\n");
		fixture(entry("B1", pointer(3)), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		const r = check({ WFC_SCRIPT_ROOT: plugin });
		expect(r.out).toContain(
			"- **Restated in:** <n> paths, in `docs/doc-map-restatements.json`.",
		);
		expect(r.out).toContain(
			"- **Supersedes:** see `docs/doc-map-superseded.json`.",
		);
	});

	it("prints the three templates when it FAILs", () => {
		fixture(entry("B1", pointer(3)), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		const r = check();
		expect(r.out).toContain(
			"- **Restated in:** <n> paths, in `docs/doc-map-restatements.json`.",
		);
		expect(r.out).toContain(
			"- **Restated in:** none — <one clause saying why>.",
		);
		expect(r.out).toContain(
			"- **Supersedes:** see `docs/doc-map-superseded.json`.",
		);
	});

	it("carries the POINTER-SHAPE tag and its items in --json", () => {
		fixture(entry("B1", pointer(3)), {
			B1: { paths: [{ path: "docs/notes.md" }] },
		});
		const findings = JSON.parse(check({}, "--json").stdout).findings as {
			tag: string;
			pointers?: string[];
		}[];
		const fault = findings.find((f) => f.tag === "POINTER-SHAPE");
		expect(fault?.pointers?.[0]).toContain("B1 — pointer says 3 path(s)");
	});

	describe("the Retired vocabulary bullet's phrase count", () => {
		const retired2 =
			"- **Retired vocabulary:** 2 phrases, in `docs/doc-map-retired-vocabulary.json`.";
		const buildVocabOf = (n: number) => ({
			literal: `phrase ${n}`,
		});

		it("passes when the prose count agrees with the sidecar", () => {
			fixture(entry("B1", pointer(1), retired2), {
				B1: { paths: [{ path: "docs/notes.md" }] },
			});
			writeRetiredVocabulary({
				B1: { phrases: [buildVocabOf(1), buildVocabOf(2)] },
			});
			expect(check().status).toBe(0);
		});

		it("fails when the prose count disagrees with the sidecar", () => {
			fixture(entry("B1", pointer(1), retired2), {
				B1: { paths: [{ path: "docs/notes.md" }] },
			});
			writeRetiredVocabulary({
				B1: { phrases: [buildVocabOf(1), buildVocabOf(2), buildVocabOf(3)] },
			});
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				"B1 — `Retired vocabulary` bullet says 2 phrase(s), " +
					"doc-map-retired-vocabulary.json holds 3",
			);
			expect(r.out).toContain(
				"editing docs/doc-map-retired-vocabulary.json or the prose",
			);
		});

		it("fails a bullet stating no phrase count", () => {
			fixture(
				entry(
					"B1",
					pointer(1),
					"- **Retired vocabulary:** grep these, in `docs/doc-map-retired-vocabulary.json`.",
				),
				{ B1: { paths: [{ path: "docs/notes.md" }] } },
			);
			writeRetiredVocabulary({ B1: { phrases: [buildVocabOf(1)] } });
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				"B1 — `Retired vocabulary` bullet states no phrase count",
			);
		});

		it("is silent on an entry the sidecar does not key", () => {
			fixture(entry("B1", pointer(1), retired2), {
				B1: { paths: [{ path: "docs/notes.md" }] },
			});
			writeRetiredVocabulary({ B9: { phrases: [buildVocabOf(1)] } });
			const r = check();
			expect(r.status).toBe(0);
		});

		it("is silent on an empty sidecar, never BROKEN", () => {
			fixture(entry("B1", pointer(1), retired2), {
				B1: { paths: [{ path: "docs/notes.md" }] },
			});
			writeRetiredVocabulary({});
			const r = check();
			expect(r.status).toBe(0);
		});

		it("is silent, and says so, when the sidecar is absent", () => {
			fixture(entry("B1", pointer(1), retired2), {
				B1: { paths: [{ path: "docs/notes.md" }] },
			});
			fs.rmSync(path.join(repo, RETIRED_VOCABULARY));
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("was not reconciled");
		});

		it("is BROKEN where the sidecar will not parse, saying it is unreadable", () => {
			fixture(entry("B1", pointer(1), retired2), {
				B1: { paths: [{ path: "docs/notes.md" }] },
			});
			write(RETIRED_VOCABULARY, "{ not json");
			const r = check();
			expect(r.status).toBe(2);
			expect(r.out).toContain("retired-vocabulary data file unreadable");
		});
	});
});
