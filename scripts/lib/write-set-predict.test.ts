// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { present } from "./present-testkit.ts";
import { bodyHash, readEntry, writeEntry } from "./write-set-cache.js";
import {
	DOC_MAP_HINT,
	pathsNamedIn,
	predict,
	predictKey,
	storeProvisional,
} from "./write-set-predict.js";

let root: string;

const buildTracked = (files: string[]) => ({ ok: true as const, files });

const REPO = [
	"docs/doc-map.md",
	"docs/reference-roadmap.html",
	"docs/roadmap-digest.md",
	"scripts/pick-next.js",
];

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "write-set-predict-"));
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("predict", () => {
	it("names the tracked paths the body backticks, and nothing else", () => {
		const r = predict(
			{ number: 1, body: "touch `scripts/pick-next.js` and `nowhere.js`" },
			buildTracked(REPO),
		);
		expect(r).toEqual({
			ok: true,
			why: null,
			writeSet: ["scripts/pick-next.js"],
			predictedSize: "small",
		});
	});

	it("adds docs/doc-map.md wherever a body names a §B entry", () => {
		expect(
			predict({ number: 1, body: "register it in §B7" }, buildTracked(REPO)),
		).toMatchObject({ writeSet: ["docs/doc-map.md"] });
	});

	it("adds the digest wherever the roadmap is written, since roadmap-edit regenerates it", () => {
		expect(
			predict(
				{ number: 1, body: "edit `docs/reference-roadmap.html`" },
				buildTracked(REPO),
			),
		).toMatchObject({
			writeSet: ["docs/reference-roadmap.html", "docs/roadmap-digest.md"],
		});
	});

	it("adds the roadmap wherever only the digest is named, the pair being one unit", () => {
		expect(
			predict(
				{ number: 1, body: "edit `docs/roadmap-digest.md`" },
				buildTracked(REPO),
			),
		).toMatchObject({
			writeSet: ["docs/reference-roadmap.html", "docs/roadmap-digest.md"],
		});
	});

	it("refuses a wayfinder:map issue, whose substrate is its own body, predicting no write set", () => {
		const r = predict(
			{
				number: 1,
				body: "see `scripts/pick-next.js`",
				labels: ["wayfinder:map"],
			},
			buildTracked(REPO),
		);
		expect(r.ok).toBe(false);
		expect(r.why).toMatch(/wayfinder:map/);
		expect(r.writeSet).toEqual([]);
	});

	it("refuses where git could not list the tree, rather than naming files that may not exist", () => {
		const r = predict(
			{ number: 1, body: "`scripts/pick-next.js`" },
			{
				ok: false,
				error: "not a repository",
			},
		);
		expect(r.ok).toBe(false);
		expect(r.why).toMatch(/git could not list the tree/);
	});

	it("predicts an empty write-set for a body naming no file, which is an answer", () => {
		expect(
			predict({ number: 1, body: "just prose" }, buildTracked(REPO)),
		).toEqual({
			ok: true,
			why: null,
			writeSet: [],
			predictedSize: "small",
		});
	});

	it("resolves a bare filename by unique suffix, the way bodies write one", () => {
		expect(pathsNamedIn("run `pick-next.js`", REPO)).toEqual([
			"scripts/pick-next.js",
		]);
	});
});

describe("the size guess's thresholds", () => {
	const fixtureFiles = Array.from({ length: 8 }, (_, i) => `src/f${i}.js`);
	const sizeOf = ({
		bodyLength,
		pathCount,
		sectionCount,
	}: {
		bodyLength: number;
		pathCount: number;
		sectionCount: number;
	}) => {
		const body = (
			"## s\n".repeat(sectionCount) +
			fixtureFiles
				.slice(0, pathCount)
				.map((f) => `\`${f}\``)
				.join(" ")
		).padEnd(bodyLength, "x");
		return predict({ number: 1, body }, buildTracked(fixtureFiles))
			.predictedSize;
	};

	it("calls a short, low-path, headerless body small", () => {
		expect(sizeOf({ bodyLength: 50, pathCount: 2, sectionCount: 0 })).toBe(
			"small",
		);
	});

	it("calls it large on path count alone", () => {
		expect(sizeOf({ bodyLength: 50, pathCount: 7, sectionCount: 0 })).toBe(
			"large",
		);
	});

	it("calls it large on body length alone", () => {
		expect(sizeOf({ bodyLength: 12_000, pathCount: 0, sectionCount: 0 })).toBe(
			"large",
		);
	});

	it("calls it large on section count alone", () => {
		expect(sizeOf({ bodyLength: 50, pathCount: 0, sectionCount: 5 })).toBe(
			"large",
		);
	});

	it("calls anything between the two floors medium", () => {
		expect(sizeOf({ bodyLength: 5000, pathCount: 1, sectionCount: 0 })).toBe(
			"medium",
		);
		expect(sizeOf({ bodyLength: 50, pathCount: 3, sectionCount: 0 })).toBe(
			"medium",
		);
		expect(sizeOf({ bodyLength: 50, pathCount: 0, sectionCount: 1 })).toBe(
			"medium",
		);
	});
});

