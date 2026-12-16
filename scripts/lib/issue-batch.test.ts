// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GH_GRAPHQL_NO_REPO, GH_NOT_FOUND } from "./gh-fake.ts";
import { installGhStubServer } from "./gh-stub.ts";
import { readIssueNodes, readIssueNodesAsync } from "./issue-batch.mts";

interface Fixture {
	missing?: number[];
	failCalls?: number[];
	noRepo?: boolean;
	unnamed?: boolean;
	callError?: string;
}

const HANDLER = String.raw`const fs = require("node:fs");
const path = require("node:path");
const fx = JSON.parse(fs.readFileSync(path.join(env.GH_STUB_DIR, "fixture.json"), "utf8"));
const log = path.join(env.GH_STUB_DIR, "calls.jsonl");
const field = (k) => argv.find((a) => a.startsWith(k + "=")).slice(k.length + 1);
const query = field("query");
fs.appendFileSync(log, JSON.stringify({ args: argv, query }) + "\n");
const call = fs.readFileSync(log, "utf8").trim().split("\n").length;
const answer = (a) => { out(a.stdout); err(a.stderr); exit(a.status); };
if ((fx.failCalls || []).includes(call)) return answer(${JSON.stringify(GH_NOT_FOUND)});
if (fx.noRepo) return answer(${JSON.stringify(GH_GRAPHQL_NO_REPO)});
const repository = fx.unnamed ? {} : { nameWithOwner: field("owner") + "/" + field("name") };
const errors = [];
for (const [, n] of query.matchAll(/i(\d+): issue\(number: (\d+)\) \{ title \}/g)) {
  if ((fx.missing || []).includes(Number(n))) {
    repository["i" + n] = null;
    errors.push({ type: "NOT_FOUND", path: ["repository", "i" + n], message: "Could not resolve to an Issue with the number of " + n + "." });
  } else repository["i" + n] = { title: "issue " + n };
}
if (fx.callError) errors.push({ type: "RATE_LIMITED", message: fx.callError });
const body = JSON.stringify({ data: { repository }, ...(errors.length ? { errors } : {}) });
if (errors.length) { out(body); err("gh: " + errors[0].message + "\n"); exit(1); }
out(body);
`;

const stubGh = installGhStubServer(HANDLER);

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "issue-batch-"));
	vi.stubEnv("WFC_GH", stubGh(dir).gh);
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

const setUp = (fx: Fixture) =>
	fs.writeFileSync(path.join(dir, "fixture.json"), JSON.stringify(fx));

const calls = (): { args: string[]; query: string }[] => {
	const log = path.join(dir, "calls.jsonl");
	return fs.existsSync(log)
		? fs
				.readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l))
		: [];
};

const OPTS = { fields: "title", chunk: 2 };

describe("readIssueNodes (#7901)", () => {
	it("reads one call a chunk, aliasing each issue, and returns its node in order", () => {
		setUp({});
		const reads = readIssueNodes("o/r", [3, 4, 5], OPTS);
		expect(reads).toEqual([
			{
				number: 3,
				read: { ok: true, self: "o/r", node: { title: "issue 3" }, errors: [] },
			},
			{
				number: 4,
				read: { ok: true, self: "o/r", node: { title: "issue 4" }, errors: [] },
			},
			{
				number: 5,
				read: { ok: true, self: "o/r", node: { title: "issue 5" }, errors: [] },
			},
		]);
		expect(calls().map((c) => c.query)).toEqual([
			"query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { nameWithOwner i3: issue(number: 3) { title } i4: issue(number: 4) { title } } }",
			"query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { nameWithOwner i5: issue(number: 5) { title } } }",
		]);
	});

	it("passes gh's repository placeholders as typed fields, and a plain name as a string", () => {
		setUp({});
		readIssueNodes("{owner}/{repo}", [1], OPTS);
		readIssueNodes("o/r", [1], OPTS);
		const [placeholder, plain] = calls().map((c) => c.args);
		expect(placeholder).toEqual(
			expect.arrayContaining(["-F", "owner={owner}", "-F", "name={repo}"]),
		);
		expect(plain).toEqual(
			expect.arrayContaining(["-f", "owner=o", "-f", "name=r"]),
		);
	});

	it("keeps the answer's data where gh exits non-zero, giving a missing issue a null node and only its own error", () => {
		setUp({ missing: [4] });
		const reads = readIssueNodes("o/r", [3, 4], OPTS);
		expect(reads[0]?.read).toEqual({
			ok: true,
			self: "o/r",
			node: { title: "issue 3" },
			errors: [],
		});
		expect(reads[1]?.read).toMatchObject({
			ok: true,
			node: null,
			errors: [{ type: "NOT_FOUND", path: ["repository", "i4"] }],
		});
	});

	it("gives every issue an error that names no issue", () => {
		setUp({ callError: "API rate limit exceeded for user ID 1." });
		for (const { read } of readIssueNodes("o/r", [3, 4], OPTS))
			expect(read).toMatchObject({
				ok: true,
				errors: [{ message: "API rate limit exceeded for user ID 1." }],
			});
	});

	it("reads every issue of a chunk whose call gave no answer as that call's failure, and reads the next chunk", () => {
		setUp({ failCalls: [1] });
		const reads = readIssueNodes("o/r", [3, 4, 5], OPTS);
		for (const n of [0, 1])
			expect(reads[n]?.read).toMatchObject({
				ok: false,
				error: expect.stringContaining(GH_NOT_FOUND.stderr.trim()),
				reason: "broken",
				cause: expect.anything(),
			});
		expect(reads[2]?.read).toMatchObject({
			ok: true,
			node: { title: "issue 5" },
		});
	});

	for (const fx of [{ noRepo: true }, { unnamed: true }])
		it(`reads an answer naming no repository (${Object.keys(fx)[0]}) as a failure, never as missing issues`, () => {
			setUp(fx);
			expect(readIssueNodes("o/r", [3], OPTS)[0]?.read).toMatchObject({
				ok: false,
			});
		});
});

describe("readIssueNodesAsync (#7901)", () => {
	it("reads as the sync reader does", async () => {
		setUp({ missing: [4] });
		const reads = await readIssueNodesAsync("o/r", [3, 4, 5], OPTS);
		expect(reads.map((r) => r.read.ok && r.read.node)).toEqual([
			{ title: "issue 3" },
			null,
			{ title: "issue 5" },
		]);
		expect(calls()).toHaveLength(2);
	});

	it("asks a failed chunk once more only where retry is set", async () => {
		setUp({ failCalls: [1] });
		const once = await readIssueNodesAsync("o/r", [3], OPTS);
		expect(once[0]?.read.ok).toBe(false);
		fs.rmSync(path.join(dir, "calls.jsonl"));
		const retried = await readIssueNodesAsync("o/r", [3], {
			...OPTS,
			retry: true,
		});
		expect(retried[0]?.read).toMatchObject({
			ok: true,
			node: { title: "issue 3" },
		});
		expect(calls()).toHaveLength(2);
	});

	it("keeps the second failure where the retry fails too", async () => {
		setUp({ failCalls: [1, 2] });
		const reads = await readIssueNodesAsync("o/r", [3], {
			...OPTS,
			retry: true,
		});
		expect(reads[0]?.read).toMatchObject({ ok: false });
		expect(calls()).toHaveLength(2);
	});
});
