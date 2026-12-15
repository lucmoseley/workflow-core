// @vitest-environment node
// #8136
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