describe("predict's predictedSize", () => {
	it("reads large off a many-section body naming several files", () => {
		const body =
			"## One\ntouch `docs/doc-map.md`\n## Two\ntouch `scripts/pick-next.js`\n" +
			"## Three\nmore\n## Four\nmore\n## Five\nmore prose";
		const r = predict({ number: 1, body }, buildTracked(REPO));
		expect(r.predictedSize).toBe("large");
	});

	it("reads medium off a short body with one or two headers", () => {
		const body = "## One\ntouch `docs/doc-map.md`\nmore prose";
		const r = predict({ number: 1, body }, buildTracked(REPO));
		expect(r.predictedSize).toBe("medium");
	});
});

describe("storeProvisional", () => {
	const issue = {
		number: 7,
		title: "Pre-warm the cache",
		body: "edit `scripts/pick-next.js`",
	};

	it("refuses an issue carrying no number, rather than storing an unaddressable entry (mantahostels#1464)", () => {
		const r = storeProvisional(
			root,
			{ ...issue, number: undefined },
			buildTracked(REPO),
		);
		expect(r.ok).toBe(false);
		expect(r.why).toMatch(/no number/);
	});

	it("stores the prediction under the body's own key, flagged provisional", () => {
		expect(storeProvisional(root, issue, buildTracked(REPO)).ok).toBe(true);
		const e = present(readEntry(root, 7));
		expect(e.provisional).toBe(true);
		expect(e.bodyHash).toBe(bodyHash(issue.body));
		expect(e.writeSet).toEqual(["scripts/pick-next.js"]);
	});

	it("carries no size, because a grep cannot judge one", () => {
		storeProvisional(root, issue, buildTracked(REPO));
		expect(present(readEntry(root, 7)).sizeBand).toBeNull();
	});

	it("carries a predicted size alongside, never inside `sizeBand`", () => {
		storeProvisional(root, issue, buildTracked(REPO));
		const e = present(readEntry(root, 7));
		expect(e.sizeBand).toBeNull();
		expect(e.predictedSize).toBe("small");
	});

	it("stores the key of the rule and title it was derived under (#7501)", () => {
		storeProvisional(root, issue, buildTracked(REPO));
		expect(present(readEntry(root, 7)).predictKey).toBe(predictKey(issue));
	});

	it("uses the title as the gist, which is the only one available unread", () => {
		storeProvisional(root, issue, buildTracked(REPO));
		expect(present(readEntry(root, 7)).gist).toBe("Pre-warm the cache");
	});

	it("records only the predicted paths git tracks now, so a rename stays detectable", () => {
		storeProvisional(
			root,
			{ ...issue, body: "edit `scripts/pick-next.js` and §B7" },
			buildTracked(["scripts/pick-next.js"]),
		);
		const e = present(readEntry(root, 7));
		expect(e.writeSet).toEqual(["docs/doc-map.md", "scripts/pick-next.js"]);
		expect(e.trackedAtDerive).toEqual(["scripts/pick-next.js"]);
	});

	it("discards a superseded band read's size even where the body is unchanged", () => {
		writeEntry(root, {
			issue: 7,
			bodyHash: bodyHash(issue.body),
			writeSet: ["scripts/gone.js"],
			trackedAtDerive: ["scripts/gone.js"],
			sizeBand: "small",
			gist: "an agent's line",
		});
		storeProvisional(root, issue, buildTracked(REPO));
		const e = present(readEntry(root, 7));
		expect(e.sizeBand).toBeNull();
		expect(e.gist).toBe("Pre-warm the cache");
		expect(e.writeSet).toEqual(["scripts/pick-next.js"]);
		expect(e.provisional).toBe(true);
	});

	it("discards them where the body changed, since they describe prose that is gone", () => {
		writeEntry(root, {
			issue: 7,
			bodyHash: bodyHash("an older body"),
			writeSet: ["scripts/pick-next.js"],
			sizeBand: "S",
			gist: "an agent's line",
		});
		storeProvisional(root, issue, buildTracked(REPO));
		const e = present(readEntry(root, 7));
		expect(e.sizeBand).toBeNull();
		expect(e.gist).toBe("Pre-warm the cache");
	});

	it("reports why rather than storing, where no prediction may be made", () => {
		const r = storeProvisional(
			root,
			{ ...issue, labels: ["wayfinder:map"] },
			buildTracked(REPO),
		);
		expect(r.ok).toBe(false);
		expect(readEntry(root, 7)).toBeNull();
	});

	it("reports an unwritable store rather than throwing, so selection still runs", () => {
		fs.mkdirSync(path.join(root, ".claude", "tmp", "markers"), {
			recursive: true,
		});
		fs.writeFileSync(
			path.join(root, ".claude", "tmp", "markers", ".pick-next"),
			"not a directory",
		);
		const r = storeProvisional(root, issue, buildTracked(REPO));
		expect(r.ok).toBe(false);
		expect(r.why).toBeTruthy();
	});
});

