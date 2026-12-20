// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import {
	changeLine2,
	commit,
	commitCount,
	disableAbove,
	expectHeld,
	git,
	INSTALL,
	landHostConfig,
	MONEY,
	mutationHoldFixture,
	readLog,
	readRuns,
	repo,
	report,
	SEED,
	STUB_GIT_REFUSAL,
	scratch,
	write,
} from "./lib/mutation-hold-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

mutationHoldFixture();

const buildBatchRefusingEnv = (object: string) => ({
	WFC_GIT: writeFaultyGit(
		{ words: ["cat-file", "--batch"] },
		{
			script: `in="$(cat)"; case "$in" in *${shellQuote(object)}*) ${STUB_GIT_REFUSAL} ;; esac; printf '%s\\n' "$in" | "$REAL_GIT" "$@"; exit $?`,
		},
		{ under: scratch },
	).git,
});

const HANGING_BABEL =
	"await new Promise(() => setInterval(() => {}, 1000));\nexport default {};\n";
const HANG_TIMEOUT = { WFC_MUTATION_COMMENTS_TIMEOUT_MS: "300" };

describe("mutation-hold-gate.js — the disable comment (#1909)", () => {
	it.each([
		["babel.config.json", "#2573", '{ "plugins": ["./flow-syntax.js"] }\n'],
		[
			"babel.config.mjs",
			"top-level await, #2624",
			'await Promise.resolve();\nexport default { plugins: ["./flow-syntax.js"] };\n',
		],
	])(
		"refuses an unreasoned disable in a Flow file the host's %s parses, naming its line, not reporting it unread (%s)",
		(config, _, text) => {
			write(
				"flow-syntax.js",
				'module.exports = () => ({ manipulateOptions: (_, p) => p.plugins.push("flow") });\n',
			);
			write(config, text);
			git("add", "flow-syntax.js", config);
			git("commit", "-qm", "a host Babel config for Flow, landed unheld");
			write(
				MONEY,
				SEED.replace(
					"  if (amount > 100)",
					"  const n: number = 1;\n  // Stryker disable next-line all\n  if (amount > 100)",
				),
			);
			const r = commit([MONEY]);
			expect(r.status).toBe(1);
			expect(commitCount()).toBe(2);
			expect(r.stderr).not.toContain("could not read");
			expect(r.stderr).toContain(
				"  lib/money.js:3  // Stryker disable next-line all\n",
			);
			expect(readRuns()).toEqual([]);
		},
	);

	it("refuses an unreasoned disable in a file the host's Babel config parses only under its mutator.plugins, naming its line, not reporting it unread (#2624)", () => {
		write(
			"legacy-decorators.js",
			'module.exports = () => ({ manipulateOptions: (_, p) => p.plugins.push("decorators-legacy") });\n',
		);
		write("babel.config.json", '{ "plugins": ["./legacy-decorators.js"] }\n');
		write(
			"stryker.config.json",
			JSON.stringify({ testRunner: "vitest", mutator: { plugins: [] } }),
		);
		landHostConfig();
		disableAbove("// Stryker disable next-line all");
		const r = commit([MONEY]);
		expect(r.status).toBe(1);
		expect(commitCount()).toBe(2);
		expect(r.stderr).not.toContain("could not read");
		expect(r.stderr).toContain(
			"  lib/money.js:2  // Stryker disable next-line all\n",
		);
		expect(readRuns()).toEqual([]);
	});

	it("reads the disable comments only once the tools are installed, so a missing Stryker refuses first", () => {
		fs.rmSync(path.join(repo, "node_modules", "@stryker-mutator"), {
			recursive: true,
		});
		disableAbove("// Stryker disable next-line all");
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain(INSTALL);
		expect(r.stderr).not.toContain("stating no reason");
	});

	it.each([
		[
			"no instrumenter to load the parser beside",
			() =>
				fs.rmSync(
					path.join(repo, "node_modules/@stryker-mutator/instrumenter"),
					{
						recursive: true,
					},
				),
		],
		[
			"a file the parser will not read",
			() =>
				write(MONEY, `${fs.readFileSync(path.join(repo, MONEY), "utf8")}}}}\n`),
		],
	])(
		"leaves the file to Stryker, named and logged, where it has %s",
		(_, breakIt) => {
			disableAbove("// Stryker disable next-line all");
			breakIt();
			report([]);
			const r = commit([MONEY]);
			expect(r.status).toBe(0);
			expect(r.stderr).toContain(
				"could not read the added disable comments in lib/money.js: ",
			);
			expect(r.stderr).toContain("so Stryker alone judges them");
			expect(readRuns()).toHaveLength(1);
			expect(readLog()).toContain("a commit's disable comments went unchecked");
		},
	);

	it("reads the disable comments past a host Babel config printing on stdout (#2727)", () => {
		write(
			"babel.config.js",
			'console.log("hello from babel config");\nmodule.exports = {};\n',
		);
		landHostConfig();
		disableAbove("// Stryker disable next-line all");
		const r = commit([MONEY]);
		expect(r.status).toBe(1);
		expect(commitCount()).toBe(2);
		expect(r.stderr).not.toContain("could not read");
		expect(r.stderr).toContain(
			"  lib/money.js:2  // Stryker disable next-line all\n",
		);
	});

	it("reads the disable comments past a host Babel config whose timer outlives the read (#2727)", () => {
		write(
			"babel.config.js",
			"setInterval(() => {}, 1000);\nmodule.exports = {};\n",
		);
		landHostConfig();
		disableAbove("// Stryker disable next-line all");
		const r = commit([MONEY]);
		expect(r.status).toBe(1);
		expect(r.stderr).not.toContain("could not read");
		expect(r.stderr).toContain(
			"  lib/money.js:2  // Stryker disable next-line all\n",
		);
	});

	it("leaves the file to Stryker, named and logged, where a host Babel config hangs the read past its timeout (#2727)", () => {
		write("babel.config.mjs", HANGING_BABEL);
		landHostConfig();
		disableAbove("// Stryker disable next-line all");
		report([]);
		const r = commit([MONEY], { extra: HANG_TIMEOUT });
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"could not read the added disable comments in lib/money.js: timed out after 300 ms",
		);
		expect(readRuns()).toHaveLength(1);
		expect(readLog()).toContain("a commit's disable comments went unchecked");
	});

	it("starts no read of a staged file holding no directive, so a host Babel config that hangs it costs nothing (#4307)", () => {
		write("babel.config.mjs", HANGING_BABEL);
		landHostConfig();
		changeLine2();
		report([]);
		const r = commit([MONEY], { extra: HANG_TIMEOUT });
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("could not read");
		expect(readRuns()).toHaveLength(1);
		expect(readLog()).not.toContain("disable comments went unchecked");
	});

	it("leaves only the file whose staged copy git will not show to Stryker, named and logged (#2727)", () => {
		disableAbove("// Stryker disable next-line all");
		report([]);
		const r = commit([MONEY], { extra: buildBatchRefusingEnv(`:${MONEY}`) });
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			`could not read the added disable comments in ${MONEY}: could not read a staged file: git cat-file failed while fetching ${MONEY} at the index: fatal: stub git will not answer`,
		);
		expect(r.stderr).not.toContain("NOT checked");
		expect(readRuns()).toHaveLength(1);
		expect(readLog()).toContain("a commit's disable comments went unchecked");
	});

	it("reads a file HEAD holds a directory at as unparseable, still refusing an added unreasoned directive, logged (#3174)", () => {
		git("rm", "-q", MONEY);
		write(`${MONEY}/x`, "x\n");
		git("add", "-A");
		git("commit", "-qm", "a directory at the file's path, landed unheld");
		fs.rmSync(path.join(repo, MONEY), { recursive: true });
		disableAbove("// Stryker disable next-line all");
		git("add", "-A");
		const r = commit([]);
		expect(r.status).toBe(1);
		expect(commitCount()).toBe(2);
		expect(r.stderr).toContain(
			`could not read ${MONEY} at HEAD (could not read a file at HEAD: ${MONEY} at HEAD is not a file)`,
		);
		expect(r.stderr).toContain(
			"  lib/money.js:2  // Stryker disable next-line all\n",
		);
		expect(r.stderr).toContain("Say after a colon why");
		expect(readLog()).toContain(
			`could not read a file at HEAD — an old disable comment the commit arms went unchecked ${MONEY}: could not read a file at HEAD: ${MONEY} at HEAD is not a file`,
		);
	});

	it("reads a file whose HEAD copy git will not show as unparseable, still refusing an added unreasoned directive, logged (#2727)", () => {
		disableAbove("// Stryker disable next-line all");
		const r = commit([MONEY], {
			extra: buildBatchRefusingEnv(`HEAD:${MONEY}`),
		});
		expect(r.status).toBe(1);
		expect(commitCount()).toBe(1);
		expect(r.stderr).toContain(
			`could not read ${MONEY} at HEAD (could not read a file at HEAD: git cat-file failed while fetching ${MONEY} at HEAD: fatal: stub git will not answer)`,
		);
		expect(r.stderr).toContain(
			"  lib/money.js:2  // Stryker disable next-line all\n",
		);
		expect(r.stderr).toContain("Say after a colon why");
		expect(readLog()).toContain(
			`could not read a file at HEAD — an old disable comment the commit arms went unchecked ${MONEY}: `,
		);
	});
});
