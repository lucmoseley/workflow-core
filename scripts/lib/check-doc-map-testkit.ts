import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { bareCoreRoot } from "./bare-core-fixture.ts";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

// code-edges loads: ../check-doc-map.js
export const SCRIPT = path.join(path.dirname(__dirname), "check-doc-map.js");
export const MAP = "docs/doc-map.md";

export let repo: string;

export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: repo, encoding: "utf8" });

export const write = (file: string, body: string) => {
	fs.mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
	fs.writeFileSync(path.join(repo, file), body);
};

export const track = (file: string, body = "x\n") => {
	write(file, body);
	git("add", "--", file);
};

export const commit = (message: string, hoursAgo = 0) => {
	const date = new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();
	execFileSync("git", ["commit", "-qm", message], {
		cwd: repo,
		encoding: "utf8",
		env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
	});
};

export const mapDoc = (rows: string[], sectionB: string) =>
	[
		"# Doc map",
		"",
		"v1.0 · 5 August 2026",
		"",
		"## Section A — authority register",
		"",
		"| Path | Role | Authority |",
		"| --- | --- | --- |",
		...rows,
		"",
		"## Section B — figure registry",
		"",
		sectionB,
		"",
	].join("\n");

export const words = (n: number) =>
	Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

export const row = (...paths: string[]) =>
	`| ${paths.map((p) => `\`${p}\``).join(", ")} | a doc | \`stable\` |`;

export const RESTATEMENTS = "docs/doc-map-restatements.json";

interface Restatement {
	path: string;
	locator?: string;
	gloss?: string;
}
export interface RestatementEntry {
	paths: Restatement[];
	note?: string;
	knownIncomplete?: string;
}