describe("pathsNamedIn", () => {
	it("ignores a directory, which git never lists", () => {
		expect(
			pathsNamedIn("everything under `scripts/lib`", ["scripts/lib/gh.js"]),
		).toEqual([]);
	});

	it("prefers an exact tracked path over the files nested beneath it", () => {
		const files = ["README.md", "app/README.md", "docs/README.md"];
		expect(pathsNamedIn("rewrite `README.md`", files)).toEqual(["README.md"]);
	});

	it("ignores an ambiguous filename rather than guessing which file it meant", () => {
		expect(
			pathsNamedIn("rewrite `index.ts`", ["a/index.ts", "b/index.ts"]),
		).toEqual([]);
	});

	it("matches only on a path boundary, never mid-filename", () => {
		expect(pathsNamedIn("rewrite `a.js`", ["scripts/data.js"])).toEqual([]);
	});

	it("finds a path inside a backticked command line", () => {
		expect(
			pathsNamedIn("run `node scripts/a.js --json`", ["scripts/a.js"]),
		).toEqual(["scripts/a.js"]);
	});

	it("reads a bare command word as a command, never the one shim of that name (#7302)", () => {
		const files = ["tools/belt/gh", "tools/shim/run"];
		expect(pathsNamedIn("`x=pr; gh $x create`", files)).toEqual([]);
		expect(pathsNamedIn("`belt/gh`", files)).toEqual(["tools/belt/gh"]);
	});
});

describe("predict's bare module names", () => {
	const libFiles = [
		"lib/word-parse.js",
		"lib/escape-guard.js",
		"lib/escape-guard.test.ts",
		"lib/dup-name.js",
		"other/dup-name.mts",
	];

	it("names the library a guard-only body's title cites bare (#7302)", () => {
		expect(
			predict(
				{
					number: 1,
					title: "word-parse settles no word through a default",
					body: "Pin the row in `escape-guard.test.ts`.",
				},
				buildTracked(libFiles),
			),
		).toMatchObject({
			writeSet: ["lib/escape-guard.test.ts", "lib/word-parse.js"],
		});
	});

	it("names a library the body cites bare as well as the title", () => {
		expect(
			predict(
				{ number: 1, body: "word-parse misreads it; pin it in a test" },
				buildTracked(libFiles),
			),
		).toMatchObject({ writeSet: ["lib/word-parse.js"] });
	});

	it("skips a name two modules share, and a name glued to an extension or path", () => {
		expect(
			predict(
				{
					number: 1,
					body: "dup-name, see docs/escape-guard and word-parse.test, re-land",
				},
				buildTracked(libFiles),
			),
		).toMatchObject({ writeSet: [] });
	});
});

describe("DOC_MAP_HINT", () => {
	it("keeps out a bare B45 and a plain doc-map mention", () => {
		expect(DOC_MAP_HINT.test("the entry is B45")).toBe(false);
		expect(DOC_MAP_HINT.test("mentions docs/doc-map.md as context")).toBe(
			false,
		);
	});

	it("flags an unnumbered §B entry, which is how a new entry is always written", () => {
		expect(DOC_MAP_HINT.test("writes its `docs/doc-map.md` §B entry")).toBe(
			true,
		);
	});
});
