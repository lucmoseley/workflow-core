// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tableRowCells } from "./markdown-table.mts";
import { buildStandardsSections } from "./standards-sections.mts";

const ROOT = path.join(__dirname, "..", "..");
const BASE_SHOWN = "docs/code-standards-base.md";
const BASE = fs.readFileSync(path.join(ROOT, BASE_SHOWN), "utf8");
const OMITTED = [
	"How a rule enters",
	"The citations rot",
	"A rule a tool enforces is not a standard",
];

const print = (paths: string[], local: string | null = null) =>
	buildStandardsSections({
		base: BASE,
		baseShown: BASE_SHOWN,
		local,
		files: paths.map((p) => ({ path: p, text: "" })),
	});

const headings = (text: string) =>
	[...text.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1] ?? "");
const rulesOf = (text: string, letter: string) =>
	headings(text).filter((h) => new RegExp(`^§${letter}\\d`).test(h));

const route = (p: string, text = "") => {
	const line = buildStandardsSections({
		base: BASE,
		baseShown: BASE_SHOWN,
		local: null,
		files: [{ path: p, text }],
	})
		.split("\n")
		.find((l) => l.startsWith(`- \`${p}\`: `));
	return line?.slice(`- \`${p}\`: `.length).split(/[:,]/)[0];
};

describe("the base sections a diff binds (#8741)", () => {
	it("prints §G, §N and §X whole for a program and its test, none of §S, and §T8 alone of §T", () => {
		const out = print(["scripts/a.mts", "scripts/a.test.ts"]);

		for (const letter of ["G", "N", "X"]) {
			expect(rulesOf(out, letter)).toEqual(rulesOf(BASE, letter));
		}
		expect(rulesOf(out, "S")).toEqual([]);
		expect(rulesOf(out, "T")).toEqual([
			rulesOf(BASE, "T").find((h) => h.startsWith("§T8 ")),
		]);
		expect(out).toContain("- §T — library code");
		expect(out).toContain("- §S — shell");
	});

	it("prints §G, §X and §N2 alone of §N for a test", () => {
		const out = print(["scripts/a.test.ts"]);

		expect(rulesOf(out, "G")).toEqual(rulesOf(BASE, "G"));
		expect(rulesOf(out, "X")).toEqual(rulesOf(BASE, "X"));
		expect(rulesOf(out, "N")).toEqual([
			rulesOf(BASE, "N").find((h) => h.startsWith("§N2 ")),
		]);
	});

	it("routes by the first row that matches, and an unmatched code path to §G alone", () => {
		expect(route("scripts/lib/fixtures/run.sh")).toBe("test");
		expect(route("scripts/run.sh", "#!/bin/bash\n")).toBe("shell");
		expect(route("tools/run", "#!/usr/bin/env node\n")).toBe("program");
		expect(route("tools/x.js")).toBe("no row matches");

		const out = print(["tools/x.js"]);
		expect(rulesOf(out, "G")).toEqual(rulesOf(BASE, "G"));
		for (const letter of ["N", "X", "S", "T"])
			expect(rulesOf(out, letter)).toEqual([]);
		expect(out).toContain("`tools/x.js`: no row matches");
	});

	it("keeps the parts of §0 a reviewer uses and Primitives, and names what it left out", () => {
		const out = print(["scripts/a.mts"]);

		for (const kept of [
			"Route by code kind",
			"The design vocabulary",
			"Severity",
			"Comments",
			"Primitives",
		])
			expect(headings(out)).toContain(kept);
		for (const left of OMITTED) {
			expect(headings(BASE)).toContain(left);
			expect(headings(out)).not.toContain(left);
			expect(out).toContain(`- §0 ${left}`);
		}
		expect(out).toContain(`## Left out of \`${BASE_SHOWN}\``);
	});

	it("prints one line for a diff with no code", () => {
		const out = print(["docs/a.md", "scripts/lib/fixtures/a.json"]);

		expect(out.trimEnd().split("\n")).toHaveLength(1);
		expect(out).toContain("no section of the standards base binds it");
	});

	it("applies a local route row over the default map, and one sending a path to none", () => {
		const local = [
			"## Route rows",
			"",
			"| Path | Code kind |",
			"|---|---|",
			"| `tools/**/*.js` | program: the tools |",
			"| `vendor/**` | none: vendored (#1) |",
		].join("\n");

		expect(rulesOf(print(["tools/x.js"]), "N")).toEqual([]);
		expect(rulesOf(print(["tools/x.js"], local), "N")).toEqual(
			rulesOf(BASE, "N"),
		);
		expect(print(["vendor/x.js"], local)).toContain("no section");
	});

	it("puts every local change under the rule it changes, quoting its scope", () => {
		const local = [
			"## Changes to the base",
			"",
			"| Scope | Base id | Operation | Reason | Ticket |",
			"|---|---|---|---|---|",
			"| a `check-*` program | §G2 | switched off | no defect | #1 |",
		].join("\n");

		const out = print(["tools/x.js"], local);
		const g2 = out.slice(out.indexOf("### §G2 "), out.indexOf("### §G3 "));

		expect(g2).toContain("for a `check-*` program: switched off");
	});

	it("reads local rows under a longer heading, keeps tests tests, and says what it cannot read", () => {
		const local = [
			"## Route rows and risk paths",
			"",
			"| Path | Code kind |",
			"|---|---|",
			"| `tools/` | library: the tools |",
			"| `*.setup.ts` | tool configuration: §G alone |",
			"| no glob | program |",
		].join("\n");

		const out = print(
			["tools/x.js", "tools/x.test.js", "a/vitest.setup.ts"],
			local,
		);

		expect(out).toContain("`tools/x.js`: library");
		expect(out).toContain("`tools/x.test.js`: test");
		expect(out).toContain("`a/vitest.setup.ts`: a local route row names no");
		expect(out).toContain("`docs/code-standards.md:7`");
	});

	it("reads any file opening with a shebang as code", () => {
		expect(route("bin/tool.run", "#!/usr/bin/env node\n")).toBe("program");
	});
});

