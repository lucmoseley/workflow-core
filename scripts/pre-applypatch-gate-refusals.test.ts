// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commandPath } from "./lib/command-path-testkit.ts";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { HAS_GITLEAKS } from "./lib/gitleaks-testkit.ts";
import {
	attempt,
	buildProbe,
	buildScannerStub,
	buildSideBranch,
	buildSidePatch,
	diverge,
	gitLog,
	run,
	temps,
} from "./lib/pre-applypatch-gate-testkit.ts";
import { ROOT } from "./lib/precommit-gate-testkit.ts";

const SECRET = `AKIA${"2QQ7WZ4KKPFXJ3RN"}`;

function pathWithoutGitleaks(): string {
	const guardBin = path.join(ROOT, "scripts", "lib", "host-git-guard");
	const gitBin = (process.env.PATH ?? "")
		.split(path.delimiter)
		.find(
			(d) => path.resolve(d) !== guardBin && fs.existsSync(path.join(d, "git")),
		);
	if (!gitBin) throw new Error("no real git on PATH behind the guard");
	if (fs.existsSync(path.join(gitBin, "gitleaks")))
		throw new Error(`${gitBin} holds both git and gitleaks`);
	const bashBin = mkScratchDir("pre-applypatch-bash-");
	temps.push(bashBin);
	fs.symlinkSync(commandPath("bash"), path.join(bashBin, "bash"));
	fs.symlinkSync(process.execPath, path.join(bashBin, "node"));
	return [guardBin, bashBin, gitBin].join(path.delimiter);
}

describe("what a refusal actually stops", () => {
	it.skipIf(!HAS_GITLEAKS)(
		"aborts a `git am` applying a secret, naming `git am --abort`",
		() => {
			const p = buildProbe();
			buildSideBranch(p, { "creds.txt": `${SECRET}\n` });
			const patch = buildSidePatch(p);
			p.git("branch", "-qD", "side");
			p.git("reset", "-q", "--hard", "HEAD");
			const before = gitLog(p, "--format=%H", "-1").trim();

			const r = attempt(p.root, "am", patch);
			expect(r.code).not.toBe(0);
			expect(r.output).toContain("git am --abort");
			expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
			expect(gitLog(p, "-p", "--all")).not.toContain(SECRET);
			expect(
				fs.existsSync(path.join(p.gitDir(), "rebase-apply", "applying")),
			).toBe(true);
		},
	);

	it.skipIf(!HAS_GITLEAKS)(
		"aborts a `git rebase --apply` replaying a secret, naming `git rebase --abort`",
		() => {
			const p = buildProbe();
			buildSideBranch(p, { "creds.txt": `${SECRET}\n` });
			diverge(p);
			const onto = gitLog(p, "--format=%H", "-1").trim();
			p.git("checkout", "-q", "side");

			const r = attempt(p.root, "rebase", "--apply", p.base);
			expect(r.code).not.toBe(0);
			expect(r.output).toContain("git rebase --abort");
			expect(r.output).not.toContain("git am --abort");
			expect(gitLog(p, "--format=%H", "-1").trim()).toBe(onto);
			expect(gitLog(p, "-p", "HEAD")).not.toContain(SECRET);
			expect(
				fs.existsSync(path.join(p.gitDir(), "rebase-apply", "rebasing")),
			).toBe(true);
		},
	);

	it.skipIf(!HAS_GITLEAKS)("lets a clean `git am` through", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		const patch = buildSidePatch(p);
		p.git("reset", "-q", "--hard", "HEAD");

		expect(attempt(p.root, "am", patch).code).toBe(0);
		expect(gitLog(p, "--format=%s", "-1").trim()).toBe("side.txt");
	});

	it.skipIf(!HAS_GITLEAKS)("lets a clean `git rebase --apply` through", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		diverge(p);
		p.git("checkout", "-q", "side");

		expect(attempt(p.root, "rebase", "--apply", p.base).code).toBe(0);
		expect(gitLog(p, "--format=%s", "-1").trim()).toBe("side.txt");
	});

	it("refuses when gitleaks itself cannot run, rather than passing vacuously", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		const patch = buildSidePatch(p);
		p.git("reset", "-q", "--hard", "HEAD");

		const r = run(p.root, ["am", patch], {
			PATH: pathWithoutGitleaks(),
			WFC_GITLEAKS: undefined,
		});
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("did not pass");
		expect(r.output).toContain("gitleaks itself is missing");
	});

	it("names `git rebase --abort`, never `git am --abort`, on a `git rebase --apply` the scanner refuses", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		diverge(p);
		p.git("checkout", "-q", "side");

		const r = run(p.root, ["rebase", "--apply", p.base], {
			WFC_GITLEAKS: buildScannerStub(p.root, 1),
		});
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("Clear it with:  git rebase --abort");
		expect(r.output).not.toContain("git am --abort");
	});
});
