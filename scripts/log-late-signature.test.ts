// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installGhStubServer } from "./lib/gh-stub.ts";
import {
	committedRepoTemplate,
	defineTemplate,
	emptyRepoTemplate,
} from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "log-late-signature.js");
const SESSION = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const unborn = defineTemplate(emptyRepoTemplate);
const committed = defineTemplate(committedRepoTemplate);

const serveGh = installGhStubServer(`const fs = require("node:fs");
const at = (f) => require("node:path").join(env.GH_STUB_DIR, f);
if (argv[0] === "issue" && argv[1] === "view") out(JSON.stringify({ body: fs.readFileSync(at("body"), "utf8") }));
else if (argv[0] === "issue" && argv[1] === "edit" && fs.existsSync(at("edit-fails"))) { err("HTTP 502: bad gateway\\n"); exit(1); }
else if (argv[0] === "issue" && argv[1] === "edit") { fs.writeFileSync(at("body"), stdin); fs.appendFileSync(at("edits"), argv.join(" ") + "\\n"); }
else { err("unrouted: " + argv.join(" ") + "\\n"); exit(1); }
`);

let dir = "";
let repo = "";
let seat = "";
let ghEnv: Record<string, string> = {};
const at = (f: string) => path.join(dir, f);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "late-sig-"));
	repo = path.join(dir, "repo");
	seat = path.join(dir, "home", ".claude");
	unborn.instantiate(repo);
	const proj = path.join(seat, "projects", "-x");
	fs.mkdirSync(proj, { recursive: true });
	fs.writeFileSync(
		path.join(proj, `${SESSION}.jsonl`),
		`${JSON.stringify({
			type: "user",
			uuid: "u1",
			message: {
				content: [
					{
						type: "tool_result",
						tool_use_id: "t1",
						content: "lander dropped q/7",
					},
				],
			},
		})}\n`,
	);
	fs.writeFileSync(at("body"), "The lander drops refs.\n");
	ghEnv = serveGh(dir).env;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const runWith = (args: string[]) =>
	runInProcess(SCRIPT, args, {
		env: {
			...process.env,
			...ghEnv,
			CLAUDE_CONFIG_DIR: seat,
			CLAUDE_PROJECT_DIR: repo,
			WFC_REPO_ROOT: repo,
		},
		cwd: repo,
	});

const run = (pattern: string) => {
	const sig = path.join(dir, "sig.json");
	fs.writeFileSync(
		sig,
		JSON.stringify({
			signature: { kind: "regex", pattern, scope: "main" },
			prediction: "no more drops",
			case: { session: SESSION, line: 1 },
		}),
	);
	return runWith([
		"--issue",
		"acme/widgets#7",
		"--filed-at",
		"2026-11-01T00:00:00Z",
		"--fault-signature",
		sig,
	]);
};
const log = () => path.join(repo, "docs", "data", "outcome-signatures.jsonl");

