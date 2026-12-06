// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
	ANCHORS,
	build,
	buildOwnClaimsEnv,
	hooksWiring,
	region,
	removeTemps,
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
	stubTester,
	work,
} from "./lib/lander-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

landerSandbox({ coreHost: true });
afterEach(removeTemps);

const GUARD = "scripts/guard-pair.sh";
const LIB_A_HUNKS = "a1() { :; }\n\n\n\n\n\na2() { :; }\n";

it("lands three refs in one batch, the guard-registry row carried through a merge of different libraries (#4514) and one of different hunks of one library git merges cleanly (#6784)", async () => {
	const fixture = build({
		claude: region(
			"- Pairs hold. **Enforced** (#4514): `scripts/guard-pair.sh` denies it.",
		),
		files: {
			[GUARD]:
				'#!/bin/sh\nsource "$(dirname "$0")/lib/a.sh"\nsource "$(dirname "$0")/lib/b.sh"\nexit 2\n',
			"scripts/lib/a.sh": LIB_A_HUNKS,
			"scripts/lib/b.sh": "b() { :; }\n",
			[SELF_PLUGIN_HOOKS]: hooksWiring(GUARD),
		},
	});
	fs.cpSync(fixture, work, { recursive: true });
	const review = () => reviewIn(work, [GUARD], buildOwnClaimsEnv(work));
	review();
	const base = commit("registry");
	git(work, "push", "-q", "origin", `${base}:main`);
	fs.writeFileSync(
		path.join(work, ".git", "info", "attributes"),
		`${ANCHORS} merge=registry-anchors\n`,
	);
	git(
		work,
		"config",
		"merge.registry-anchors.driver",
		`node ${shellQuote(path.resolve(__dirname, "merge-registry-anchors.js"))} %O %A %B`,
	);
	const edit = (file: string, body: string) => () => {
		fs.writeFileSync(path.join(work, file), body);
		review();
	};
	const refs = [
		pushQueue("a", base, edit("scripts/lib/b.sh", "b() { exit 1; }\n")),
		pushQueue(
			"b",
			base,
			edit(
				"scripts/lib/a.sh",
				LIB_A_HUNKS.replace("a1() { :; }", "a1() { exit 1; }"),
			),
		),
		pushQueue(
			"c",
			base,
			edit(
				"scripts/lib/a.sh",
				LIB_A_HUNKS.replace("a2() { :; }", "a2() { exit 1; }"),
			),
		),
	];
	fs.writeFileSync(
		path.join(work, ".git", "hooks", "pre-commit"),
		"#!/bin/sh\nWFC_RULES_DIR= WFC_RULES_FALLBACK_DIR= CLAUDE_CODE_SESSION_ID=lander WFC_ANCHOR_LOCKS='[]' exec node scripts/check-guard-registry.js --against HEAD\n",
		{ mode: 0o755 },
	);

	const r = await runLander(stubTester(0));

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).not.toContain("drop-member");
	expect(r.stdout).toContain("exit no queue ref waits");
	const main = git(remote, "rev-parse", "main");
	for (const ref of refs)
		expect(git(remote, "merge-base", "--is-ancestor", ref, main)).toBe("");
	git(work, "checkout", "-q", "--detach", main);
	const stale = runRegistry(work).json.warnings.filter(
		(w) => w.guard === GUARD,
	);
	expect(stale).toEqual([]);
	const refused = fs.readFileSync(
		`${process.env.WFC_GUARD_CODE_DIR}.refused`,
		"utf8",
	);
	expect(refused.split("\n")).toContain(main);
});
