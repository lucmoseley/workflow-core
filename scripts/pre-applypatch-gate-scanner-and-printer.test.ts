// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildProbe,
	buildScannerStub,
	buildSideBranch,
	buildSidePatch,
	diverge,
	gitLog,
	PRINTER_REL,
	run,
} from "./lib/pre-applypatch-gate-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const UNNAMED = "its route could not be named";

describe("what a refusal actually stops", () => {
	it("runs the scanner WFC_GITLEAKS names, and refuses on its finding", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		const patch = buildSidePatch(p);
		p.git("reset", "-q", "--hard", "HEAD");
		const before = gitLog(p, "--format=%H", "-1").trim();

		const r = run(p.root, ["am", patch], {
			WFC_GITLEAKS: buildScannerStub(p.root, 1),
		});
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("STUB SCANNER RAN");
		expect(r.output).toContain("did not pass");
		expect(r.output).toContain("Clear it with:  git am --abort");
		expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
	});

	it("still refuses when the refusal printer is missing, in one line", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		const patch = buildSidePatch(p);
		p.git("reset", "-q", "--hard", "HEAD");
		fs.rmSync(path.join(p.root, PRINTER_REL));
		const before = gitLog(p, "--format=%H", "-1").trim();

		const r = run(p.root, ["am", patch], {
			WFC_GITLEAKS: buildScannerStub(p.root, 1),
		});
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("STUB SCANNER RAN");
		const lines = r.output
			.split("\n")
			.filter((l) => l.startsWith("pre-applypatch:"));
		expect(lines).toEqual([
			expect.stringContaining(
				"the secrets scan did not pass, so the apply is refused",
			),
		]);
		expect(lines[0]).toContain(UNNAMED);
		expect(lines[0]).toContain("pre-applypatch-refusal.js would not run");
		expect(r.output).not.toContain("IN PROGRESS");
		expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
	});

	it("still refuses in one line when the printer fails, never printing a stack", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		const patch = buildSidePatch(p);
		p.git("reset", "-q", "--hard", "HEAD");
		fs.writeFileSync(
			path.join(p.root, PRINTER_REL),
			'throw new Error("PRINTER BROKE");\n',
		);
		const before = gitLog(p, "--format=%H", "-1").trim();

		const r = run(p.root, ["am", patch], {
			WFC_GITLEAKS: buildScannerStub(p.root, 1),
		});
		expect(r.code).not.toBe(0);
		expect(r.output).toContain(UNNAMED);
		expect(r.output).not.toContain("PRINTER BROKE");
		expect(r.output).not.toContain("IN PROGRESS");
		expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
	});

	it.each([
		["am", "git am", "git am --abort"],
		["rebase-apply", "git rebase --apply", "git rebase --abort"],
	])(
		"prints scanRefusal's three lines byte for byte on a refused %s",
		(route, name, abort) => {
			const p = buildProbe();
			buildSideBranch(p, { "side.txt": "side\n" });
			let args: string[];
			if (route === "am") {
				const patch = buildSidePatch(p);
				p.git("reset", "-q", "--hard", "HEAD");
				args = ["am", patch];
			} else {
				diverge(p);
				p.git("checkout", "-q", "side");
				args = ["rebase", "--apply", p.base];
			}
			const r = run(p.root, args, {
				WFC_GITLEAKS: buildScannerStub(p.root, 1),
			});
			expect(r.code).not.toBe(0);
			expect(r.output).toContain(
				`STUB SCANNER RAN\npre-applypatch: the secrets scan did not pass on this ${name} (mantahostels#1706).\n` +
					"  Its own output is above — a finding, or gitleaks itself is missing.\n" +
					`  The ${name} is left IN PROGRESS. Clear it with:  ${abort}\n`,
			);
			expect(r.output).not.toContain(UNNAMED);
		},
	);

	function nodeSpyPath(dir: string, log: string): string {
		const bin = path.join(dir, "node-spy");
		fs.mkdirSync(bin);
		fs.writeFileSync(
			path.join(bin, "node"),
			`#!/bin/sh\necho node >> ${shellQuote(log)}\nexec ${shellQuote(process.execPath)} "$@"\n`,
			{ mode: 0o755 },
		);
		return [bin, process.env.PATH].join(path.delimiter);
	}

	it("starts no node on a passing apply, and starts it once on a refusal", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		const patch = buildSidePatch(p);
		p.git("reset", "-q", "--hard", "HEAD");
		const log = path.join(p.root, "node-starts.log");
		const Path = nodeSpyPath(p.root, log);
		const starts = () =>
			fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";

		const refused = run(p.root, ["am", patch], {
			PATH: Path,
			WFC_GITLEAKS: buildScannerStub(p.root, 1),
		});
		expect(refused.code).not.toBe(0);
		expect(refused.output).toContain("Clear it with:  git am --abort");
		expect(starts()).toBe("node\n");
		p.git("am", "--abort");
		fs.rmSync(log);

		const passed = run(p.root, ["am", patch], {
			PATH: Path,
			WFC_GITLEAKS: buildScannerStub(p.root, 0),
		});
		expect(passed.code).toBe(0);
		expect(starts()).toBe("");
	});

	it("lets the apply through when the scanner WFC_GITLEAKS names passes it", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		const patch = buildSidePatch(p);
		p.git("reset", "-q", "--hard", "HEAD");

		const r = run(p.root, ["am", patch], {
			WFC_GITLEAKS: buildScannerStub(p.root, 0),
		});
		expect(r.code).toBe(0);
		expect(r.output).toContain("STUB SCANNER RAN");
		expect(gitLog(p, "--format=%s", "-1").trim()).toBe("side.txt");
	});
});
