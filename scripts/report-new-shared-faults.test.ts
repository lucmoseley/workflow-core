// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lines, run } from "./lib/report-new-shared-faults-testkit.ts";
import {
	buildFail,
	commitEnvelope,
	copyIdentityRepoBeforeEach,
	repo,
	temps,
	writeBrokenChecker,
	writeStubChecker,
} from "./lib/shared-fault-repo-testkit.ts";

describe("report-new-shared-faults", () => {
	copyIdentityRepoBeforeEach();

	it("reports a fault the commit added and not one it inherited", () => {
		commitEnvelope({ findings: [buildFail()] }, "base");
		const child = commitEnvelope(
			{
				findings: [
					buildFail(),
					buildFail({ file: "y.txt", rule: 'rule id "y"' }),
				],
			},
			"adds y",
		);

		const stub = writeStubChecker();
		const { code, out, err } = run(child, {
			checkers: { "guard-registry": stub },
			cwd: repo.root,
		});

		expect(err).toEqual([]);
		expect(code).toBe(1);
		const text = out.join("\n");
		expect(text).toContain("y.txt");
		expect(text).not.toContain("x.txt:1");
	});

	it("stays silent on a fault the commit only inherited", () => {
		commitEnvelope({ findings: [buildFail()] }, "base");
		fs.writeFileSync(path.join(repo.root, "unrelated.txt"), "x");
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", "unrelated change");
		const child = repo.git("rev-parse", "HEAD").toString().trim();

		const stub = writeStubChecker();
		const { code, out, err } = run(child, {
			checkers: { "guard-registry": stub },
			cwd: repo.root,
		});

		expect(err).toEqual([]);
		expect(out).toEqual([]);
		expect(code).toBe(0);
	});

	it("reports the one it added, not the one it repaired", () => {
		commitEnvelope(
			{
				findings: [
					buildFail({ file: "a.txt", rule: 'rule id "a"' }),
					buildFail({ file: "b.txt", rule: 'rule id "b"' }),
				],
			},
			"base",
		);
		const child = commitEnvelope(
			{
				findings: [
					buildFail({ file: "b.txt", rule: 'rule id "b"' }),
					buildFail({ file: "c.txt", rule: 'rule id "c"' }),
				],
			},
			"repairs a, adds c",
		);

		const stub = writeStubChecker();
		const { code, out } = run(child, {
			checkers: { "guard-registry": stub },
			cwd: repo.root,
		});

		expect(code).toBe(1);
		const text = out.join("\n");
		expect(text).toContain("c.txt");
		expect(text).not.toContain("a.txt");
		expect(text).not.toContain("b.txt");
	});

	it("names what could not be read where the checker throws", () => {
		commitEnvelope({ findings: [] }, "base");
		const child = commitEnvelope({ findings: [buildFail()] }, "adds a fault");

		const broken = writeBrokenChecker("throw");
		const { code, out, err } = run(child, {
			checkers: { "guard-registry": broken },
			cwd: repo.root,
		});

		expect(code).toBe(2);
		expect(out).toEqual([]);
		expect(err.join("\n")).toContain("guard-registry");
	});

	it("names what could not be read where the checker emits invalid JSON", () => {
		commitEnvelope({ findings: [] }, "base");
		const child = commitEnvelope({ findings: [buildFail()] }, "adds a fault");

		const broken = writeBrokenChecker("garbage");
		const { code, out, err } = run(child, {
			checkers: { "guard-registry": broken },
			cwd: repo.root,
		});

		expect(code).toBe(2);
		expect(out).toEqual([]);
		expect(err.join("\n")).toMatch(/invalid --json/);
	});

	it("runs each checker on the parent as the baseline side and on the commit as the index side (#4297)", () => {
		commitEnvelope({ findings: [] }, "base");
		const child = commitEnvelope(
			{ findings: [], side: "commit" },
			"marks the commit's tree",
		);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-side-checker-"));
		temps.push(dir);
		const checker = path.join(dir, "checker.js");
		fs.writeFileSync(
			checker,
			`
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[process.argv.indexOf("--root") + 1];
const tree = JSON.parse(fs.readFileSync(path.join(root, "envelope.json"), "utf8")).side ?? "parent";
fs.appendFileSync(${JSON.stringify(path.join(dir, "sides"))}, tree + " " + process.env.WFC_CHECK_SIDE + "\\n");
process.stdout.write('{"findings":[]}');
`,
		);

		const { code, err } = run(child, {
			checkers: { "guard-registry": checker, "host-root": checker },
			cwd: repo.root,
		});

		expect(err).toEqual([]);
		expect(code).toBe(0);
		expect(
			lines(fs.readFileSync(path.join(dir, "sides"), "utf8")).sort(),
		).toEqual([
			"commit index",
			"commit index",
			"parent baseline",
			"parent baseline",
		]);
	});

	it("exits 2 naming the failure, never 1, where the checkers' runs as a whole cannot be read", () => {
		commitEnvelope({ findings: [] }, "base");
		const child = commitEnvelope({ findings: [buildFail()] }, "adds x");
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-big-checker-"));
		temps.push(dir);
		const checker = path.join(dir, "checker.js");
		fs.writeFileSync(
			checker,
			`process.stdout.write('{"findings":[],"pad":"' + "x".repeat(17e6) + '"}');\n`,
		);

		const { code, out, err } = run(child, {
			checkers: { "guard-registry": checker, "host-root": checker },
			cwd: repo.root,
		});

		expect(code).toBe(2);
		expect(out).toEqual([]);
		expect(err).toEqual([
			expect.stringMatching(
				/^report-new-shared-faults: could not run the checkers — /,
			),
		]);
	});
});
