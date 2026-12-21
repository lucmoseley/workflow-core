import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	ANCHORS,
	buildInto,
	buildOwnClaimsEnv,
	dropOwnDigests,
	hooksWiring,
	region,
	reviewIn,
	run as runRegistry,
	SELF_PLUGIN_HOOKS,
} from "./guard-registry-testkit.ts";
import {
	commit,
	git,
	pushQueue,
	remote,
	stubHooks,
	work,
} from "./lander-testkit.ts";

export const GUARD = "scripts/guard-pair.sh";
export const LIB = "scripts/lib/a.sh";
export const SUBJECT =
	/^Re-anchor guard-registry rows moved only through a library at [0-9a-f]{9}$/;

export function seed({ oneDigest = false } = {}) {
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

export const gateCommits = () =>
	stubHooks(
		["pre-commit"],
		"WFC_RULES_DIR= WFC_RULES_FALLBACK_DIR= CLAUDE_CODE_SESSION_ID=lander WFC_ANCHOR_LOCKS='[]' exec node scripts/check-guard-registry.js --against HEAD\n",
	);

export const bystander = (base: string) =>
	pushQueue("b", base, write("notes.txt", "unrelated\n"));

export const write = (rel: string, body: string) => () =>
	fs.writeFileSync(path.join(work, rel), body);

export const isLanded = (ref: string, main: string) =>
	spawnSync("git", ["merge-base", "--is-ancestor", ref, main], { cwd: remote })
		.status === 0;

export const readRegistryWarnings = (main: string) => {
	git(work, "checkout", "-q", "--detach", main);
	return runRegistry(work).json.warnings.map((w) => [w.kind, w.guard]);
};

const CHECKER = "scripts/check-guard-registry.js";

export const BROKE = `fs.writeFileSync(path.join(argv[argv.indexOf("--root") + 1], ${JSON.stringify(ANCHORS)}), '{"half":');
	process.stderr.write("re-anchor broke midway\\n");
	process.exit(1);`;
export const OLDER = `process.stderr.write("unknown flag: --reanchor-library-moved\\n");
	process.exit(2);`;

export const checkerWhoseReanchor = (does: string) => () => {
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
