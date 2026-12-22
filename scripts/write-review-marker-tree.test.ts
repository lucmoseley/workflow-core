// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ignoreFailure } from "./lib/caught.js";
import {
	artefact,
	git,
	marker,
	readMarkerText,
	readTree,
	repo,
	run,
} from "./lib/write-review-marker-testkit.ts";

describe("a review that left both artefacts", () => {
	it("writes base= as the full sha and findings=", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const r = run(["--base", "HEAD", "--findings", "3"]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toBe(
			`base=${git("rev-parse", "HEAD")}\nfindings=3\n`,
		);
	});

	it("adds tier=, areas=, and the tree= commit-paths prints for --paths", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		artefact("focus");
		fs.writeFileSync(path.join(repo, "a.js"), "two\n");
		const tree = readTree(["--", "a.js"]);
		const r = run([
			"--base",
			"HEAD",
			"--findings",
			"0",
			"--tier",
			"escalated",
			"--areas",
			"guards, hooks",
			"--paths",
			"a.js",
		]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toBe(
			[
				`base=${git("rev-parse", "HEAD")}`,
				"findings=0",
				"tier=escalated",
				"areas=guards,hooks",
				`tree=${tree}`,
				"paths=a.js",
				"",
			].join("\n"),
		);
	});
	it("writes HEAD's tree for --paths already committed (#4288)", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const base = git("rev-parse", "HEAD");
		fs.writeFileSync(path.join(repo, "a.js"), "two\n");
		git("commit", "-qam", "reviewed after");
		const r = run(["--base", base, "--findings", "3", "--paths", "a.js"]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toBe(
			`base=${base}\nfindings=3\ntree=${git("rev-parse", "HEAD^{tree}")}\npaths=a.js\n`,
		);
	});

	const patchedRun = (added: string, paths: string) => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		fs.writeFileSync(path.join(repo, "a.js"), "two\n");
		fs.mkdirSync(path.dirname(path.join(repo, added)), { recursive: true });
		fs.writeFileSync(path.join(repo, added), "new\n");
		const patch = path.join(repo, ".claude", "tmp", "own.patch");
		fs.writeFileSync(patch, `${git("diff", "-U0", "--", "a.js")}\n`);
		const tree = readTree(["--patch", patch, "--", added]);
		const r = run([
			"--base",
			"HEAD",
			"--findings",
			"0",
			"--paths",
			paths,
			"--patch",
			patch,
		]);
		return { r, tree };
	};

	it("names a patched file in paths= and leaves it to the patch in tree=", () => {
		const { r, tree } = patchedRun("b.js", "a.js,b.js");
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(`tree=${tree}\npaths=a.js,b.js\n`);
	});

	it("writes ./<patched path> in its repo-relative spelling and still leaves it to the patch (#2740)", () => {
		const { r, tree } = patchedRun("lib/b.js", "./a.js,lib/./b.js");
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(`tree=${tree}\npaths=a.js,lib/b.js\n`);
	});

	it("writes HEAD's tree for a --patch change already committed (#4700)", () => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
		const base = git("rev-parse", "HEAD");
		fs.writeFileSync(path.join(repo, "a.js"), "two\n");
		const patch = path.join(repo, ".claude", "tmp", "own.patch");
		fs.writeFileSync(patch, `${git("diff", "-U0", "--", "a.js")}\n`);
		git("commit", "-qam", "reviewed after");
		const r = run([
			"--base",
			base,
			"--findings",
			"0",
			"--paths",
			"a.js",
			"--patch",
			patch,
		]);
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(
			`tree=${git("rev-parse", "HEAD^{tree}")}\npaths=a.js\n`,
		);
	});
});

describe("mid-merge (#4426)", () => {
	const startMerge = (theirs = "b.js", text = "theirs\n") => {
		git("checkout", "-q", "-b", "side");
		fs.writeFileSync(path.join(repo, theirs), text);
		git("add", "-A");
		git("commit", "-qm", "side");
		git("checkout", "-q", "-");
		fs.writeFileSync(path.join(repo, "a.js"), "mine\n");
		git("commit", "-qam", "mine");
		git("merge", "--no-commit", "side");
	};
	const Flags = ["--base", "HEAD", "--findings", "0"];

	beforeEach(() => {
		artefact("standards");
		artefact("reach");
		artefact("spec");
	});

	it("takes tree= from the index and paths= as the held paths alone", () => {
		startMerge();
		fs.writeFileSync(path.join(repo, "c.js"), "added in the merge\n");
		git("add", "c.js");
		const r = run([...Flags, "--paths", "c.js"]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(readMarkerText()).toContain(
			`tree=${git("write-tree")}\npaths=c.js\n`,
		);
	});

	it("refuses --patch, as git commits a merge whole", () => {
		startMerge();
		const patch = path.join(repo, "own.patch");
		fs.writeFileSync(patch, "");
		const r = run([...Flags, "--paths", "b.js", "--patch", patch]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--patch has no place mid-merge");
		expect(r.stderr).toContain("Drop --patch and re-run.");
		expect(r.stderr).toContain("usage: node ");
		expect(fs.existsSync(marker())).toBe(false);
	});

	it("refuses while a conflict is unresolved", () => {
		ignoreFailure(() => startMerge("a.js", "theirs\n"));
		expect(git("rev-parse", "-q", "--verify", "MERGE_HEAD")).toMatch(
			/^[0-9a-f]{40}$/,
		);
		const r = run([...Flags, "--paths", "a.js"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("git write-tree mid-merge failed");
		expect(r.stderr).toContain(
			"Resolve and stage every conflicted path first.",
		);
		expect(fs.existsSync(marker())).toBe(false);
	});
});