export const writeRestatements = (data: Record<string, RestatementEntry>) => {
	write(RESTATEMENTS, JSON.stringify(data));
	const file = path.join(repo, MAP);
	if (!fs.existsSync(file)) return;
	let owner = "";
	const restamped = fs
		.readFileSync(file, "utf8")
		.split("\n")
		.map((line) => {
			const heading = line.match(/^### (B\d+)\b/)?.[1];
			if (heading) owner = heading;
			if (!/^- \*\*Restated in:\*\*/.test(line)) return line;
			const n = data[owner]?.paths.length;
			return n === undefined ? NO_POINTER : pointer(n);
		})
		.join("\n");
	write(MAP, restamped);
	git("add", "--", MAP);
};

export const SUPERSEDED = "docs/doc-map-superseded.json";

export interface SupersededEntry {
	text: string;
	needles: { needle: string; scanned: boolean }[];
}

export const writeSuperseded = (data: Record<string, SupersededEntry>) =>
	write(SUPERSEDED, JSON.stringify(data));

export const HIGH_WATER = "docs/doc-map-high-water.json";

export const writeHighWater = (mark = 0) =>
	write(HIGH_WATER, JSON.stringify({ highWaterMark: mark }));

export const RETIRED_VOCABULARY = "docs/doc-map-retired-vocabulary.json";

interface FixtureVocabularyEntry {
	phrases: { literal?: string; stem?: string }[];
}

export const writeRetiredVocabulary = (
	data: Record<string, FixtureVocabularyEntry>,
) => write(RETIRED_VOCABULARY, JSON.stringify(data));

export const pointer = (n: number) =>
	`- **Restated in:** ${n} path${n === 1 ? "" : "s"}, in \`docs/doc-map-restatements.json\`.`;

export const NO_POINTER = "- **Restated in:** none — nothing restates it.";

export const BASELINE_ENTRY = `### B1 · A figure\n\n${pointer(1)}\n- **Settled at #1**`;

export const SETTLED_BULLET = "- **Settled at #1**";
const withSettled = (body: string) => {
	const lines = body.split("\n");
	const out: string[] = [];
	let seenEntry = false;
	for (const [i, line] of lines.entries()) {
		out.push(line);
		if (!/^### B\d+/.test(line)) continue;
		let end = i + 1;
		while (end < lines.length && !/^#+ /.test(lines[end] ?? "")) end++;
		const block = lines.slice(i + 1, end);
		const has = (re: RegExp) => block.some((l) => re.test(l));
		if (!has(/^[ \t]*-[ \t]*\*\*Settled at/)) out.push(SETTLED_BULLET);
		if (!has(/^[ \t]*-[ \t]*\*\*Restated in/))
			out.push(seenEntry ? NO_POINTER : pointer(1));
		seenEntry = true;
	}
	return out.join("\n");
};

export const ADMISSIONS = "docs/doc-map-admissions.json";

export const writeAdmissions = (data: Record<string, unknown>) =>
	write(ADMISSIONS, JSON.stringify(data, null, 2));

export const admissionsFor = (body: string) => {
	const out: Record<string, unknown> = {};
	for (const [, id = ""] of body.matchAll(/^### (B\d+)/gm))
		out[id] = {
			settledAt: 1,
			confirmed: "A",
			commentUrl: "https://github.com/owner/repo/issues/1#issuecomment-1",
		};
	return out;
};

export const CLASSES = "docs/doc-map-classes.json";

export const classesFor = (rows: string[]) => {
	const out: Record<string, unknown> = {};
	for (const line of rows)
		for (const [, token = ""] of (line.split("|")[1] || "").matchAll(
			/`([^`]+)`/g,
		))
			out[token.trim().replace(/\*\*$/, "*")] = {
				section: "Docs",
				class: "source-of-truth",
				classQualifier: null,
				role: null,
				route: null,
				consumes: null,
				...(/\.(md|html)$/.test(token.trim()) ? { reader: "agent" } : {}),
			};
	return out;
};

export const writeClasses = (data: Record<string, unknown>) => {
	const sorted: Record<string, unknown> = {};
	for (const key of Object.keys(data).sort()) sorted[key] = data[key];
	write(CLASSES, `${JSON.stringify(sorted, null, "\t")}\n`);
};

export const writeMap = (
	rows: string[],
	sectionB = "",
	opts: { rawEntries?: boolean } = {},
) => {
	const stated = /^### B\d+/m.test(sectionB)
		? sectionB
		: [sectionB, BASELINE_ENTRY].filter(Boolean).join("\n\n");
	const body = opts.rawEntries ? stated : withSettled(stated);
	write(MAP, mapDoc(rows, body));
	const first = body.match(/^### (B\d+)/m)?.[1];
	if (first)
		writeRestatements({ [first]: { paths: [{ path: "docs/notes.md" }] } });
	else git("add", "--", MAP);
	writeSuperseded({});
	writeHighWater();
	writeAdmissions(admissionsFor(body));
	writeRetiredVocabulary({});
	writeClasses(classesFor(rows));
};

export const check = (env: Record<string, string> = {}, ...args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		cwd: repo,
		env: {
			...process.env,
			CLAUDE_CONFIG_DIR: path.join(repo, ".git", "claude-config"),
			WFC_SCRIPT_ROOT: bareCoreRoot(),
			...env,
		},
	});
	return { status: r.status, stdout: r.stdout, out: `${r.stdout}${r.stderr}` };
};

export const bareGenerator = `node ${bareCoreRoot()}/scripts/generate-doc-map-section-a.js`;

export const baselineRows = [row(MAP), row("docs/notes.md"), row("CLAUDE.md")];

const withRepo = <T>(dir: string, fn: () => T): T => {
	const prev = repo;
	repo = dir;
	try {
		return fn();
	} finally {
		repo = prev;
	}
};

const initBase = () => {
	git("init", "-q", ".");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "test");
	track("docs/notes.md");
	track("CLAUDE.md");
};

const template = defineTemplate((dir) => withRepo(dir, initBase));

const onBase = (dir: string, steps: () => void): void => {
	template.instantiate(dir);
	withRepo(dir, steps);
};

export const graceTemplate = defineTemplate({
	"fresh-uncovered-file": (dir) =>
		onBase(dir, () => {
			writeMap(baselineRows);
			track("docs/fresh.md");
			commit("add fresh file", 0);
		}),
	"stale-uncovered-file": (dir) =>
		onBase(dir, () => {
			writeMap(baselineRows);
			track("docs/fresh.md");
			commit("add fresh file", 8);
		}),
	"fresh-dead-row": (dir) =>
		onBase(dir, () => {
			writeMap([...baselineRows, row("docs/ghost.md")]);
			commit("add ghost row", 0);
		}),
	"stale-dead-row": (dir) =>
		onBase(dir, () => {
			writeMap([...baselineRows, row("docs/ghost.md")]);
			commit("add ghost row", 8);
		}),
	"stale-present-untracked": (dir) =>
		onBase(dir, () => {
			writeMap([...baselineRows, row("docs/pending.md")]);
			commit("add pending row", 8);
			write("docs/pending.md", "pending\n");
		}),
	"stale-genuine-delete": (dir) =>
		onBase(dir, () => {
			writeMap([...baselineRows, row("docs/removed.md")]);
			track("docs/removed.md");
			commit("add removed file and its row", 8);
			git("rm", "-q", "--", "docs/removed.md");
		}),
});

export const useGrace = (variant: string) => {
	fs.rmSync(repo, { recursive: true, force: true });
	repo = mkScratchDir("doc-map-grace-");
	graceTemplate.instantiate(repo, variant);
};

export const repoPerCase = () => {
	beforeEach(() => {
		repo = mkScratchDir("doc-map-test-");
		template.instantiate(repo);
	});
	afterEach(() => {
		if (repo) fs.rmSync(repo, { recursive: true, force: true });
	});
};

export const shedBullet = (issue: number, tail = "") =>
	`  - **#${issue}**, 20 August 2026 — **−10 B**: a shed.${tail}`;

export const shedLedger = (...bullets: string[]) =>
	["- **Sheds paid, most recent first:**", ...bullets].join("\n");

export const poolTranche = {
	base: (sectionB: string) => {
		track("CLAUDE.md", "pool\n");
		writeMap(baselineRows, sectionB);
		commit("base");
	},
	growPool: (extra: number) => track("CLAUDE.md", `pool\n${"x".repeat(extra)}`),
	verdict: " **Trigger:** none nameable — no matcher reaches it.",
};