const sample = (span: string): string | null => {
	if (span === ".html") return "x.html";
	if (/^(?:<.*|\.[a-z]+|src\/|[a-z])$/.test(span)) return null;
	if (span.endsWith("/")) return `${span}x.js`;
	if (/^[a-z]+$/.test(span)) return `${span}.ts`;
	return span.replaceAll("**", "x.js").replaceAll("*", "x");
};

const ROWS = BASE.slice(
	BASE.indexOf("### Route by code kind"),
	BASE.indexOf("### Risk paths"),
)
	.split("\n")
	.filter((l) => l.startsWith("|"))
	.slice(2)
	.map((l) => {
		const [kind = "", paths = "", sections = ""] = tableRowCells(l);
		return {
			kind,
			paths,
			sections: [...sections.matchAll(/§([A-Z]\d*)/g)].map((m) => m[1] ?? ""),
		};
	});

describe("the route table stays the one statement of what binds", () => {
	it("routes every section of the base from some row, and names no missing one", () => {
		const sections = headings(BASE).flatMap((h) => {
			const m = /^§([A-Z]) /.exec(h);
			return m ? [m[1]] : [];
		});
		const named = ROWS.flatMap((r) => r.sections);
		const rules = headings(BASE).map((h) => h.split(" ")[0]);

		expect(new Set(named.filter((s) => /^[A-Z]$/.test(s)))).toEqual(
			new Set(sections),
		);
		for (const single of named.filter((s) => /\d/.test(s)))
			expect(rules).toContain(`§${single}`);
	});

	it.each(
		ROWS.flatMap((row) =>
			[...row.paths.matchAll(/`([^`]+)`/g)].flatMap((m) => {
				const p = sample(m[1] ?? "");
				return p === null ? [] : [{ kind: row.kind, p }];
			}),
		),
	)("routes $p to the $kind row that names it", ({ kind, p }) => {
		expect(route(p, p.endsWith(".html") ? "<script>\n" : "")).toBe(kind);
	});

	it("refuses a table routing a kind it has no matcher for", () => {
		const added = BASE.replace("| shell |", "| stylesheet |");

		expect(() =>
			buildStandardsSections({
				base: added,
				baseShown: BASE_SHOWN,
				local: null,
				files: [{ path: "a.sh", text: "" }],
			}),
		).toThrow("stylesheet");
	});
});