describe("log-late-signature.js", () => {
	it("logs a matching signature late", () => {
		const r = run("lander dropped q/\\d");
		expect(r.status).toBe(0);
		expect(JSON.parse(fs.readFileSync(log(), "utf8"))).toMatchObject({
			issue: "acme/widgets#7",
			filedAt: "2026-11-01T00:00:00Z",
			late: true,
			case: { session: SESSION, line: 1 },
		});
	});

	it("marks the ticket with the label and the line in its body section", () => {
		expect(run("lander dropped q/\\d").status).toBe(0);
		expect(fs.readFileSync(at("edits"), "utf8")).toContain(
			"--add-label fault-signature",
		);
		const body = fs.readFileSync(at("body"), "utf8");
		expect(body).toMatch(/^The lander drops refs\.\n\n## Fault signature\n/);
		const { issue: _, ...rest } = JSON.parse(fs.readFileSync(log(), "utf8"));
		expect(body).toContain(`\`\`\`json\n${JSON.stringify(rest)}\n\`\`\``);
	});

	it("replaces a section already in the body, keeping the text after it", () => {
		fs.writeFileSync(
			at("body"),
			'Top.\n\n## Fault signature\n\n```json\n{"old":true}\n```\n\nStandalone: kept.\n',
		);
		expect(run("lander dropped q/\\d").status).toBe(0);
		const body = fs.readFileSync(at("body"), "utf8");
		expect(body).not.toContain('"old"');
		expect(body.match(/## Fault signature/g)).toHaveLength(1);
		expect(body).toMatch(
			/^Top\.\n\n## Fault signature\n[\s\S]*\n\nStandalone: kept\.\n$/,
		);
	});

	const seed = (...rows: object[]) => {
		fs.mkdirSync(path.dirname(log()), { recursive: true });
		fs.writeFileSync(log(), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
	};

	it("supersedes the ticket's null lines, keeping every other issue's", () => {
		const other = { issue: "acme/widgets#8", signature: null, why: "x" };
		seed({ issue: "acme/widgets#7", signature: null, why: "none yet" }, other, {
			issue: "acme/widgets#7",
			signature: null,
			why: "still none",
		});
		expect(run("lander dropped q/\\d").status).toBe(0);
		const lines = fs.readFileSync(log(), "utf8").trimEnd().split("\n");
		expect(lines).toHaveLength(2);
		expect(JSON.parse(lines[0])).toEqual(other);
		expect(JSON.parse(lines[1])).toMatchObject({
			issue: "acme/widgets#7",
			late: true,
			signature: { pattern: "lander dropped q/\\d" },
		});
	});

	it("refuses a ticket that already has a signature, logging and marking nothing", () => {
		const held = {
			issue: "acme/widgets#7",
			signature: { kind: "regex", pattern: "old", scope: "main" },
		};
		seed(held);
		const r = run("lander dropped q/\\d");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("already has a signature logged");
		expect(fs.readFileSync(log(), "utf8")).toBe(`${JSON.stringify(held)}\n`);
		expect(fs.existsSync(at("edits"))).toBe(false);
	});

	const writeSig = (pattern: string) => {
		const sig = path.join(dir, "sig.json");
		fs.writeFileSync(
			sig,
			JSON.stringify({
				signature: { kind: "regex", pattern, scope: "main" },
				prediction: "no more drops",
				case: { session: SESSION, line: 1 },
			}),
		);
		return sig;
	};

	it.each([
		[
			"a late signature",
			() => [
				"--issue",
				"acme/widgets#7",
				"--filed-at",
				"2026-11-01T00:00:00Z",
				"--fault-signature",
				writeSig("lander dropped q/\\d"),
			],
		],
		[
			"--resign",
			() => [
				"--resign",
				"acme/widgets#7",
				"--fault-signature",
				writeSig("lander dropped q/\\d"),
			],
		],
		["--restore", () => ["--restore", "acme/widgets#7"]],
	])(
		"refuses %s in a cut-over main checkout before marking or logging anything, naming the cut — paired with 'logs a matching signature late' (#7866 (the signature log written where its commit is refused))",
		(_, args) => {
			fs.rmSync(repo, { recursive: true });
			committed.instantiate(repo);
			const r = runWith(args());
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("which takes no commits");
			expect(r.stderr).toContain("session-checkout.js cut");
			expect(fs.existsSync(log())).toBe(false);
			expect(fs.existsSync(at("edits"))).toBe(false);
		},
	);

	it("--resign replaces the held line in place, keeping its filing date and marking the body", () => {
		const other = { issue: "acme/widgets#8", signature: null, why: "x" };
		seed(
			{
				issue: "acme/widgets#7",
				filedAt: "2026-10-01T00:00:00Z",
				signature: { kind: "regex", pattern: "old", scope: "main" },
				baseline: { count: 4, sessions: 9 },
				late: true,
			},
			other,
		);
		const r = runInProcess(
			SCRIPT,
			[
				"--resign",
				"acme/widgets#7",
				"--fault-signature",
				writeSig("lander dropped q/\\d"),
			],
			{
				env: {
					...process.env,
					...ghEnv,
					CLAUDE_CONFIG_DIR: seat,
					CLAUDE_PROJECT_DIR: repo,
					WFC_REPO_ROOT: repo,
					WFC_NOW: "2026-12-13T08:00:00.000Z",
				},
				cwd: repo,
			},
		);
		expect(r.status).toBe(0);
		const lines = fs.readFileSync(log(), "utf8").trimEnd().split("\n");
		expect(lines).toHaveLength(2);
		const line = JSON.parse(lines[0]);
		expect(line).toMatchObject({
			issue: "acme/widgets#7",
			filedAt: "2026-10-01T00:00:00Z",
			late: true,
			signature: { pattern: "lander dropped q/\\d" },
		});
		expect(line).not.toHaveProperty("baseline");
		expect(line.resignedAt).toBe("2026-12-13T08:00:00.000Z");
		expect(JSON.parse(lines[1])).toEqual(other);
		const { issue: _, ...rest } = line;
		expect(fs.readFileSync(at("body"), "utf8")).toContain(JSON.stringify(rest));
	});

	it("--resign refuses a ticket with no signature logged, naming the late route", () => {
		const r = runWith([
			"--resign",
			"acme/widgets#7",
			"--fault-signature",
			writeSig("lander dropped q/\\d"),
		]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("no signature logged to re-sign");
		expect(fs.existsSync(at("edits"))).toBe(false);
	});

	it("--resign refuses a signature that misses its case, keeping the held line", () => {
		const held = {
			issue: "acme/widgets#7",
			filedAt: "2026-10-01T00:00:00Z",
			signature: { kind: "regex", pattern: "old", scope: "main" },
		};
		seed(held);
		const r = runWith([
			"--resign",
			"acme/widgets#7",
			"--fault-signature",
			writeSig("never said"),
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("does not match its case");
		expect(fs.readFileSync(log(), "utf8")).toBe(`${JSON.stringify(held)}\n`);
		expect(fs.existsSync(at("edits"))).toBe(false);
	});

	it("logs nothing where the ticket cannot be marked", () => {
		fs.writeFileSync(at("edit-fails"), "");
		const r = run("lander dropped q/\\d");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("acme/widgets#7");
		expect(r.stderr).toContain("nothing was logged");
		expect(r.stderr).toContain("Run it again.");
		expect(fs.existsSync(log())).toBe(false);
	});

	it("--restore appends the line the body records, unchanged", () => {
		expect(run("lander dropped q/\\d").status).toBe(0);
		const original = fs.readFileSync(log(), "utf8");
		fs.rmSync(log());
		const r = runWith(["--restore", "acme/widgets#7"]);
		expect(r.status).toBe(0);
		expect(fs.readFileSync(log(), "utf8")).toBe(original);
	});

	it("--restore refuses a ticket whose section is gone, naming the late fallback", () => {
		const r = runWith(["--restore", "acme/widgets#7"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("unrecoverable");
		expect(r.stderr).toContain("--fault-signature");
		expect(fs.existsSync(log())).toBe(false);
	});

	it.each([
		[["--filed-at", "2026-11-01T00:00:00Z"], "--issue is <owner/name>#<n>."],
		[
			["--issue", "widgets#7", "--filed-at", "x", "--fault-signature", "f"],
			"--issue is <owner/name>#<n>.",
		],
		[
			[
				"--issue",
				"acme/widgets#7",
				"--filed-at",
				"soon",
				"--fault-signature",
				"f",
			],
			"--filed-at is the ticket's createdAt",
		],
		[
			["--issue", "acme/widgets#7", "--filed-at", "2026-11-01T00:00:00Z"],
			"--fault-signature is required.",
		],
		[
			["--restore", "acme/widgets#7", "--issue", "acme/widgets#7"],
			"--restore takes no other flag.",
		],
		[["--restore", "widgets#7"], "--restore is <owner/name>#<n>."],
		[
			["--resign", "acme/widgets#7", "--filed-at", "2026-11-01T00:00:00Z"],
			"--resign takes only --fault-signature.",
		],
		[["--resign", "acme/widgets#7"], "--fault-signature is required."],
		[
			["--resign", "widgets#7", "--fault-signature", "f"],
			"--resign is <owner/name>#<n>.",
		],
	])("refuses the command line %j with exit 2 and the usage", (args, why) => {
		const r = runWith(args);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`${why}`);
		expect(r.stderr).toContain("\n\nusage: node ");
		expect(fs.existsSync(log())).toBe(false);
		expect(fs.existsSync(at("edits"))).toBe(false);
	});

	it("refuses a signature that misses its case, logging nothing", () => {
		const r = run("never said");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("does not match its case");
		expect(r.stderr).not.toContain("usage:");
		expect(fs.existsSync(log())).toBe(false);
	});
});
