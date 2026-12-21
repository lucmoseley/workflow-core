// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	hooksWiring,
	perCaseRoots,
	readAnchors,
	region,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

const { build } = perCaseRoots("guard-registry-reads-");

describe("a guard's digest covers the libraries it sources (mantahostels#140)", () => {
	const withLib = (lib: string) =>
		build({
			claude: region(
				"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies the checkout.",
			),
			files: {
				"scripts/guard-branch.sh":
					'#!/bin/sh\nsource "$(dirname "$0")/lib/deny.sh"\nexit 2\n',
				"scripts/lib/deny.sh": lib,
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
			},
		});

	it("warns the guard moved through its library when only that changed, naming the guard, not the library", () => {
		const root = withLib("deny() { exit 2; }\n");
		reviewIn(root);
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "deny.sh"),
			"deny() { exit 0; }\n",
		);

		const r = run(root);
		expect(r.json.warnings.map((w) => w.kind)).toEqual(["LIBRARY-MOVED"]);
		expect(r.json.warnings[0].guard).toBe("scripts/guard-branch.sh");
		expect(r.json.warnings[0].detail).toContain(
			"only a library its digest reaches moved",
		);
	});

	it("still anchors the guard alone, never the library", () => {
		const root = withLib("deny() { exit 2; }\n");
		reviewIn(root);

		expect(Object.keys(readAnchors(root))).toEqual(["scripts/guard-branch.sh"]);
		expect(run(root).json.warnings).toEqual([]);
	});

	it("is quiet when neither guard nor library has moved", () => {
		const root = withLib("deny() { exit 2; }\n");
		reviewIn(root);

		expect(run(root).json.warnings).toEqual([]);
	});

	it("survives a library that sources itself", () => {
		const root = withLib('source "$(dirname "$0")/lib/deny.sh"\n');
		reviewIn(root);

		expect(run(root).json.warnings).toEqual([]);
	});
});

describe("a JS guard's digest covers the modules it requires (mantahostels#159)", () => {
	const withModules = (leaf: string) =>
		build({
			claude: region(
				"- Release a file you are done with. **Enforced** (#126): `scripts/session-arbiter.js` releases it.",
			),
			files: {
				"scripts/session-arbiter.js":
					'const store = require("./lib/arbiter-store.js");\nstore.release();\n',
				"scripts/lib/arbiter-store.js":
					'const proc = require("./arbiter-proc.js");\nmodule.exports = { release: () => proc.holderAlive({}) };\n',
				"scripts/lib/arbiter-proc.js": leaf,
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/session-arbiter.js"),
			},
		});

	it("warns the CLI moved when only the leaf two requires away changed, naming the CLI, not the leaf", () => {
		const root = withModules("module.exports = { holderAlive: () => true };\n");
		reviewIn(root);
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "arbiter-proc.js"),
			"module.exports = { holderAlive: () => false };\n",
		);

		const r = run(root);
		expect(r.json.warnings.map((w) => w.kind)).toEqual(["LIBRARY-MOVED"]);
		expect(r.json.warnings[0].guard).toBe("scripts/session-arbiter.js");
	});

	it("still anchors the CLI alone, never the modules under it", () => {
		const root = withModules("module.exports = { holderAlive: () => true };\n");
		reviewIn(root);

		expect(Object.keys(readAnchors(root))).toEqual([
			"scripts/session-arbiter.js",
		]);
		expect(run(root).json.warnings).toEqual([]);
	});

	it("warns the CLI moved when only a lib it requires without .js changed (#3795)", () => {
		const root = withModules("module.exports = { holderAlive: () => true };\n");
		fs.writeFileSync(
			path.join(root, "scripts", "session-arbiter.js"),
			'const store = require("./lib/arbiter-store");\nstore.release();\n',
		);
		reviewIn(root);
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "arbiter-store.js"),
			"module.exports = { release: () => false };\n",
		);

		const r = run(root);
		expect(r.json.warnings.map((w) => w.kind)).toEqual(["LIBRARY-MOVED"]);
		expect(r.json.warnings[0].guard).toBe("scripts/session-arbiter.js");
	});

	it("does not follow a require that leaves lib/", () => {
		const root = withModules("module.exports = { holderAlive: () => true };\n");
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "arbiter-store.js"),
			'const proc = require("./arbiter-proc.js");\nconst other = require("../unrelated.js");\nmodule.exports = { release: () => proc.holderAlive({}) && other };\n',
		);
		fs.writeFileSync(
			path.join(root, "scripts", "unrelated.js"),
			"module.exports = 1;\n",
		);
		reviewIn(root);

		fs.writeFileSync(
			path.join(root, "scripts", "unrelated.js"),
			"module.exports = 2;\n",
		);
		expect(run(root).json.warnings).toEqual([]);
	});
});

