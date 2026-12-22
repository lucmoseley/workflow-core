// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	fixture,
	git,
	inProcess,
	removeFixtures,
	stage,
} from "./lib/check-in-process-testkit.ts";
import { asRecorded, GH_NOT_FOUND } from "./lib/gh-fake.ts";
import { installGhStubServer } from "./lib/gh-stub.ts";

const SCRIPT = path.join(__dirname, "confidence-outcomes-report.mts");
const REGISTER = ".claude/rulings/register.jsonl";

const ROUND = [
	"❓ **Q1** Which?",
	"(A) Keep it.",
	"Confidence: 80% (60% - 90%). A reason.",
	"(B) Drop it.",
	"Confidence: 20% (10% - 40%). A reason.",
	"Relation: rivals",
].join("\n");
const ASKED = "2026-11-01T00:00:00Z";

const serveGh = installGhStubServer(`const fs = require("node:fs");
const path = require("node:path");
const kind = argv[1] === "graphql" ? "batch" : "thread";
const file = path.join(env.GH_STUB_DIR, kind + ".json");
if (fs.existsSync(file)) {
	out(fs.readFileSync(file, "utf8"));
	exit(0);
}
err(${JSON.stringify(GH_NOT_FOUND.stderr)});
exit(${GH_NOT_FOUND.status});`);

let home: string;
let repo: string;
beforeEach(() => {
	repo = fixture({
		name: "adopter",
		build: (at) =>
			stage(
				at,
				".claude/workflow-core.json",
				JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
			),
	});
	home = path.dirname(repo);
	vi.stubEnv("HOME", home);
	vi.stubEnv("WFC_GH", serveGh(home).env.WFC_GH);
});
afterEach(() => {
	vi.unstubAllEnvs();
	removeFixtures();
});

function commitRulings(rows: readonly object[]) {
	stage(repo, REGISTER, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
	git(repo, "commit", "-qm", "rulings");
	git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
}

const RULING = {
	id: "R7-1",
	wordsKind: "accepted-option",
	date: "2026-11-02",
	source:
		"widgets#7 Q1 (A), https://github.com/acme/widgets/issues/7#issuecomment-1",
};

const answerWith = (kind: "batch" | "thread", answer: string) =>
	fs.writeFileSync(path.join(home, `${kind}.json`), answer);

const buildBatch = (hasNextPage: boolean, nodes: readonly object[]) =>
	JSON.stringify({
		data: {
			repository: {
				nameWithOwner: "acme/widgets",
				i7: { comments: { pageInfo: { hasNextPage }, nodes } },
			},
		},
	});

const report = () => inProcess(SCRIPT, [], repo);

describe("the confidence outcomes report", () => {
	it("prints the bands from the registers and the questions they answer", async () => {
		commitRulings([RULING]);
		answerWith("batch", buildBatch(false, [{ body: ROUND, createdAt: ASKED }]));
		const r = await report();
		expect(r.stderr).toContain("| 76-85 | 1 | 0 of 1");
		expect(r.stderr).toContain("1 registers and 1 issues read.");
		expect(r.exit).toBe(0);
	});

	it("reads a thread too long for one batch page in full", async () => {
		commitRulings([RULING]);
		answerWith("batch", buildBatch(true, []));
		answerWith(
			"thread",
			asRecorded("commentsPage", [[{ body: ROUND, created_at: ASKED }]]),
		);
		const r = await report();
		expect(r.stderr).toContain("| 76-85 | 1 | 0 of 1");
		expect(r.exit).toBe(0);
	});

	it("names an issue it could not read beside the counts from the rest", async () => {
		const other = { ...RULING, id: "R8-1", source: "widgets#8 Q1 (A)" };
		commitRulings([RULING, other]);
		answerWith("batch", buildBatch(false, [{ body: ROUND, createdAt: ASKED }]));
		const r = await report();
		expect(r.stderr).toContain("| 76-85 | 1 | 0 of 1");
		expect(r.stderr).toContain(
			"Unread, so missing from every count: acme/widgets#8 (",
		);
		expect(r.exit).toBe(0);
	});

	it("says how many register lines it could not parse", async () => {
		commitRulings([RULING]);
		fs.appendFileSync(path.join(repo, REGISTER), '{"id": "R8-1", torn\n');
		git(repo, "commit", "-qam", "torn");
		git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
		answerWith("batch", buildBatch(false, [{ body: ROUND, createdAt: ASKED }]));
		expect((await report()).stderr).toContain(
			"missing from every count: 1 rulings register lines (not JSON).",
		);
	});

	it("ends broken where it could read no issue", async () => {
		commitRulings([RULING]);
		const r = await report();
		expect(r.stderr).toContain(
			"Unread, so missing from every count: acme/widgets#7 (",
		);
		expect(r.exit).toBe(2);
	});

	it("ends broken, not skipped, where it could read no register", async () => {
		const r = await report();
		expect(r.stderr).toContain("repo's rulings register");
		expect(r.exit).toBe(2);
	});

	it("skips where no register holds an answered question", async () => {
		commitRulings([]);
		const r = await report();
		expect(r.stderr).toContain(
			"no register here holds an answered question to read.",
		);
		expect(r.exit).toBe(0);
	});
});
