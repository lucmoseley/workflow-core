// @vitest-environment node

import type { spawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { pgrepSelects, readPgrepArgs } from "./pgrep-args.js";
import { waitUntil } from "./wait-for.ts";

const dropped = (w: string) => readPgrepArgs(["-u", w, "x"]).pattern === "";

describe("a signal spelled as an option is dropped before the flags are read", () => {
	it.each([
		"-9",
		"-0",
		"-64",
		"-129",
		"-192",
		"-STOP",
		"-SIGTERM",
		"-HUP",
		"-RTMIN",
		"-RTMIN+30",
		"-SIGRTMAX-14",
		"-EXIT",
		"-DEBUG",
	])("%s is a signal", (w) => {
		expect(dropped(w)).toBe(true);
	});

	it.each([
		["-65", "past the last real-time signal"],
		["-128", "between the two numbered ranges"],
		["-193", "past the shifted range"],
		["-F", "a capital flag that names no signal"],
		["-P", "another"],
		["-RTMIN+31", "past RTMAX"],
		["-RTMAX-15", "below RTMIN"],
		["-SIGEXIT", "a trap name never takes SIG"],
		["-IOT", "a name kill -l does not list"],
		["-stop", "lower case is a flag run"],
	])("%s — %s — is not", (w) => {
		expect(dropped(w)).toBe(false);
	});

	it("reads -f past a signal whose letters would swallow it", () => {
		expect(readPgrepArgs(["-TSTP", "-f", "land.sh"])).toMatchObject({
			full: true,
			pattern: "land.sh",
		});
	});

	it("reads no -A out of a signal's letters", () => {
		expect(readPgrepArgs(["-ALRM", "-f", "x"]).ancestors).toBe(false);
	});
});

describe("the flags and the pattern", () => {
	it("skips a value-taking flag's value", () => {
		expect(readPgrepArgs(["-u", "lucmo", "-f", "x"])).toMatchObject({
			full: true,
			pattern: "x",
		});
	});

	it("reads -f inside a bundle, and every long spelling", () => {
		expect(readPgrepArgs(["-if", "x"])).toMatchObject({
			full: true,
			icase: true,
		});
		expect(
			readPgrepArgs([
				"--full",
				"--ignore-case",
				"--exact",
				"--inverse",
				"--ignore-ancestors",
				"x",
			]),
		).toEqual({
			full: true,
			icase: true,
			exact: true,
			invert: true,
			ancestors: true,
			pattern: "x",
		});
	});

	it("takes the first bare word as the pattern", () => {
		expect(readPgrepArgs(["a", "b"]).pattern).toBe("a");
	});
});

describe("whether a pattern selects", () => {
	const plain = { exact: false, icase: false, invert: false };
	it.each([
		["bash", "ba", plain, "selects"],
		["bash", "ba", { ...plain, exact: true }, "spares"],
		["bash", "BASH", { ...plain, icase: true }, "selects"],
		["bash", "node", { ...plain, invert: true }, "selects"],
		["bash", "bash", { ...plain, invert: true }, "spares"],
		["bash", "(", plain, "invalid"],
	] as const)("%s by %s under %o: %s", (subject, pattern, a, expected) => {
		expect(pgrepSelects(subject, pattern, a)).toBe(expected);
	});
});

describe("whether a pattern selects agrees with pgrep under C.UTF-8 on a non-ASCII letter (#7794)", () => {
	const marker = `pgrep7794-${process.pid}-é`;
	let child: ReturnType<typeof spawn>;
	let cmdline = "";
	beforeAll(async () => {
		child = keptSpawn("concurrent").spawn(process.execPath, [
			"-e",
			"setInterval(() => {}, 1000)",
			marker,
		]);
		const read = () => fs.readFileSync(`/proc/${child.pid}/cmdline`, "utf8");
		await waitUntil("the child's command line", () => read().includes(marker));
		cmdline = read().replace(/\0$/, "").replaceAll("\0", " ");
	});
	afterAll(() => {
		child.kill();
	});
	const stem = marker.slice(0, -1);

	it.each([
		[`${stem}[[:alpha:]]$`, false],
		[`${stem}[^[:alnum:]]$`, false],
		[`${stem}\\w$`, false],
		[`${stem}\\b`, false],
		[`${stem}É$`, true],
	])("%s, -i %s, selects what pgrep -f selects", (pattern, icase) => {
		const r = spawnSync("pgrep", [...(icase ? ["-i"] : []), "-f", pattern], {
			encoding: "utf8",
			env: { ...process.env, LC_ALL: "C.UTF-8" },
		});
		const real = r.stdout.split("\n").includes(String(child.pid));
		const ours = pgrepSelects(cmdline, pattern, {
			exact: false,
			icase,
			invert: false,
		});
		expect(ours).toBe(real ? "selects" : "spares");
	});
});
