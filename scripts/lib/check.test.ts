// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	AGAINST_SPEC,
	buildChecker,
	dir,
	identityRepo,
	LIB,
	registerScratchDir,
	run,
} from "./check-testkit.ts";
import { ENVELOPE_FRAME_KEYS } from "./envelope-frame-keys.js";
import { keptSpawn } from "./kept-spawn.js";
import { localRequires } from "./local-requires.js";
import {
	base as notifyBase,
	readReport as readNotifyReport,
	readRun,
} from "./notify-report.js";
import { runRecordFile } from "./notify-report-testkit.ts";
import { runInProcess, runInProcessAsync } from "./run-in-process.js";

registerScratchDir();

describe("the five outcomes and their exit codes", () => {
	it("OK exits 0 and prints the checker's own OK line", () => {
		const c = buildChecker(`return { okLine: "nothing to report here." };`);
		const r = run(c);
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK: nothing to report here.");
	});

	it("a FAIL finding exits 1, printing the FAIL count with its noun", () => {
		const c = buildChecker(
			`ctx.fail("TAG", "a thing went wrong"); return { noun: "things" };`,
		);
		const r = run(c);
		expect(r.status).toBe(1);
		expect(r.out).toContain("FAIL: 1 things");
	});

	it("a WARN finding exits 0 — real, deliberately not gating", () => {
		const c = buildChecker(
			`ctx.warn("TAG", "a thing is off"); return { noun: "things" };`,
		);
		const r = run(c);
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN: 1 things");
	});

	it("SKIP exits 0 — could not run, and not the repo's fault", () => {
		const c = buildChecker(`ctx.skip("GitHub is unreachable.");`);
		const r = run(c);
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP: GitHub is unreachable.");
	});

	it("BROKEN exits 2, printing its reason — the checker itself cannot do its job", () => {
		const c = buildChecker(`ctx.broken("the roadmap will not parse.");`);
		const r = run(c);
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN: the roadmap will not parse.");
	});

	it("takes the worst severity present as the outcome", () => {
		const c = buildChecker(
			`ctx.warn("W", "minor"); ctx.fail("F", "major"); ctx.warn("W", "minor2"); return { noun: "problems" };`,
		);
		const r = run(c);
		expect(r.status).toBe(1);
		expect(r.out).toContain("FAIL: 1 problems");
	});
});

