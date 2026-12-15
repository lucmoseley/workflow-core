// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	ANCHORS,
	buildInto,
	buildOwnClaimsEnv,
	dropOwnDigests,
	hooksWiring,
	readAnchors,
	region,
	reviewIn,
	run as runRegistry,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import {
	commit,
	git,
	landerSandbox,
	pushQueue,
	remote,
	runLander,
	stubHooks,
	stubTester,
	work,
} from "./lib/lander-testkit.ts";

landerSandbox({ coreHost: true });

const GUARD = "scripts/guard-pair.sh";
const LIB = "scripts/lib/a.sh";
const SUBJECT =
	/^Re-anchor guard-registry rows moved only through a library at [0-9a-f]{9}$/;

function seed({ oneDigest = false } = {}) {
	buildInto(work, {
		claude: region(
			"- Pairs hold. **Enforced** (#8136): `scripts/guard-pair.sh` denies it.",
		),
		files: {
			[GUARD]: '#!/bin/sh\nsource "$(dirname "$0")/lib/a.sh"\nexit 2\n',
			[LIB]: "a() { :; }\n",
			[SELF_PLUGIN_HOOKS]: hooksWiring(GUARD),
		},
	});
	git(work, "add", "-A");
	reviewIn(work, [GUARD], buildOwnClaimsEnv(work));
	if (oneDigest) dropOwnDigests(work);
	const base = commit("registry");
	git(work, "push", "-q", "origin", `${base}:main`);
	return base;
}

const gateCommits = () =>
	stubHooks(
		["pre-commit"],
		"WFC_RULES_DIR= WFC_RULES_FALLBACK_DIR= CLAUDE_CODE_SESSION_ID=lander WFC_ANCHOR_LOCKS='[]' exec node scripts/check-guard-registry.js --against HEAD\n",
	);

const bystander = (base: string) =>
	pushQueue("b", base, write("notes.txt", "unrelated\n"));

const write = (rel: string, body: string) => () =>
	fs.writeFileSync(path.join(work, rel), body);

const landed = (ref: string, main: string) =>
	spawnSync("git", ["merge-base", "--is-ancestor", ref, main], { cwd: remote })
		.status === 0;

const registryAt = (main: string) => {
	git(work, "checkout", "-q", "--detach", main);
	return runRegistry(work).json.warnings.map((w) => [w.kind, w.guard]);
};

it("lands a library-only member and re-anchors its row in the batch, leaving main no stale row (#8136)", async () => {
	const base = seed();
	gateCommits();
	const ref = pushQueue("a", base, write(LIB, "a() { exit 1; }\n"));
	bystander(base);

	const r = await runLander(stubTester(0));

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(landed(ref, main), `${r.stdout}\n${r.stderr}`).toBe(true);
	expect(git(remote, "log", "-1", "--format=%s", main)).toMatch(SUBJECT);
	expect(git(remote, "diff", "--name-only", `${main}^`, main)).toBe(ANCHORS);
	expect(git(remote, "log", "-1", "--format=%s", `${main}^`)).toMatch(/^Merge/);
	expect(registryAt(main)).toEqual([]);
});

it("rewrites a fresh one-digest row in the two-digest form as it lands a batch (#8136)", async () => {
	const base = seed({ oneDigest: true });
	gateCommits();
	const ref = pushQueue("a", base, write("other.txt", "unrelated\n"));
	bystander(base);

	const r = await runLander(stubTester(0));

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(landed(ref, main), `${r.stdout}\n${r.stderr}`).toBe(true);
	expect(git(remote, "log", "-1", "--format=%s", main)).toMatch(SUBJECT);
	expect(registryAt(main)).toEqual([]);
	expect(readAnchors(work)[GUARD]).toMatch(/^[0-9a-f]{16}:[0-9a-f]{16}$/);
});

const CHECKER = "scripts/check-guard-registry.js";

const BROKE = `fs.writeFileSync(path.join(argv[argv.indexOf("--root") + 1], ${JSON.stringify(ANCHORS)}), '{"half":');
	process.stderr.write("re-anchor broke midway\\n");
	process.exit(1);`;
const OLDER = `process.stderr.write("unknown flag: --reanchor-library-moved\\n");
	process.exit(2);`;

const checkerWhoseReanchor = (does: string) => () => {
	fs.renameSync(
		path.join(work, CHECKER),
		path.join(work, "scripts/check-guard-registry.real.js"),
	);
	fs.writeFileSync(
		path.join(work, CHECKER),
		`const fs = require("node:fs");
const path = require("node:path");
const argv = process.argv.slice(2);
if (argv.includes("--reanchor-library-moved")) {
	${does}
}
const { SPEC } = require("./check-guard-registry.real.js");
require("./lib/check").runCheck(SPEC);
`,
	);
	fs.writeFileSync(path.join(work, LIB), "a() { exit 1; }\n");
};

it("leaves the merged anchors file as it stands when the library re-anchor fails, and still lands the member (#8136)", async () => {
	const base = seed();
	gateCommits();
	const ref = pushQueue("a", base, checkerWhoseReanchor(BROKE));
	bystander(base);

	const r = await runLander(stubTester(0));

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(landed(ref, main), `${r.stdout}\n${r.stderr}`).toBe(true);
	expect(r.stderr).toMatch(
		/guard-registry library re-anchor at [0-9a-f]{9}: .*re-anchor broke midway, so no row is re-anchored/,
	);
	expect(git(remote, "log", "-1", "--format=%s", main)).not.toMatch(SUBJECT);
	expect(git(remote, "diff", "--name-only", base, main, "--", ANCHORS)).toBe(
		"",
	);
	expect(registryAt(main)).toEqual([["LIBRARY-MOVED", GUARD]]);
});

it("skips the library re-anchor on a batch whose checker predates it, still landing the member (#8136)", async () => {
	const base = seed();
	gateCommits();
	const ref = pushQueue("a", base, checkerWhoseReanchor(OLDER));
	bystander(base);

	const r = await runLander(stubTester(0));

	expect(r.status, r.stderr).toBe(0);
	const main = git(remote, "rev-parse", "main");
	expect(landed(ref, main), `${r.stdout}\n${r.stderr}`).toBe(true);
	expect(r.stderr).not.toContain("guard-registry library re-anchor at");
	expect(git(remote, "log", "-1", "--format=%s", main)).not.toMatch(SUBJECT);
	expect(registryAt(main)).toEqual([["LIBRARY-MOVED", GUARD]]);
});

it("refuses a member that changed a guard's own file unread, re-anchoring nothing for it (#8136)", async () => {
	const base = seed();
	const ref = pushQueue(
		"a",
		base,
		write(GUARD, '#!/bin/sh\nsource "$(dirname "$0")/lib/a.sh"\nexit 3\n'),
	);
	gateCommits();
	const other = bystander(base);

	const r = await runLander(stubTester(0));

	const main = git(remote, "rev-parse", "main");
	expect(landed(ref, main), `${r.stdout}\n${r.stderr}`).toBe(false);
	expect(landed(other, main)).toBe(true);
	expect(r.stdout).toContain("drop-member queue/a@");
	expect(registryAt(main)).toEqual([]);
});
