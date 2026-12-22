// @vitest-environment node

import { beforeEach, describe, expect, it } from "vitest";
import {
	check,
	MANIFEST,
	release,
	V1,
	write,
	writeVersion,
} from "./lib/surface-contract-testkit.ts";

describe("check-surface-contract", () => {
	describe("a listed command's argv contract (#655)", () => {
		const cmd = "scripts/x.js";
		const X = {
			positionals: [{ name: "profile", values: ["a", "b"] }, { name: "file" }],
			flags: [{ name: "--data-file" }, { name: "--no-claim" }],
			exit: { 0: "ok", 1: "refused" },
		};
		const commands = (c: Record<string, unknown>) =>
			write(MANIFEST, JSON.stringify({ entryPoints: V1, commands: c }));

		beforeEach(() => {
			commands({ [cmd]: X });
			writeVersion("1.0.1");
			release("v1.0.1");
		});

		it("passes an added flag, positional value, trailing positional and command on a minor cut", () => {
			commands({
				[cmd]: {
					positionals: [
						{ name: "profile", values: ["a", "b", "c"] },
						{ name: "file" },
						{ name: "extra" },
					],
					flags: [...X.flags, { name: "--new" }],
					exit: { ...X.exit, 2: "broken" },
				},
				"scripts/y.js": { positionals: [], flags: [], exit: {} },
			});
			writeVersion("1.1.0");
			expect(check().status).toBe(0);
		});

		it("fails each dropped part on a minor cut, naming it", () => {
			commands({
				[cmd]: {
					positionals: [{ name: "file" }, { name: "profile" }],
					flags: [{ name: "--no-claim" }],
					exit: { 0: "ok" },
				},
			});
			writeVersion("1.1.0");
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				"scripts/x.js no longer takes profile as positional 1",
			);
			expect(r.out).toContain(
				"scripts/x.js no longer lists the flag --data-file",
			);
			expect(r.keys).toEqual([
				"removed:scripts/x.js#--data-file",
				"removed:scripts/x.js#exit:1",
				"removed:scripts/x.js#positional:file",
				"removed:scripts/x.js#positional:profile",
			]);
		});

		it("fails a dropped positional value and a dropped command, naming each", () => {
			commands({});
			writeVersion("1.1.0");
			const gone = check();
			expect(gone.status).toBe(1);
			expect(gone.out).toContain("scripts/x.js is no longer a surface command");
			expect(gone.keys).toEqual(["removed:scripts/x.js"]);
			commands({
				[cmd]: {
					...X,
					positionals: [{ name: "profile", values: ["a"] }, { name: "file" }],
				},
			});
			expect(check().keys).toEqual(["removed:scripts/x.js#profile=b"]);
		});

		it("passes a dropped command on a major cut carrying its migration note", () => {
			commands({});
			writeVersion("2.0.0");
			write("migrations/v2.0.0.md", "# v2.0.0\n");
			expect(check().status).toBe(0);
		});

		it("is broken on a command with no positionals list", () => {
			commands({ [cmd]: { flags: [], exit: {} } });
			const r = check();
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/BROKEN: .*commands are not each/);
		});
	});
});