describe("--warn, the caller-side cap", () => {
	it("demotes a FAIL outcome to WARN and stops it gating", () => {
		const c = buildChecker(
			`ctx.fail("TAG", "a thing went wrong"); return { noun: "things" };`,
		);
		expect(run(c).status).toBe(1);
		const r = run(c, ["--warn"]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN: 1 things");
	});

	it("leaves the finding's own severity alone", () => {
		const c = buildChecker(
			`ctx.fail("TAG", "bad"); return { noun: "things" };`,
		);
		const j = JSON.parse(run(c, ["--warn", "--json"]).stdout);
		expect(j.outcome).toBe("WARN");
		expect(j.findings[0].severity).toBe("FAIL");
	});

	it("cannot cap BROKEN", () => {
		const c = buildChecker(`ctx.broken("unreadable input");`);
		const r = run(c, ["--warn"]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN");
	});

	it("leaves an OK run alone", () => {
		const c = buildChecker(`return { okLine: "clean." };`);
		expect(run(c, ["--warn"]).status).toBe(0);
	});
});

describe("--notify", () => {
	it("exits 0 on every outcome, BROKEN included", () => {
		expect(
			run(buildChecker(`ctx.fail("T","x"); return {};`), ["--notify"]).status,
		).toBe(0);
		expect(
			run(buildChecker(`ctx.broken("bad usage");`), ["--notify"]).status,
		).toBe(0);
		expect(run(buildChecker(`ctx.skip("nope");`), ["--notify"]).status).toBe(0);
	});

	it("still prints the report when it swallows the exit code", () => {
		const r = run(buildChecker(`ctx.broken("bad usage");`), ["--notify"]);
		expect(r.stdout).toContain("BROKEN: bad usage");
	});

	it("stays silent on an OK or SKIP run", () => {
		for (const body of [
			`return { okLine: "clean." };`,
			`ctx.skip("no net");`,
		]) {
			const r = run(buildChecker(body), ["--notify"]);
			expect(r.stdout).toBe("");
			expect(r.stderr).toBe("");
		}
	});

	it("still reports a WARN under --notify", () => {
		const r = run(buildChecker(`ctx.warn("T","iffy"); return { noun: "n" };`), [
			"--notify",
		]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("WARN: 1 n");
		expect(r.stderr).toBe("");
	});

	it("moves the report to stdout", () => {
		const c = buildChecker(
			`ctx.say("detail line"); ctx.fail("T","x"); return { noun: "n" };`,
		);
		const plain = run(c);
		expect(plain.stderr).toContain("detail line");
		expect(plain.stdout).not.toContain("detail line");

		const notified = run(c, ["--notify"]);
		expect(notified.stdout).toContain("detail line");
		expect(notified.stdout).toContain("FAIL: 1 n");
		expect(notified.stderr).toBe("");
	});
});

describe("a screen notice (#3776)", () => {
	const Buffering = "screenNotices: true,";
	const said = `ctx.say("for the model"); ctx.sayNotice("for him"); ctx.warn("T","x"); return { noun: "n" };`;

	it("goes out as one JSON document: the notice on the screen, everything in context", () => {
		const r = run(buildChecker(said, Buffering), ["--notify"]);
		expect(r.status).toBe(0);
		expect(JSON.parse(r.stdout)).toEqual({
			systemMessage: "for him",
			hookSpecificOutput: {
				hookEventName: "SessionStart",
				additionalContext: "for the model\nfor him\nWARN: 1 n",
			},
		});
	});

	it("leaves a run with no notice plain text", () => {
		const r = run(
			buildChecker(`ctx.say("for the model"); return {};`, Buffering),
			["--notify"],
		);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("for the model\n");
	});

	it("prints nothing where there is nothing to say", () => {
		const r = run(buildChecker("return {};", Buffering), ["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
	});

	it("is plain text off --notify", () => {
		const r = run(buildChecker(said, Buffering));
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("for him");
		expect(r.stdout).toBe("");
	});

	it("runs afterReport under --notify, and not under --json", () => {
		const mark = path.join(dir, "after");
		const body = `ctx.sayNotice("for him"); return { afterReport: () => require("node:fs").writeFileSync(${JSON.stringify(mark)}, "x") };`;
		const file = buildChecker(body, Buffering);
		expect(run(file, ["--notify", "--json"]).status).toBe(0);
		expect(fs.existsSync(mark)).toBe(false);
		expect(run(file, ["--notify"]).status).toBe(0);
		expect(fs.existsSync(mark)).toBe(true);
	});

	it("keeps the document whole when afterReport throws, naming it on stderr", () => {
		const body = `ctx.sayNotice("for him"); return { afterReport() { throw new Error("no stamp"); } };`;
		const r = run(buildChecker(body, Buffering), ["--notify"]);
		expect(r.status).toBe(0);
		expect(JSON.parse(r.stdout).systemMessage).toBe("for him");
		expect(r.stderr).toContain("no stamp");
	});
});

describe("stream discipline", () => {
	it("puts human-readable output on stderr by default", () => {
		const c = buildChecker(`ctx.say("a detail"); return { okLine: "clean." };`);
		const r = run(c);
		expect(r.stderr).toContain("a detail");
		expect(r.stderr).toContain("OK: clean.");
		expect(r.stdout).toBe("");
	});

	it("suppresses human output under --json so stdout stays parseable", () => {
		const c = buildChecker(
			`ctx.say("a detail"); ctx.fail("T","x"); return { noun: "n", data: { extra: 1 } };`,
		);
		const r = run(c, ["--json"]);
		expect(r.stderr).toBe("");
		expect(() => JSON.parse(r.stdout)).not.toThrow();
		expect(r.stdout).not.toContain("a detail");
	});

	it("carries human output as `text` under --json-text, and only then", () => {
		const c = buildChecker(
			`ctx.say("a detail"); ctx.fail("T","x"); return {};`,
		);
		expect(JSON.parse(run(c, ["--json"]).stdout).text).toBeUndefined();
		const r = run(c, ["--json", "--json-text"]);
		expect(() => JSON.parse(r.stdout)).not.toThrow();
		expect(JSON.parse(r.stdout).text).toBe("a detail");
	});
});

describe("the --json envelope", () => {
	it("carries the name, outcome, exit code, count and findings", () => {
		const c = buildChecker(
			`ctx.fail("TAG", "a thing"); return { noun: "things", data: { mine: [1, 2] } };`,
		);
		const r = run(c, ["--json"]);
		expect(r.status).toBe(1);
		const j = JSON.parse(r.stdout);
		expect(j.checker).toBe("fixture");
		expect(j.outcome).toBe("FAIL");
		expect(j.exit).toBe(1);
		expect(j.count).toBe(1);
		expect(j.noun).toBe("things");
		expect(j.findings).toEqual([
			{ severity: "FAIL", tag: "TAG", message: "a thing" },
		]);
		expect(j.mine).toEqual([1, 2]);
	});

	it("reports SKIP and BROKEN in the envelope too", () => {
		const skipped = JSON.parse(
			run(buildChecker(`ctx.skip("no net");`), ["--json"]).stdout,
		);
		expect(skipped.outcome).toBe("SKIP");
		expect(skipped.exit).toBe(0);
		expect(skipped.summary).toContain("no net");

		const broken = JSON.parse(
			run(buildChecker(`ctx.broken("bad file");`), ["--json"]).stdout,
		);
		expect(broken.outcome).toBe("BROKEN");
		expect(broken.exit).toBe(2);
	});

	it("does not let the checker's payload clobber the envelope", () => {
		const c = buildChecker(
			`ctx.warn("T", "a real finding");
			 return { noun: "n", data: { findings: [], count: 99, checker: "wrong" } };`,
		);
		const j = JSON.parse(run(c, ["--json"]).stdout);
		expect(j.checker).toBe("fixture");
		expect(j.count).toBe(1);
		expect(j.findings).toHaveLength(1);
		expect(j.findings[0].message).toBe("a real finding");
	});

	it("carries a finding's extra data through", () => {
		const c = buildChecker(
			`ctx.fail("TAG", "a thing", { number: 42, url: "u" }); return {};`,
		);
		const j = JSON.parse(run(c, ["--json"]).stdout);
		expect(j.findings[0].number).toBe(42);
		expect(j.findings[0].url).toBe("u");
	});

	it("carries no key outside ENVELOPE_FRAME_KEYS when the checker adds no data", () => {
		const c = buildChecker(`ctx.fail("TAG", "a thing"); return {};`);
		const j = JSON.parse(run(c, ["--json", "--json-text"]).stdout);
		for (const key of Object.keys(j))
			expect(ENVELOPE_FRAME_KEYS, `unexpected envelope key "${key}"`).toContain(
				key,
			);
	});
});

describe("annotations", () => {
	const inCi = { GITHUB_ACTIONS: "true" };

	it("emits nothing outside Actions", () => {
		const c = buildChecker(
			`ctx.fail("T", "a thing"); ctx.warn("T", "iffy"); return {};`,
		);
		expect(run(c).stdout).not.toContain("::");
	});

	it("emits ::error:: for FAIL and ::warning:: for WARN, on stdout", () => {
		const c = buildChecker(
			`ctx.fail("T","bad"); ctx.warn("T","iffy"); return {};`,
		);
		const r = run(c, [], inCi);
		expect(r.stdout).toContain("::error::bad");
		expect(r.stdout).toContain("::warning::iffy");
	});

	it("demotes the annotation with the exit code under --warn", () => {
		const c = buildChecker(`ctx.fail("T","bad"); return {};`);
		const r = run(c, ["--warn"], inCi);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("::error::");
		expect(r.stdout).toContain("::warning::bad");
	});

	it("annotates BROKEN as an error", () => {
		const r = run(buildChecker(`ctx.broken("cannot parse");`), [], inCi);
		expect(r.stdout).toContain("::error::cannot parse");
	});

	it("emits none on a clean run", () => {
		const r = run(buildChecker(`return { okLine: "clean." };`), [], inCi);
		expect(r.stdout).not.toContain("::");
	});

	it("flattens a multi-line message onto one line", () => {
		const c = buildChecker(
			"ctx.fail('T', 'first line\\n        second line'); return {};",
		);
		const r = run(c, [], inCi);
		expect(r.stdout).toContain("::error::first line second line");
	});

	it("suppresses annotations under --json so stdout stays parseable", () => {
		const c = buildChecker(`ctx.fail("T","bad"); return {};`);
		const r = run(c, ["--json"], inCi);
		expect(r.stdout).not.toContain("::error::");
		expect(() => JSON.parse(r.stdout)).not.toThrow();
	});
});

describe("argv", () => {
	it("exposes bare arguments in order", () => {
		const c = buildChecker(
			`ctx.say("args=" + ctx.args.join(",")); return { okLine: "x" };`,
		);
		expect(run(c, ["one", "--warn", "two"]).stderr).toContain("args=one,two");
	});

	it("keeps a declared flag's value out of the positionals", () => {
		const c = buildChecker(
			`ctx.say("ref=" + ctx.value("--ref", "main") + " args=" + ctx.args.join(","));
			 return { okLine: "x" };`,
			`valueFlags: ["--ref"],`,
		);
		const r = run(c, ["--ref", "origin/main", "path.md"]);
		expect(r.stderr).toContain("ref=origin/main args=path.md");
	});

	it("falls back when a declared flag is absent", () => {
		const c = buildChecker(
			`ctx.say("ref=" + ctx.value("--ref", "main")); return { okLine: "x" };`,
			`valueFlags: ["--ref"],`,
		);
		expect(run(c).stderr).toContain("ref=main");
	});

	it("treats a value-less flag as BROKEN, naming the flag and its usage, not as a finding", () => {
		const c = buildChecker(
			`ctx.value("--ref"); return { okLine: "x" };`,
			`valueFlags: ["--ref"],`,
		);
		const r = run(c, ["--ref"]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("--ref needs a value");
		expect(r.out).toContain("usage:");
	});

	it.each(["--help", "-h"])(
		"answers %s with the usage and exit 0, running nothing",
		(flag) => {
			const c = buildChecker(`ctx.say("RAN"); return { okLine: "x" };`);
			const r = run(c, ["--json", flag]);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("usage: node fixture-check.js [--warn] [--json]\n");
			expect(r.out).not.toContain("RAN");
		},
	);

	describe("an undeclared flag", () => {
		const ran = `ctx.say("RAN"); return { okLine: "x" };`;

		it.each([
			["a boolean", "--bogus"],
			["a --name=value", "--bogus=1"],
		])(
			"refuses %s as BROKEN before run(), naming the flag with usage",
			(_, flag) => {
				const r = run(buildChecker(ran), [flag]);
				expect(r.status).toBe(2);
				expect(r.out).toContain(
					"unknown flag: --bogus\nusage: node fixture-check.js",
				);
				expect(r.out).not.toContain("RAN");
			},
		);

		it("carries the refusal in the --json envelope", () => {
			const r = run(buildChecker(ran), ["--json", "--bogus"]);
			expect(JSON.parse(r.stdout)).toMatchObject({
				outcome: "BROKEN",
				exit: 2,
			});
			expect(JSON.parse(r.stdout).summary).toContain("unknown flag: --bogus");
		});

		it("refuses a declared flag spelled --name=value, which has() never sees", () => {
			const r = run(buildChecker(ran, `flags: ["--all"],`), ["--all=1"]);
			expect(r.status).toBe(2);
			expect(r.out).toContain("--all takes its value as the next argument");
		});

		it("accepts a declared boolean", () => {
			const c = buildChecker(
				`ctx.say("all=" + ctx.has("--all")); return { okLine: "x" };`,
				`flags: ["--all"],`,
			);
			const r = run(c, ["--all"]);
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("all=true");
		});

		it("accepts a declared value flag", () => {
			const c = buildChecker(
				`ctx.say("ref=" + ctx.value("--ref")); return { okLine: "x" };`,
				`valueFlags: ["--ref"],`,
			);
			expect(run(c, ["--ref", "main"]).stderr).toContain("ref=main");
		});

		it("skips a declared value flag's value, even one starting --", () => {
			const c = buildChecker(
				`ctx.say("RAN"); return { okLine: "x" };`,
				`valueFlags: ["--why"],`,
			);
			const r = run(c, ["--why", "--bogus"]);
			expect(r.status).toBe(0);
			expect(r.out).toContain("RAN");
		});

		it("accepts the library's own flags undeclared", () => {
			const r = run(buildChecker(ran), ["--warn", "--json-text"]);
			expect(r.status).toBe(0);
			expect(r.out).toContain("RAN");
		});

		it("accepts --root undeclared on a direction-gating checker", () => {
			const c = buildChecker(
				`ctx.say("args=" + ctx.args.join(",")); return { okLine: "x" };`,
				`against: { profile: "cli-args", materialise: "tree" },`,
			);
			const r = run(c, ["--root", dir, "kept"]);
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("args=kept");
		});

		it("does not refuse a token after --", () => {
			const c = buildChecker(
				`ctx.say("args=" + ctx.args.join(",")); return { okLine: "x" };`,
			);
			const r = run(c, ["--", "--bogus"]);
			expect(r.status).toBe(0);
		});

		it("refuses before --against or the module gate run, naming the unknown flag", () => {
			const c = buildChecker(ran, `module: "no-such-module",`);
			const r = run(c, ["--bogus", "--against", "HEAD"]);
			expect(r.status).toBe(2);
			expect(r.out).toContain("unknown flag: --bogus");
		});

		it("loses to --help", () => {
			const r = run(buildChecker(ran), ["--bogus", "--help"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("usage: node fixture-check.js [--warn] [--json]\n");
		});
	});

	it("usageError is BROKEN and prints the usage line", () => {
		const c = buildChecker(
			`ctx.usageError("--days must be a positive number.");`,
		);
		const r = run(c);
		expect(r.status).toBe(2);
		expect(r.out).toContain("--days must be a positive number.");
		expect(r.out).toContain("usage: node fixture-check.js");
	});

	describe("numberValue", () => {
		const numberChecker = (bound: string) =>
			buildChecker(
				`ctx.say("n=" + ctx.numberValue("--n", 5, "${bound}")); return { okLine: "x" };`,
				`valueFlags: ["--n"],`,
			);

		it("reads the flag's number, or the fallback where it is absent", () => {
			const c = numberChecker("positive");
			expect(run(c, ["--n", "2.5"]).stderr).toContain("n=2.5");
			expect(run(c).stderr).toContain("n=5");
		});

		it.each([
			["positive", "0", "--n must be a positive number."],
			["positive", "abc", "--n must be a positive number."],
			["non-negative", "-1", "--n must be a non-negative number."],
			["non-negative", "Infinity", "--n must be a non-negative number."],
		])(
			"refuses a %s flag given %s as a usage error, naming the flag and the number it must be",
			(bound, given, message) => {
				const r = run(numberChecker(bound), ["--n", given]);
				expect(r.status).toBe(2);
				expect(r.out).toContain(message);
			},
		);

		it("takes zero where the bound is non-negative", () => {
			const r = run(numberChecker("non-negative"), ["--n", "0"]);
			expect(r.stderr).toContain("n=0");
		});
	});
});

describe("an unexpected throw", () => {
	it("is BROKEN, not a finding, and carries the stack", () => {
		const c = buildChecker(
			`throw new TypeError("undefined is not a function");`,
		);
		const r = run(c);
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN");
		expect(r.out).toContain("undefined is not a function");
		expect(r.out).toContain("fixture-check.js");
	});
});

const spawnRun = (
	file: string,
	args: string[],
	env: Record<string, string> = {},
) => {
	const r = keptSpawn("boundary").spawnSync("node", [file, ...args], {
		cwd: dir,
		encoding: "utf8",
		env: { ...process.env, GITHUB_ACTIONS: "", ...env },
	});
	return { status: r.status, stdout: r.stdout, out: `${r.stdout}${r.stderr}` };
};

describe("an async run() (#1586)", () => {
	const spawned = (body: string, spec = "", args: string[] = []) =>
		spawnRun(buildChecker(body, spec, "async"), args);

	it("is awaited, its resolved value read as the result", () => {
		const r = spawned(`return { okLine: "awaited and clean." };`);
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK: awaited and clean.");
	});

	it("gates on a FAIL raised after the await", () => {
		const r = spawned(`ctx.fail("F", "late"); return { noun: "late things" };`);
		expect(r.status).toBe(1);
		expect(r.out).toContain("FAIL: 1 late things");
	});

	it("SKIPs on ctx.skip after the await", () => {
		const r = spawned(`ctx.skip("GitHub is unreachable.");`);
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP: GitHub is unreachable.");
	});

	it("is BROKEN on ctx.broken after the await", () => {
		const r = spawned(`ctx.broken("the payload will not parse.");`);
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN: the payload will not parse.");
	});

	it("is BROKEN with the stack on any other rejection", () => {
		const r = spawned(`throw new TypeError("late failure");`);
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"unhandled error in fixture: TypeError: late failure",
		);
		expect(r.out).toContain("fixture-check.js");
	});

	it("is BROKEN, not a silent OK, when its Promise never settles", () => {
		const r = spawned("await new Promise(() => {});");
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"run() returned a Promise that never settled — every await in run() must resolve or reject.",
		);
	});

	it("reaches the --json envelope through the same finish()", () => {
		const r = spawned(`ctx.fail("F", "late"); return { noun: "x" };`, "", [
			"--json",
		]);
		expect(r.status).toBe(1);
		const j = JSON.parse(r.stdout);
		expect(j.outcome).toBe("FAIL");
		expect(j.count).toBe(1);
	});

	it("is refused as BROKEN under --against, naming the gap", () => {
		const r = spawned("return {};", AGAINST_SPEC, ["--against", "HEAD"]);
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"fixture declares `against` and its run() is async, but --against has no async path yet",
		);
	});

	it("is refused as BROKEN where a plain run() returns a Promise on an against spec", () => {
		const file = buildChecker(
			`return Promise.reject(new Error("never seen"));`,
			AGAINST_SPEC,
		);
		const r = run(file);
		expect(r.status).toBe(2);
		expect(r.out).toContain("--against has no async path yet");
		expect(r.out).not.toContain("never seen");
	});

	it("is refused as BROKEN under --against where a plain run() returns a Promise", () => {
		const root = identityRepo.instantiate(
			fs.mkdtempSync(path.join(dir, "repo-")),
			"seeded",
		);
		const git = (...a: string[]) => spawnSync("git", a, { cwd: root });
		const file = path.join(root, "fixture-check.js");
		fs.copyFileSync(
			buildChecker("return Promise.resolve({});", AGAINST_SPEC),
			file,
		);
		git("add", "--", "fixture-check.js");
		const r = runInProcess(file, ["--against", "HEAD"], {
			cwd: root,
			env: { ...process.env, GITHUB_ACTIONS: "" },
		});
		expect(r.status).toBe(2);
		expect(r.stdout + r.stderr).toContain("--against has no async path yet");
	});

	it("folds a rejection run() started but never awaited as a throw", () => {
		const r = spawned(
			`const stray = Promise.reject(new Error("never awaited"));
			 await later();
			 await stray;`,
		);
		expect(r.status).toBe(2);
		expect(r.out).toContain("unhandled error in fixture: Error: never awaited");
		expect(r.out).not.toContain("threw before it could check anything");
	});

	it("SKIPs where that stray rejection is a ctx.skip", () => {
		const r = spawned(
			`const stray = (async () => ctx.skip("GitHub is unreachable."))();
			 await later();
			 await stray;`,
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP: GitHub is unreachable.");
	});

	it("exits 0 under --notify on BROKEN, printing it", () => {
		const r = spawned(`ctx.broken("late breakage.");`, "", ["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("BROKEN: late breakage.");
	});
});

describe("the summary line", () => {
	it("is <SEVERITY>: <count> <the checker's own noun>", () => {
		const c = buildChecker(
			`ctx.fail("T","a"); ctx.fail("T","b"); ctx.fail("T","c"); return { noun: "unplaced issues" };`,
		);
		expect(run(c).stderr).toContain("FAIL: 3 unplaced issues");
	});

	it("honours an explicit count over the finding total", () => {
		const c = buildChecker(
			`ctx.fail("T","one surface"); return { noun: "citations", count: 17 };`,
		);
		expect(run(c).stderr).toContain("FAIL: 17 citations");
	});

	it("counts WARN findings when they are what drove the outcome", () => {
		const c = buildChecker(
			`ctx.warn("T","a"); ctx.warn("T","b"); return { noun: "stale entries" };`,
		);
		expect(run(c).stderr).toContain("WARN: 2 stale entries");
	});
});

describe("dirtied() — the clean-but-changed-a-tracked-file channel (mantahostels#2665)", () => {
	it("prints the note after the OK summary, as the new last line", () => {
		const c = buildChecker(
			`ctx.dirtied("data/x.json needs committing."); return { okLine: "clean." };`,
		);
		const lines = run(c).stderr.trim().split("\n");
		expect(lines.at(-1)).toBe("data/x.json needs committing.");
		expect(lines.some((l) => l.startsWith("OK: clean."))).toBe(true);
		expect(
			lines.indexOf(lines.find((l) => l.startsWith("OK:")) ?? ""),
		).toBeLessThan(lines.length - 1);
	});

	it("prints nothing extra when a run never calls it", () => {
		const c = buildChecker(`return { okLine: "clean." };`);
		expect(run(c).stderr.trim()).toBe("OK: clean.");
	});

	it("prints after the summary on SKIP too", () => {
		const c = buildChecker(
			`ctx.dirtied("data/x.json needs committing."); ctx.skip("nothing to check here.");`,
		);
		const lines = run(c).stderr.trim().split("\n");
		expect(lines.at(-1)).toBe("data/x.json needs committing.");
	});

	it("is suppressed under --notify, matching --notify's own OK/SKIP silence", () => {
		const c = buildChecker(
			`ctx.dirtied("data/x.json needs committing."); return { okLine: "clean." };`,
		);
		const r = run(c, ["--notify"]);
		expect(r.stdout).toBe("");
		expect(r.stderr).toBe("");
	});

	it("carries no --json envelope key — say() only, nothing reads it yet", () => {
		const c = buildChecker(
			`ctx.dirtied("data/x.json needs committing."); return { okLine: "clean." };`,
		);
		const r = run(c, ["--json"]);
		expect(JSON.parse(r.stdout)).not.toHaveProperty("dirty");
	});

	it("makes the note read as non-clean under status-report.js's own OK:/SKIP: regexes", () => {
		const c = buildChecker(
			`ctx.dirtied("data/x.json needs committing."); return { okLine: "clean." };`,
		);
		const lastLine = run(c).stderr.trim().split("\n").at(-1) ?? "";
		expect(lastLine).not.toMatch(/^OK:/);
		expect(lastLine).not.toMatch(/^SKIP:/);
	});
});

describe("gaps a review pass found", () => {
	it("rejects a flag whose value is the next flag, naming the flag that needs a value", () => {
		const c = buildChecker(
			`ctx.say("days=" + ctx.value("--days")); return { okLine: "x" };`,
			`valueFlags: ["--days"],`,
		);
		const r = run(c, ["--days", "--json"]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("--days needs a value");
	});

	it("counts nothing on a run that did not complete", () => {
		const c = buildChecker(
			`ctx.fail("T", "found before the wheels came off"); ctx.skip("GitHub unreachable.");`,
		);
		const r = run(c, ["--json"]);
		const j = JSON.parse(r.stdout);
		expect(j.outcome).toBe("SKIP");
		expect(j.count).toBe(0);
		expect(j.summary).toBe("SKIP: GitHub unreachable.");
		expect(j.findings).toHaveLength(1);
	});

	it("does the same for a run that broke", () => {
		const c = buildChecker(
			`ctx.fail("T", "found first"); ctx.broken("the roadmap will not parse.");`,
		);
		const j = JSON.parse(run(c, ["--json"]).stdout);
		expect(j.outcome).toBe("BROKEN");
		expect(j.count).toBe(0);
	});

	it("--notify --json keeps exit 0 and still emits the envelope", () => {
		const c = buildChecker(`ctx.broken("cannot reach the API.");`);
		const r = run(c, ["--notify", "--json"]);
		expect(r.status).toBe(0);
		const j = JSON.parse(r.stdout);
		expect(j.outcome).toBe("BROKEN");
		expect(j.exit).toBe(0);
	});

	it("writes an envelope past the pipe buffer without truncating it", () => {
		const c = buildChecker(
			`for (let i = 0; i < 4000; i++) ctx.fail("T", "finding number " + i + " with enough text to matter");
			 return { noun: "things" };`,
		);
		const r = run(c, ["--json"]);
		expect(r.stdout.length).toBeGreaterThan(200_000);
		const j = JSON.parse(r.stdout);
		expect(j.findings).toHaveLength(4000);
	});
});

describe("a crash before runCheck can catch it", () => {
	const crasher = () => {
		const file = path.join(dir, "crash-check.js");
		fs.writeFileSync(
			file,
			`require(${JSON.stringify(LIB)});
require("./no-such-module-at-all.js");
`,
		);
		return file;
	};

	it("reports BROKEN on stderr and exits 2", () => {
		const r = run(crasher());
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("BROKEN");
		expect(r.stderr).toContain("no-such-module-at-all");
	});

	it("reports on STDOUT under --notify, and still exits 0", () => {
		const r = run(crasher(), ["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("BROKEN");
		expect(r.stderr).toBe("");
	});

	it("keeps stdout a single parseable envelope under --json", () => {
		const r = run(crasher(), ["--json"]);
		expect(r.status).toBe(2);
		expect(JSON.parse(r.stdout)).toMatchObject({ outcome: "BROKEN" });
	});

	it("reports a throw from the argv parse too", () => {
		const file = path.join(dir, "argv-check.js");
		fs.writeFileSync(
			file,
			`const { runCheck } = require(${JSON.stringify(LIB)});
runCheck({
  name: "fixture",
  usage: "node argv-check.js",
  get valueFlags() { throw new Error("argv parse blew up"); },
  run() { return {}; },
});
`,
		);
		const r = run(file, ["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("argv parse blew up");
	});
});

describe("persist mode", () => {
	const readReport = (name: string) => {
		const report = readNotifyReport(name);
		if (report === null) throw new Error(`no ${name} report`);
		return report;
	};
	let persistEnv: Record<string, string>;

	beforeEach(() => {
		const config = path.join(dir, "claude");
		const repo = path.join(dir, "repo");
		vi.stubEnv("CLAUDE_CONFIG_DIR", config);
		vi.stubEnv("CLAUDE_PROJECT_DIR", repo);
		vi.stubEnv("WFC_CLAUDE_CONFIG_A", undefined);
		vi.stubEnv("WFC_CLAUDE_CONFIG_B", undefined);
		vi.stubEnv("WFC_CLAUDE_CONFIG_C", undefined);
		fs.mkdirSync(repo, { recursive: true });
		persistEnv = {
			WFC_NOTIFY_PERSIST: "1",
			CLAUDE_CONFIG_DIR: config,
			CLAUDE_PROJECT_DIR: repo,
			WFC_CLAUDE_CONFIG_A: "",
			WFC_CLAUDE_CONFIG_B: "",
			WFC_CLAUDE_CONFIG_C: "",
		};
	});

	const readStateFiles = () => {
		try {
			return fs.readdirSync(notifyBase()).sort();
		} catch {
			return [];
		}
	};

	it("writes the report to a file and nothing to stdout", () => {
		const c = buildChecker(
			`ctx.say("detail line"); ctx.fail("T","x"); return { noun: "n" };`,
		);
		const r = run(c, ["--notify"], persistEnv);

		expect(r.stdout).toBe("");
		expect(r.status).toBe(0);
		const report = readReport("fixture");
		expect(report.outcome).toBe("FAIL");
		expect(report.text).toBe("detail line\nFAIL: 1 n\n");
	});

	it("keeps an async checker's report when its main is awaited in-process", async () => {
		const file = path.join(dir, "fixture-check.js");
		fs.writeFileSync(
			file,
			`const { runCheck } = require(${JSON.stringify(LIB)});
const main = () => runCheck({
  name: "fixture",
  usage: "node fixture-check.js",
  async run(ctx) { ctx.fail("T", "x"); return { noun: "n" }; },
});
module.exports = { main };
if (require.main === module) main();
`,
		);
		const r = await runInProcessAsync(file, ["--notify"], {
			cwd: dir,
			env: { ...process.env, GITHUB_ACTIONS: "", ...persistEnv },
		});

		expect(r.status).toBe(0);
		const report = readReport("fixture");
		expect(report.outcome).toBe("FAIL");
		expect(report.text).toBe("FAIL: 1 n\n");
	});

	it("carries the checker's delivery stamp into the report", () => {
		const c = buildChecker(
			`ctx.fail("T","x"); return { noun: "n", stamp: "sig-1" };`,
		);
		run(c, ["--notify"], persistEnv);

		expect(readReport("fixture").stamp).toBe("sig-1");
	});

	it("stamps the report with the session it ran in", () => {
		const c = buildChecker(`ctx.fail("T","x"); return { noun: "n" };`);
		run(c, ["--notify"], { ...persistEnv, CLAUDE_CODE_SESSION_ID: "s-own" });
		expect(readReport("fixture").owner).toBe("s-own");
	});

	it("carries no stamp where the checker returned none", () => {
		run(
			buildChecker(`ctx.fail("T","x"); return { noun: "n" };`),
			["--notify"],
			persistEnv,
		);

		expect(readReport("fixture").stamp).toBeNull();
	});

	it("carries the checker's whole stamps map into the report", () => {
		const c = buildChecker(
			`ctx.fail("T","x"); return { noun: "n", stamps: { "fixture-a": "sig-a", "fixture-b": "sig-b" } };`,
		);
		run(c, ["--notify"], persistEnv);

		expect(readReport("fixture").stamps).toEqual({
			"fixture-a": "sig-a",
			"fixture-b": "sig-b",
		});
	});

	it("carries an empty stamps map where the checker returned none", () => {
		run(
			buildChecker(`ctx.fail("T","x"); return { noun: "n" };`),
			["--notify"],
			persistEnv,
		);

		expect(readReport("fixture").stamps).toEqual({});
	});

	it("persists exactly what --notify would have printed", () => {
		const body = `ctx.say("first"); ctx.say(""); ctx.say("second"); ctx.warn("T","x"); return { noun: "n" };`;
		const printed = run(buildChecker(body), ["--notify"]).stdout;
		expect(printed).toBe("first\n\nsecond\nWARN: 1 n\n");
		run(buildChecker(body), ["--notify"], persistEnv);
		expect(readReport("fixture").text).toBe(printed);
	});

	it("writes a file with empty text for an OK run", () => {
		run(buildChecker(`return { okLine: "clean." };`), ["--notify"], persistEnv);
		const report = readReport("fixture");
		expect(report.outcome).toBe("OK");
		expect(report.text).toBe("");
	});

	it("records the outcome of a SKIP and a BROKEN run too", () => {
		run(buildChecker(`ctx.skip("no net");`), ["--notify"], persistEnv);
		expect(readReport("fixture").outcome).toBe("SKIP");
		run(buildChecker(`ctx.broken("bad usage");`), ["--notify"], persistEnv);
		const broken = readReport("fixture");
		expect(broken.outcome).toBe("BROKEN");
		expect(broken.text).toBe("BROKEN: bad usage\n");
	});

	it("wraps the run in an open record and closes it at the end", () => {
		const c = buildChecker(
			`const fs = require("node:fs");
       ctx.say("open while running: " + fs.existsSync(${JSON.stringify("RUNFILE")}));
       return { okLine: "clean." };`,
		);
		fs.writeFileSync(
			c,
			fs
				.readFileSync(c, "utf8")
				.replace('"RUNFILE"', JSON.stringify(runRecordFile("fixture"))),
		);

		run(c, ["--notify"], persistEnv);
		expect(readReport("fixture").text).toContain("open while running: true");
		expect(readRun("fixture")).toBeNull();
		expect(readStateFiles()).toEqual(["fixture.report.json"]);
	});

	it("times the run, and records the elapsed time rather than a clock", () => {
		const fixtureGlobals = globalThis as {
			advanceClock?: (ms: number) => void;
		};
		vi.useFakeTimers({ toFake: ["Date", "performance"], now: 1_000_000 });
		fixtureGlobals.advanceClock = (ms) => vi.advanceTimersByTime(ms);
		try {
			run(
				buildChecker(`advanceClock(250); return { okLine: "clean." };`),
				["--notify"],
				{ ...persistEnv, WFC_NOW: "2026-01-01T00:00:00Z" },
			);
		} finally {
			vi.useRealTimers();
			delete fixtureGlobals.advanceClock;
		}
		expect(readReport("fixture").durationMs).toBe(250);
	});

	it("persists an async run's report through the same finish() (#1586)", () => {
		const c = buildChecker(
			`ctx.fail("T","x"); return { noun: "n" };`,
			"",
			"async",
		);
		const r = spawnRun(c, ["--notify"], persistEnv);

		expect(r.stdout).toBe("");
		expect(r.status).toBe(0);
		expect(readReport("fixture").outcome).toBe("FAIL");
	});

	it("persists a crash that lands outside runCheck", () => {
		const file = path.join(dir, "crash-check.js");
		fs.writeFileSync(
			file,
			`require(${JSON.stringify(LIB)});
require("./no-such-module-at-all.js");
`,
		);
		const r = run(file, ["--notify"], persistEnv);

		expect(r.stdout).toBe("");
		expect(r.status).toBe(0);
		const report = readReport("crash-check");
		expect(report.outcome).toBe("BROKEN");
		expect(report.text).toContain("no-such-module-at-all");
	});

	it("files an .mts checker's crash under its stem", () => {
		const file = path.join(dir, "crash-check.mts");
		fs.writeFileSync(
			file,
			`import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
require(${JSON.stringify(LIB)});
require("./no-such-module-at-all.js");
`,
		);
		spawnRun(file, ["--notify"], persistEnv);

		expect(readReport("crash-check").outcome).toBe("BROKEN");
	});

	it("leaves --notify on stdout when the variable is absent", () => {
		const c = buildChecker(
			`ctx.say("detail line"); ctx.fail("T","x"); return {};`,
		);
		const { WFC_NOTIFY_PERSIST: _unset, ...withoutIt } = persistEnv;
		const r = run(c, ["--notify"], withoutIt);
		expect(r.stdout).toContain("detail line");
		expect(readStateFiles()).toEqual([]);
	});

	it("ignores a value that is not exactly 1", () => {
		const c = buildChecker(
			`ctx.say("detail line"); ctx.fail("T","x"); return {};`,
		);
		for (const value of ["0", "true", "yes"]) {
			const r = run(c, ["--notify"], {
				...persistEnv,
				WFC_NOTIFY_PERSIST: value,
			});
			expect(r.stdout).toContain("detail line");
		}
		expect(readStateFiles()).toEqual([]);
	});

	it("leaves a hand run on stderr with the variable set", () => {
		const c = buildChecker(
			`ctx.say("detail line"); ctx.fail("T","x"); return {};`,
		);
		const r = run(c, [], persistEnv);
		expect(r.stderr).toContain("detail line");
		expect(r.stdout).toBe("");
		expect(r.status).toBe(1);
		expect(readStateFiles()).toEqual([]);
	});

	it("leaves the --json envelope and its exit code alone", () => {
		const c = buildChecker(
			`ctx.say("detail line"); ctx.fail("T","x"); return {};`,
		);
		const r = run(c, ["--json", "--notify"], persistEnv);
		const j = JSON.parse(r.stdout);
		expect(j.checker).toBe("fixture");
		expect(j.outcome).toBe("FAIL");
		expect(j.exit).toBe(0);
		expect(readStateFiles()).toEqual([]);
	});

	it("falls back to stdout when the write cannot land", () => {
		const c = buildChecker(
			`ctx.say("detail line"); ctx.fail("T","x"); return {};`,
		);
		const blocked = path.join(dir, "blocked");
		fs.writeFileSync(blocked, "not a directory");
		const under = path.join(blocked, "claude");
		const r = run(c, ["--notify"], {
			...persistEnv,
			CLAUDE_CONFIG_DIR: under,
			WFC_CLAUDE_CONFIG_A: under,
			WFC_CLAUDE_CONFIG_B: under,
			WFC_CLAUDE_CONFIG_C: under,
		});
		expect(r.stdout).toContain("detail line");
		expect(r.status).toBe(0);
	});
});

describe("the harness's import closure", () => {
	const arbiterOrNotify = /[/\\](?:arbiter-[^/\\]+|notify-report)\.js$/;

	const readLoadedModules = (
		args: string[],
		env: Record<string, string> = {},
	) => {
		const out = path.join(dir, "loaded.json");
		const file = path.join(dir, "closure-check.js");
		fs.writeFileSync(
			file,
			`process.on("exit", () => require("node:fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify(Object.keys(require.cache))));
const { runCheck } = require(${JSON.stringify(LIB)});
runCheck({ name: "closure", usage: "node closure-check.js", run() { return { okLine: "clean." }; } });
`,
		);
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[file, ...args],
			{
				cwd: dir,
				encoding: "utf8",
				env: { ...process.env, GITHUB_ACTIONS: "", ...env },
			},
		);
		expect(r.status).toBe(0);
		return JSON.parse(fs.readFileSync(out, "utf8")) as string[];
	};

	it("loads no arbiter module to import the harness and run a check", () => {
		const modules = readLoadedModules([]);
		expect(modules).toContain(LIB);
		expect(modules.filter((m) => arbiterOrNotify.test(m))).toEqual([]);
	});

	it("still reaches notify-report.js under persist mode", () => {
		const modules = readLoadedModules(["--notify"], {
			WFC_NOTIFY_PERSIST: "1",
			CLAUDE_CONFIG_DIR: path.join(dir, "claude"),
			CLAUDE_PROJECT_DIR: dir,
			WFC_CLAUDE_CONFIG_A: "",
			WFC_CLAUDE_CONFIG_B: "",
			WFC_CLAUDE_CONFIG_C: "",
		});
		expect(modules).toContain(path.join(__dirname, "notify-report.js"));
	});

	it("has no literal require path to an arbiter module", () => {
		const seen = new Set<string>();
		const walk = (file: string) => {
			if (seen.has(file)) return;
			seen.add(file);
			const src = fs.readFileSync(file, "utf8");
			for (const req of localRequires(src))
				walk(createRequire(file).resolve(req));
		};
		walk(LIB);
		expect(seen).toContain(path.join(__dirname, "persist-mode.js"));
		expect([...seen].filter((m) => arbiterOrNotify.test(m))).toEqual([]);
	});
});

describe("the --json envelope's per-finding keys", () => {
	it("uses each finding's explicit key", () => {
		const c = buildChecker(
			`ctx.fail("T", "message that moves", {}, "T\\t#7"); return {};`,
		);
		expect(JSON.parse(run(c, ["--json"]).stdout).keys).toEqual(["T\t#7"]);
	});

	it("is unchanged when only the finding's message moves", () => {
		const before = JSON.parse(
			run(
				buildChecker(
					`ctx.fail("T", "3 of 9 unticked", {}, "T\\t#7"); return {};`,
				),
				["--json"],
			).stdout,
		).keys;
		const after = JSON.parse(
			run(
				buildChecker(
					`ctx.fail("T", "2 of 9 unticked", {}, "T\\t#7"); return {};`,
				),
				["--json"],
			).stdout,
		).keys;
		expect(after).toEqual(before);
	});

	it("falls back to tag and message where a checker keys nothing", () => {
		const c = buildChecker(`ctx.warn("T", "a thing"); return {};`);
		expect(JSON.parse(run(c, ["--json"]).stdout).keys).toEqual(["T\ta thing"]);
	});

	it("sorts and deduplicates, so two runs of one finding set match byte for byte", () => {
		const c = buildChecker(
			`ctx.fail("B","x",{},"k2"); ctx.fail("A","y",{},"k1"); ctx.warn("C","z",{},"k1"); return {};`,
		);
		expect(JSON.parse(run(c, ["--json"]).stdout).keys).toEqual(["k1", "k2"]);
	});

	it("prefers the explicit key argument over one in the finding's data", () => {
		const c = buildChecker(
			`ctx.fail("T","x",{ key: "from-data" },"explicit"); return {};`,
		);
		expect(JSON.parse(run(c, ["--json"]).stdout).keys).toEqual(["explicit"]);
	});

	it("is empty on a SKIP, even where findings were raised first", () => {
		const c = buildChecker(
			`ctx.fail("T","x",{},"k1"); ctx.skip("github is down");`,
		);
		const j = JSON.parse(run(c, ["--json"]).stdout);
		expect(j.outcome).toBe("SKIP");
		expect(j.keys).toEqual([]);
		expect(j.findings).toHaveLength(1);
	});

	it("is empty on a BROKEN", () => {
		const c = buildChecker(
			`ctx.fail("T","x",{},"k1"); ctx.broken("cannot run");`,
		);
		const j = JSON.parse(run(c, ["--json"]).stdout);
		expect(j.outcome).toBe("BROKEN");
		expect(j.keys).toEqual([]);
	});
});
