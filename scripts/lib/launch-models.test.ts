// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tableRowCells } from "./markdown-table.mts";
import { retroLaunches } from "./retro-bundles.js";
import { dollarBrace } from "./sh-quote.mts";

const ROOT = path.resolve(__dirname, "../..");
const MAP = path.join(__dirname, "launch-models.sh");

const readMap = (): { models: Map<string, string>; fallback: string } => {
	const out = execFileSync(
		"bash",
		[
			"-c",
			`source "$1"; echo "$LAUNCH_MODEL_FALLBACK"; for p in "${dollarBrace("LAUNCH_MODELS[@]")}"; do k="${dollarBrace("p%%=*")}"; echo "$k $(launch_model_for "$k")"; done`,
			"_",
			MAP,
		],
		{ encoding: "utf8" },
	)
		.trim()
		.split("\n");
	const models = new Map(
		out.slice(1).map((line) => line.split(" ") as [string, string]),
	);
	return { models, fallback: out[0] };
};

const readTableRows = (file: string, anchor: string): [string, string][] => {
	const text = fs.readFileSync(path.join(ROOT, file), "utf8");
	const start = text.indexOf(anchor);
	expect(start, `${anchor} not found in ${file}`).toBeGreaterThan(-1);
	const lines = text.slice(start).split("\n");
	const first = lines.findIndex((l) => l.startsWith("|"));
	const rows: [string, string][] = [];
	for (const line of lines.slice(first + 2)) {
		if (!line.startsWith("|")) break;
		const [model = "", effort = ""] = tableRowCells(line);
		rows.push([model, effort]);
	}
	return rows;
};

const kindOf = (cell: string): string =>
	cell.replace(/`/g, "").replace(/^\/|^takes:/, "");

const modelOf = (cell: string): string => {
	const lower = cell.toLowerCase();
	const hits = ["sonnet", "opus", "fable", "haiku"].filter((m) =>
		lower.includes(m),
	);
	expect(hits, `ambiguous Model cell: ${cell}`).toHaveLength(1);
	return hits[0];
};

describe("launch-models.sh", () => {
	const { models, fallback } = readMap();

	it("agrees with docs/effort-guide.md's launch table", () => {
		const rows = readTableRows(
			"docs/effort-guide.md",
			"## Which model to launch each session on",
		);
		const seen = new Set<string>();
		for (const [kindCell, modelCell] of rows) {
			const kind = kindOf(kindCell);
			const want = kind === "ad-hoc / untyped" ? fallback : models.get(kind);
			expect(want, `${kind} is not in launch-models.sh`).toBeDefined();
			expect(modelOf(modelCell), kind).toBe(want);
			seen.add(kind);
		}
		expect([...models.keys()].filter((k) => !seen.has(k))).toEqual([]);
	});

	it("agrees with the retro triage bundles' copy of the triage row (#1195)", () => {
		expect(retroLaunches([[1]])[0].model).toBe(models.get("triage"));
	});

	it("agrees with pick-next §6's takes: table", () => {
		const rows = readTableRows(
			".claude/skills/pick-next/SKILL.md",
			"| `takes:` | Model |",
		);
		expect(rows.length).toBeGreaterThan(0);
		for (const [kindCell, modelCell] of rows) {
			const kind = kindOf(kindCell);
			expect(models.get(kind), kind).toBe(modelOf(modelCell));
		}
	});
});