describe("a thin shell guard's digest covers the program it runs (mantahostels#358)", () => {
	const withDelegate = (store = 'const REFUSING = ["docs/"];\n') =>
		build({
			claude: region(
				"- A file a live session has written is taken. **Enforced** (#113): `scripts/guard-file-claim.sh` refuses the write.",
			),
			files: {
				"scripts/guard-file-claim.sh":
					'#!/bin/bash\nhere="$(dirname "$0")"\ntimeout 5 node "$here/session-arbiter.js" check "$file" "$session"\n',
				"scripts/session-arbiter.js":
					'const store = require("./lib/arbiter-store.js");\nstore.check();\n',
				"scripts/lib/arbiter-store.js": store,
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-file-claim.sh"),
			},
		});

	it("warns the guard moved when only the store two hops away changed, naming the guard, not the store", () => {
		const root = withDelegate();
		reviewIn(root);
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "arbiter-store.js"),
			'const REFUSING = ["docs/", "scripts/"];\n',
		);

		const r = run(root);
		expect(r.json.warnings.map((w) => w.kind)).toEqual(["LIBRARY-MOVED"]);
		expect(r.json.warnings[0].guard).toBe("scripts/guard-file-claim.sh");
	});

	it("still anchors the shell guard alone, never the program it runs", () => {
		const root = withDelegate();
		reviewIn(root);

		expect(Object.keys(readAnchors(root))).toEqual([
			"scripts/guard-file-claim.sh",
		]);
		expect(run(root).json.warnings).toEqual([]);
	});

	it("is quiet when neither the guard nor anything under it has moved", () => {
		const root = withDelegate();
		reviewIn(root);

		expect(run(root).json.warnings).toEqual([]);
	});

	it("follows a program the guard runs through a variable it assigns (#2487)", () => {
		const root = withDelegate();
		fs.writeFileSync(
			path.join(root, "scripts", "guard-file-claim.sh"),
			'#!/bin/bash\nhere="$(dirname "$0")"\narbiter="$here/session-arbiter.js"\nout="$(printf x | node "$arbiter" check "$file")"\n',
		);
		reviewIn(root);
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "arbiter-store.js"),
			'const REFUSING = ["docs/", "scripts/"];\n',
		);

		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => w.kind)).toEqual(["LIBRARY-MOVED"]);
		expect(r.json.warnings[0].guard).toBe("scripts/guard-file-claim.sh");
		expect(r.json.warnings[0].detail).toMatch(/the queue lander re-anchors it/);
	});

	it("follows a .sh program a hook runs by bash, through a variable or directly (#4730)", () => {
		const root = build({
			claude: region(
				"- No commit closes an issue. **Enforced** (#138): `.husky/commit-msg` refuses a closing keyword.",
			),
			files: {
				".husky/commit-msg": [
					"#!/usr/bin/env sh",
					'here="$(dirname "$0")"',
					`scanner="\${ROOT:-$here/..}/scripts/check-closes.sh"`,
					'bash "$scanner" "$1" commit-msg',
					'sh "$here/../scripts/check-subject.sh" "$1"',
					"",
				].join("\n"),
				"scripts/check-closes.sh": "exit 0\n",
				"scripts/check-subject.sh": "exit 0\n",
			},
		});
		reviewIn(root);
		for (const rel of ["scripts/check-closes.sh", "scripts/check-subject.sh"]) {
			fs.writeFileSync(path.join(root, rel), "exit 1\n");
			const r = run(root);
			expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
				["LIBRARY-MOVED", ".husky/commit-msg"],
			]);
			reviewIn(root);
		}
	});

	it("survives a node call naming a file that is not there", () => {
		const root = withDelegate();
		fs.writeFileSync(
			path.join(root, "scripts", "guard-file-claim.sh"),
			'#!/bin/bash\nhere="$(dirname "$0")"\nnode "$here/absent.js" check\n',
		);
		reviewIn(root);

		expect(run(root).json.warnings).toEqual([]);
	});
});
