// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	codeStandardsSandbox,
	doc,
	git,
	repo,
	run,
	track,
} from "./lib/code-standards-testkit.ts";

codeStandardsSandbox();

describe("§N7 export blocks", () => {
	const docline = "Rule — see below\n";

	it("reports an exported name no other tracked file spells, naming file and name", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\nfunction spare() {}\nused();\nspare();\n\nmodule.exports = {\n\tused,\n\tspare,\n};\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("DEAD-EXPORT");
		expect(r.out).toContain("scripts/thing.js");
		expect(r.out).toContain("spare");
		expect(r.out).not.toContain("used\n");
	});

	it("reads the in-place exports.<name> run a file in a require cycle keeps, a comment line in it exempting nothing", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\nfunction spare() {}\nfunction kept() {}\nused();\nspare();\nkept();\n\nexports.used = used;\nexports.spare = spare;\n// scripts/later.js wants it (#1)\nexports.kept = kept;\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
		expect(r.out).not.toContain("thing.js  used");
		expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  kept");
	});

	it("reads a re-export in the run, and a run code follows as no run at all", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			'const other = require("./other");\n\nexports.spare = other.spare;\n',
		);
		track(
			"scripts/later.js",
			"function stray() {}\nstray();\nexports.stray = stray;\nstray();\n",
		);
		const r = run();
		expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
		expect(r.out).not.toContain("scripts/later.js");
	});

	it.each([
		["mts", "./thing.js"],
		["ts", "./thing"],
	])(
		"reads a .%s program's ESM exports the way it reads a module.exports block, an import of %s consuming one",
		(ext, spelling) => {
			doc(docline);
			track(
				`scripts/thing.${ext}`,
				"export function used(): void {}\nexport const spare = 1;\n",
			);
			track(
				`scripts/caller.${ext}`,
				`import { used } from "${spelling}";\nused();\n`,
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain(`DEAD-EXPORT  scripts/thing.${ext}  spare`);
			expect(r.out).not.toContain(`thing.${ext}  used`);
		},
	);

	it("says nothing about a name another tracked file spells", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\n\nmodule.exports = {\n\tused,\n};\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		expect(run().out).not.toContain("DEAD-EXPORT");
	});

	it("counts a name spelled only in a data file as a consumer, where the file also names the module", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function byName() {}\n\nmodule.exports = {\n\tbyName,\n};\n",
		);
		track(
			"scripts/needles.json",
			'{ "script": "scripts/thing.js", "call": "byName" }\n',
		);
		expect(run().out).not.toContain("DEAD-EXPORT");
	});

	describe("a speller counts only where it reaches the exporting module (#1616)", () => {
		const review =
			"function review() {}\nreview();\n\nmodule.exports = {\n\treview,\n};\n";

		it("reports a common-word export that only an unrelated file spells", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track("scripts/thing.test.ts", 'import { review } from "./thing";\n');
			track(
				"scripts/other.js",
				'require("./elsewhere").review();\n// the thing to review\n',
			);
			const r = run();
			expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  review");
			expect(r.out).toContain("only tests consume review");
		});

		it("counts a dynamic require through path.join", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track(
				"scripts/caller.js",
				'require(path.join(__dirname, "thing.js")).review();\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("counts a spread of the module as consuming every export (#6021)", () => {
			doc(docline);
			track(
				"scripts/lib/thing.js",
				"function decide() {}\nfunction pick() {}\ndecide();\npick();\n\nmodule.exports = {\n\tdecide,\n\tpick,\n};\n",
			);
			track(
				"scripts/caller.js",
				'require(path.join(lib, "guard-entry.js")).run({\n\t...require("./lib/thing.js"),\n\tports,\n});\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it.each([
			["a member of the require", 'run({ ...require("./thing")?.extra });\n'],
			[
				"a member of a bound name",
				'const core = require("./thing");\nrun({ ...core .extra });\n',
			],
			["a package of the same name", 'run({ ...require("thing") });\n'],
			[
				"a same-named module elsewhere",
				'run({ ...require("./lib/thing") });\n',
			],
		])("credits no export to a spread of %s (#6021)", (_, caller) => {
			doc(docline);
			track(
				"scripts/thing.js",
				"function decide() {}\ndecide();\n\nmodule.exports = {\n\tdecide,\n};\n",
			);
			track("scripts/caller.js", caller);
			expect(run().out).toContain("DEAD-EXPORT  scripts/thing.js  decide");
		});

		it("counts a spread of a name bound to a bare require of the module (#6021)", () => {
			doc(docline);
			track(
				"scripts/thing.js",
				"function decide() {}\ndecide();\n\nmodule.exports = {\n\tdecide,\n};\n",
			);
			track(
				"scripts/caller.js",
				'const core = require("./thing");\nrun({ ...core, ports });\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("credits a spread only to the module spread, not to another the file names (#6021)", () => {
			doc(docline);
			track(
				"scripts/thing.js",
				"function decide() {}\ndecide();\n\nmodule.exports = {\n\tdecide,\n};\n",
			);
			track(
				"scripts/other.js",
				"function shout() {}\nshout();\n\nmodule.exports = {\n\tshout,\n};\n",
			);
			track(
				"scripts/caller.js",
				'const core = require("./other");\nrun({ ...core, ...require("./thing").extra });\n',
			);
			const r = run();
			expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  decide");
			expect(r.out).not.toContain("other.js  shout");
		});

		it("counts a file naming the module in a spawned command", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track("scripts/caller.sh", 'node scripts/thing.js --mode "review"\n');
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("does not let a caller of one exporter vouch for another exporting the same name", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track("scripts/lib/other.js", review);
			track("scripts/caller.js", 'require("./thing").review();\n');
			const r = run();
			expect(r.out).toContain("scripts/lib/other.js  review");
			expect(r.out).not.toContain("scripts/thing.js  review");
		});

		describe("a file building a manifest path reaches what the manifest loads (#4136)", () => {
			const host =
				"function buildHostPorts() {}\n\nmodule.exports = { buildHostPorts };\n";
			const seed = () => {
				doc(docline);
				track(
					"scripts/lib/guard-cores.json",
					JSON.stringify({
						PreToolUse: [
							{
								name: "x",
								core: "x-core.js",
								tools: "Bash",
								failure: "open",
								host: "x-host.js",
							},
						],
					}),
				);
				track("scripts/lib/x-host.js", host);
			};

			it("counts the kit that requires each row's host by a built path", () => {
				seed();
				track(
					"scripts/lib/kit.js",
					'const { corePath } = require("./guard-cores.js");\nrequire(corePath(row.host)).buildHostPorts();\n',
				);
				expect(run().out).not.toContain("DEAD-EXPORT");
			});

			it("counts no speller that only names the manifest", () => {
				seed();
				track(
					"scripts/lib/kit.js",
					"// rows from lib/guard-cores.json\nrequire(hostPath).buildHostPorts();\n",
				);
				expect(run().out).toContain(
					"DEAD-EXPORT  scripts/lib/x-host.js  buildHostPorts",
				);
			});
		});

		describe("a file loading the pre-commit gate table's scripts reaches each row's SPEC or PROGRAM (#5628)", () => {
			const seed = (checker: string) => {
				doc(docline);
				track(
					"scripts/lib/precommit-gates.js",
					'const GATES = [{ kind: "checker", script: "scripts/check-x.js" }];\n',
				);
				track("scripts/check-x.js", checker);
			};
			const spec = "const SPEC = {};\n\nmodule.exports = { SPEC };\n";

			it("counts the loader that requires each row's script by fromCoreRoot", () => {
				seed(spec);
				track(
					"scripts/lib/loader.js",
					'const { fromCoreRoot } = require("./precommit-gates.js");\nconst { SPEC } = require(fromCoreRoot(row.script));\n',
				);
				expect(run().out).not.toContain("DEAD-EXPORT");
			});

			it("vouches for no other export of the gate's script", () => {
				seed(
					"const SPEC = {};\nconst helper = () => {};\n\nmodule.exports = { SPEC, helper };\n",
				);
				track(
					"scripts/lib/loader.js",
					'const { fromCoreRoot } = require("./precommit-gates.js");\nconst { SPEC, helper } = require(fromCoreRoot(row.script));\n',
				);
				const out = run().out;
				expect(out).toContain("DEAD-EXPORT  scripts/check-x.js  helper");
				expect(out).not.toContain("scripts/check-x.js  SPEC");
			});

			it("counts no speller that only names the gate table", () => {
				seed(spec);
				track(
					"scripts/lib/loader.js",
					'require("./precommit-gates.js");\nconst { SPEC } = require(scriptPath);\n',
				);
				expect(run().out).toContain("DEAD-EXPORT  scripts/check-x.js  SPEC");
			});
		});

		it("does not take a directory of the module's name as reaching it", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track("scripts/caller.js", 'require("./thing/inner").review();\n');
			expect(run().out).toContain("DEAD-EXPORT  scripts/thing.js  review");
		});
	});

	it("exempts nothing for a comment directly above an entry", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function spare() {}\nspare();\n\nmodule.exports = {\n\t// Kept for check-later.js, which lands with #999.\n\tspare,\n};\n",
		);
		expect(run().out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
	});

	it("scans every name in the one-line export form, not just the first", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\nfunction spare() {}\nused();\nspare();\n\nmodule.exports = { used, spare };\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		const r = run();
		expect(r.out).toContain("DEAD-EXPORT");
		expect(r.out).toContain("spare");
	});

	it("leaves a .js outside §N7's scope alone", () => {
		doc(docline);
		track(
			"lib/thing.js",
			"function spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n",
		);
		expect(run().out).not.toContain("DEAD-EXPORT");
	});

	it("counts the names it cleared in the OK line, and carries them in --json", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\nused();\n\nmodule.exports = {\n\tused,\n};\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		expect(run().out).toContain(
			"every one of 1 name(s) across 1 §N7 export block(s)",
		);
		const envelope = JSON.parse(run("--json").out);
		expect(envelope.exportBlocks).toBe(1);
		expect(envelope.exportedNames).toBe(1);
		expect(envelope.exports_dead).toEqual([]);
	});
	it("reports two files exporting one name and neither consuming it, rather than letting them vouch for each other", () => {
		doc(docline);
		const body =
			"function shared() {}\nshared();\n\nmodule.exports = {\n\tshared,\n};\n";
		track("scripts/one.js", body);
		track("scripts/two.js", body);
		const r = run();
		expect(r.out).toContain("scripts/one.js");
		expect(r.out).toContain("scripts/two.js");
		expect(JSON.parse(run("--json").out).exports_dead).toHaveLength(2);
	});

	it("treats a caller that rebinds the import under the same name as a consumer", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"const HINT = /x/;\nHINT.test('x');\n\nmodule.exports = {\n\tHINT,\n};\n",
		);
		track(
			"scripts/caller.js",
			'const HINT = require("./thing").HINT;\nHINT.test("y");\n',
		);
		expect(run().out).not.toContain("DEAD-EXPORT");
	});

	it("carries the file to go to in its --json finding, not only in the prose", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n",
		);
		const [finding] = JSON.parse(run("--json").out).exports_dead;
		expect(finding.where).toBe("scripts/thing.js");
		expect(finding.pin).toBe("spare");
	});

	it("exempts nothing for a comment above a one-line block", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function spare() {}\nspare();\n\n// Kept for check-later.js, which lands with #999.\nmodule.exports = { spare };\n",
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
		expect(r.out).toContain(
			"keep it with a {module, name, caller} row in docs/export-callers.json",
		);
	});

	describe("the export-callers baseline (#5486)", () => {
		const Callers = "docs/export-callers.json";
		const thing =
			"function used() {}\nfunction spare() {}\nused();\nspare();\n\nmodule.exports = {\n\tused,\n\tspare,\n};\n";
		const missedCaller = "node scripts/load.js thing spare\n";
		const rows = (...r: { module: string; name: string; caller: string }[]) =>
			track(Callers, JSON.stringify(r));
		const row = {
			module: "scripts/thing.js",
			name: "spare",
			caller: "scripts/load.sh",
		};
		const stale =
			"STALE-CALLER  docs/export-callers.json  scripts/thing.js spare <- scripts/load.sh";
		const unread =
			"scripts/load.sh no longer reads spare off scripts/thing.js — make the name file-local, or name the caller that does";
		const expectStale = (detail: string) => {
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain(stale);
			expect(r.out).toContain(detail);
			expect(r.out).toContain(
				"Every STALE-CALLER is a row in docs/export-callers.json that keeps nothing",
			);
			expect(r.out).not.toContain("DEAD-EXPORT");
		};
		beforeEach(() => {
			doc(docline);
			track("scripts/thing.js", thing);
			track("scripts/caller.js", 'require("./thing").used();\n');
		});

		it("keeps a name for a caller the scan misses, while that caller reads it", () => {
			track("scripts/load.sh", missedCaller);
			rows(row);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).not.toContain("DEAD-EXPORT");
			expect(r.out).not.toContain("STALE-CALLER");
		});

		it("reports a row whose caller no longer spells the name or the module as a whole word", () => {
			for (const body of [
				"node scripts/load.js thing\n",
				"spare\n",
				"node scripts/load.js things spare\n",
			]) {
				track("scripts/load.sh", body);
				rows(row);
				expectStale(unread);
			}
		});

		it("reports a row whose caller defines the name for itself", () => {
			track("scripts/load.sh", "const spare = 1;\nthing\n");
			rows(row);
			expectStale(unread);
		});

		it("reports a row whose caller is gone, or is a test", () => {
			rows(row);
			expectStale(unread);
			track("scripts/load.test.ts", missedCaller);
			rows({ ...row, caller: "scripts/load.test.ts" });
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain("scripts/load.test.ts no longer reads spare");
		});

		it("reports a row for a name the module no longer exports", () => {
			track("scripts/load.sh", "node scripts/load.js thing gone\n");
			rows({ ...row, name: "gone" });
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain("scripts/thing.js exports no gone; drop the row");
		});

		it("reports a row the scan no longer needs, since it finds a consumer itself", () => {
			track("scripts/load.sh", missedCaller);
			track("scripts/real.js", 'require("./thing").spare();\n');
			rows(row);
			expectStale("the scan finds a consumer of spare itself; drop the row");
		});

		it("carries the stale rows in --json", () => {
			rows(row);
			const [finding] = JSON.parse(run("--json").out).callers_stale;
			expect(finding.kind).toBe("STALE-CALLER");
			expect(finding.pin).toBe("scripts/thing.js spare <- scripts/load.sh");
		});

		it("is BROKEN on a file that is not an array of string rows", () => {
			for (const body of ["{", '{"module": "x"}', '[{"module": "x"}]']) {
				track(Callers, body);
				const r = run();
				expect(r.status).toBe(2);
				expect(r.out).toContain(
					body === "{"
						? `${Callers} is not JSON`
						: `${Callers} must be an array of {module, name, caller} rows`,
				);
			}
		});

		it("is BROKEN on a baseline that will not read, rather than reading it as absent", () => {
			fs.mkdirSync(path.join(repo, Callers));
			const r = run();
			expect(r.status).toBe(2);
			expect(r.out).toContain(`${Callers} will not read`);
		});

		it("scopes a stale row under --touching by its module, its caller or the baseline", () => {
			track("scripts/load.sh", missedCaller);
			rows(row);
			git("commit", "-qm", "kept");
			const base = git("rev-parse", "HEAD").trim();
			expect(run("--touching", base).out).not.toContain("STALE-CALLER");
			track("scripts/load.sh", "node scripts/load.js thing\n");
			expect(run("--touching", base).out).toContain(stale);
		});
	});

	it("reads the last export block, so a header comment quoting the form cannot hijack the file", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"/*\n*/\nmodule.exports = {\n\tdecoy,\n};\nfunction spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n",
		);
		const r = run();
		expect(r.out).toContain("spare");
		expect(r.out).not.toContain("decoy");
	});

	describe("a name only tests consume (#1348's §G6, #1361)", () => {
		const spare =
			"function spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n";

		it("reports it like a name nothing consumes, naming the tests that do", () => {
			doc(docline);
			track("scripts/thing.js", spare);
			track("scripts/thing.test.ts", 'import { spare } from "./thing";\n');
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
			expect(r.out).toContain(
				"only tests consume spare — scripts/thing.test.ts",
			);
			expect(r.out).toContain(
				"Test through the program or the exports its real callers use and drop the export",
			);
			expect(r.out).toContain("a comment is no fix");
			const envelope = JSON.parse(run("--json").out);
			expect(envelope.exports_dead).toHaveLength(1);
			expect(envelope.exportsTestOnly).toBe(1);
		});

		it("counts test support as a test: a testkit, harness, fixture, stub or fake, and a fixtures directory", () => {
			doc(docline);
			track("scripts/thing.js", spare);
			for (const support of [
				"scripts/lib/thing-testkit.ts",
				"scripts/lib/gate-harness.js",
				"scripts/lib/probe-fixture.ts",
				"scripts/lib/port-stub.ts",
				"scripts/lib/fake-port.ts",
				"scripts/lib/fixtures/probe.js",
			])
				track(support, 'require("../thing").spare;\n');
			expect(JSON.parse(run("--json").out).exportsTestOnly).toBe(1);
		});

		it("leaves it unreported once one non-test file consumes it too", () => {
			doc(docline);
			track("scripts/thing.js", spare);
			track("scripts/thing.test.ts", 'import { spare } from "./thing";\n');
			track("scripts/caller.js", 'require("./thing").spare();\n');
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("exempts the main a guarded program exports for run-in-process", () => {
			doc(docline);
			track(
				"scripts/prog.js",
				"async function main() {}\n\nmodule.exports = { main };\nif (require.main === module) main();\n",
			);
			track("scripts/prog.test.ts", "runInProcessAsync(SCRIPT, [], {});\n");
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("exempts the SPEC a guarded .mts check program exports for the in-process testkit", () => {
			doc(docline);
			track(
				"scripts/check-probe.mts",
				"export const SPEC = {};\n\nif (import.meta.main) runCheck(SPEC);\n",
			);
			track(
				"scripts/check-probe.test.ts",
				'const SCRIPT = path.join(__dirname, "check-probe.mts");\ninProcess(SCRIPT, [], repo);\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("exempts the SPEC a guarded CommonJS check program exports", () => {
			doc(docline);
			track(
				"scripts/check-probe.js",
				"const SPEC = {};\n\nmodule.exports = { SPEC };\nif (require.main === module) runCheck(SPEC);\n",
			);
			track(
				"scripts/check-probe.test.ts",
				'const SCRIPT = path.join(__dirname, "check-probe.js");\ninProcess(SCRIPT, [], repo);\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("still reports a SPEC exported from a file with no entry guard", () => {
			doc(docline);
			track("scripts/check-probe.mts", "export const SPEC = {};\n");
			track(
				"scripts/check-probe.test.ts",
				'import { SPEC } from "./check-probe.mts";\n',
			);
			expect(run().out).toContain("only tests consume SPEC");
		});

		it("still reports a main exported from a file with no require.main guard, which run-in-process cannot drive", () => {
			doc(docline);
			track(
				"scripts/prog.js",
				"function main() {}\n\nmodule.exports = { main };\n",
			);
			track("scripts/prog.test.ts", 'import { main } from "./prog";\n');
			track(
				"scripts/lib/run-in-process.js",
				"const main = entry.exports?.main;\nmain();\n",
			);
			track(
				"scripts/other.js",
				"if (require.main === module) process.exit(0);\n",
			);
			expect(run().out).toContain("only tests consume main");
		});

		it("exempts a module whose header names its unbuilt caller and that caller's ticket", () => {
			doc(docline);
			track(
				"scripts/lib/early.js",
				`/*\n * Built ahead of its caller.\n * Unbuilt caller: scripts/report.js (#575)\n */\n${spare}`,
			);
			track(
				"scripts/lib/brief.js",
				`/** Unbuilt caller: scripts/report.js (#575) */\n${spare}`,
			);
			track(
				"scripts/lib/early.test.ts",
				'import { spare } from "./early";\nimport { spare } from "./brief";\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("does not exempt an unbuilt caller named without its ticket, or outside the header", () => {
			doc(docline);
			track(
				"scripts/lib/early.js",
				`/*\n * Unbuilt caller: scripts/report.js\n */\n${spare}`,
			);
			track(
				"scripts/lib/late.js",
				`/* header */\nconst x = 1;\n// Unbuilt caller: scripts/report.js (#575)\n${spare}`,
			);
			track("scripts/lib/both.test.ts", 'import { spare } from "./early";\n');
			const r = run();
			expect(r.out).toContain("scripts/lib/early.js  spare");
			expect(r.out).toContain("scripts/lib/late.js  spare");
		});

		it("scans no test-kind file as an exporter", () => {
			doc(docline);
			track("scripts/lib/fixtures/probe.js", spare);
			track(
				"scripts/lib/probe.test.ts",
				'require("./fixtures/probe").spare;\n',
			);
			expect(JSON.parse(run("--json").out).exportBlocks).toBe(0);
		});
	});

	it("judges the re-export entry form by the name it exports, not the value behind it", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"const other = { inner: 1 };\nother.inner;\n\nmodule.exports = {\n\tspare: other.inner,\n};\n",
		);
		const r = run();
		expect(r.out).toContain("DEAD-EXPORT");
		expect(r.out).toContain("spare");
	});

	it("says how many entries it could not read, rather than counting them as cleared", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"const rest = {};\nrest.x;\n\nmodule.exports = {\n\t...rest,\n};\n",
		);
		expect(run().out).toContain("1 entr(ies) were of no shape §N7 describes");
		expect(JSON.parse(run("--json").out).exportEntriesUnread).toBe(1);
	});
});
