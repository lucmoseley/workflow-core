// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	cutGateScript,
	registerTempCleanup,
	stagedRepo,
} from "./lib/precommit-gate-harness.js";
import { runInProcess } from "./lib/run-in-process.js";
import {
	ADOPTER,
	buildAnswering,
	IN_REPO,
	LOCK,
	NOTICES,
	RECORD,
	runUpstream,
	SCRIPT,
	SIDECAR,
	SKILL,
	setUpVendoredRepo,
	sha256,
	temps,
	upstreamRoot,
} from "./lib/vendored-skills-testkit.ts";

setUpVendoredRepo();

const REPO = path.join(__dirname, "..");

const ENV = Object.fromEntries(
	Object.entries(process.env).filter(([k]) => !/^WFC_[A-Z0-9_]+_OFF$/.test(k)),
);

describe("the pre-commit upstream-record gate (#2394)", () => {
	const repoTemps = registerTempCleanup(afterEach);
	const lockBody = '{\n\t"version": 1,\n\t"skills": {}\n}\n';
	const noticesBody = "# Notices\n";
	const record = (lock: string, notices: string) =>
		`${JSON.stringify({ ranOn: "2026-10-22", sha256: { [LOCK]: sha256(lock), [NOTICES]: sha256(notices) }, licences: {} }, null, "\t")}\n`;
	const Upstream = `${ADOPTER} --upstream`;

	function runLimb(root: string, env: Record<string, string> = {}) {
		const r = spawnSync("sh", ["-e", "-c", cutGateScript("--covered")], {
			cwd: root,
			encoding: "utf8",
			env: { ...ENV, WFC_PLUGIN_ROOT: REPO, ...env },
		});
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	}

	const repo = (
		staged: Record<string, string>,
		committed: Record<string, string> = {},
	) =>
		stagedRepo(
			"upstream-record-",
			repoTemps,
			{ [SIDECAR]: "{}\n", ...committed },
			staged,
		);

	it("refuses a staged lock with no staged record, naming the command and the record to stage", () => {
		const r = runLimb(repo({ [LOCK]: lockBody, [NOTICES]: noticesBody }).root);
		expect(r.status).toBe(1);
		expect(r.out).toContain(Upstream);
		expect(r.out).toContain(`stage the ${RECORD}`);
	});

	it("passes a staged lock whose staged record matches it and the notices", () => {
		const r = runLimb(
			repo({
				[LOCK]: lockBody,
				[NOTICES]: noticesBody,
				[RECORD]: record(lockBody, noticesBody),
			}).root,
		);
		expect(r.status, r.out).toBe(0);
	});

	it.each([
		["the lock", record(`${lockBody} `, noticesBody), LOCK],
		["the notices", record(lockBody, "# Other notices\n"), NOTICES],
	])(
		"refuses a record written over a different %s, naming it",
		(_, body, named) => {
			const r = runLimb(
				repo({ [LOCK]: lockBody, [NOTICES]: noticesBody, [RECORD]: body }).root,
			);
			expect(r.status).toBe(1);
			expect(r.out).toContain(`over a different ${named}`);
			expect(r.out).toContain(Upstream);
		},
	);

	it("refuses a record that will not parse, naming the command", () => {
		const r = runLimb(
			repo({ [LOCK]: lockBody, [NOTICES]: noticesBody, [RECORD]: "{" }).root,
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("will not parse");
		expect(r.out).toContain(Upstream);
	});

	it("prints the in-repo command where the plugin root is the cwd (#2515)", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upstream-in-repo-"));
		temps.push(dir);
		for (const [rel, body] of [
			[SIDECAR, "{}\n"],
			[LOCK, lockBody],
			[NOTICES, noticesBody],
		])
			fs.writeFileSync(path.join(dir, path.basename(rel)), body);
		const r = runInProcess(SCRIPT, ["--covered", dir], { cwd: REPO, env: ENV });
		expect(r.status).toBe(1);
		expect(`${r.stdout}${r.stderr}`).toContain(`${IN_REPO} --upstream`);
	});

	it("reads the staged record, not the worktree's", () => {
		const { root } = repo({ [LOCK]: lockBody, [NOTICES]: noticesBody });
		fs.mkdirSync(path.join(root, ".agents"), { recursive: true });
		fs.writeFileSync(path.join(root, RECORD), record(lockBody, noticesBody));
		const r = runLimb(root);
		expect(r.status).toBe(1);
		expect(r.out).toContain(`${RECORD} is not staged`);
		expect(r.out).toContain(Upstream);
	});

	it("does not arm on a commit staging a vendored skill or the manifest with the lock unchanged", () => {
		const r = runLimb(
			repo(
				{
					".agents/skills/a/SKILL.md": SKILL,
					".agents/vendored-skill-edits.json": "{}\n",
				},
				{ [LOCK]: lockBody },
			).root,
		);
		expect(r.status, r.out).toBe(0);
		expect(r.out).not.toContain("--upstream");
	});

	it("owes no record where the index holds no manifest, as --upstream could never write one", () => {
		const { root, git } = repo({ [LOCK]: lockBody, [NOTICES]: noticesBody });
		git("rm", "-q", "--cached", "--", SIDECAR);
		const r = runLimb(root);
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("nothing vendored");
	});

	it("matches a record written over a CRLF worktree against the LF blobs staged from it", () => {
		const root = upstreamRoot("mattpocock/skills");
		const crlf = (rel: string) => {
			const file = path.join(root, rel);
			fs.writeFileSync(
				file,
				fs.readFileSync(file, "utf8").replace(/\n/g, "\r\n"),
			);
		};
		crlf(LOCK);
		crlf(NOTICES);
		runUpstream(root, buildAnswering(SKILL, path.join(root, "gh.log")), [
			"--write",
		]);
		const staged = fs.mkdtempSync(path.join(os.tmpdir(), "upstream-staged-"));
		temps.push(staged);
		for (const rel of [LOCK, NOTICES, RECORD, SIDECAR])
			fs.writeFileSync(
				path.join(staged, path.basename(rel)),
				fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n"),
			);
		const r = runInProcess(SCRIPT, ["--covered", staged, "--json"], {
			env: ENV,
		});
		expect(JSON.parse(r.stdout).outcome).toBe("OK");
	});

	it("owes no record for a commit deleting the lock", () => {
		const { root, git } = repo({}, { [LOCK]: lockBody });
		git("rm", "-q", "--", LOCK);
		const r = runLimb(root);
		expect(r.status, r.out).toBe(0);
	});

	it("stands down for one commit on WFC_UPSTREAM_RECORD_OFF, saying to name it on the Weakens: line", () => {
		const r = runLimb(repo({ [LOCK]: lockBody, [NOTICES]: noticesBody }).root, {
			WFC_UPSTREAM_RECORD_OFF: "1",
		});
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("Weakens: line");
	});
});
