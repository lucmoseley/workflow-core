// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readAudits } from "./read-audit.js";
import {
	audited,
	checkout,
	childLinks,
	doubtOf,
	outsideDir,
	quoted,
	spawns,
	spawnsNode,
	TEST_FILE,
	untraced,
} from "./read-audit-testkit.ts";

describe("a child outside the checkout that is handed it (#4982)", () => {
	describe("with no tracer", () => {
		it("doubts a child whose environment names a checkout path", () => {
			const root = checkout();
			const body = spawns("cat", [], outsideDir(), {
				env: { RULES: path.join(root, ".claude") },
			});
			expect(doubtOf(untraced(root, body))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a moved value that respells a standing path, though its path was looked up before (#5050)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const body = [
				spawns("cat", [], cwd),
				childLinks(root, link),
				spawns("cat", [], cwd, { env: { RULES: `${link}/` } }),
			].join("\n");
			const log = audited(root, TEST_FILE, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a path a moved value adds to the standing one's, though it was looked up before (#5139)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const other = outsideDir();
			const moved = { RULES: `${link}${path.delimiter}${other}` };
			const body = [
				spawns("cat", [], cwd, { env: moved }),
				childLinks(root, link),
				spawns("cat", [], cwd, { env: moved }),
			].join("\n");
			const log = audited(root, TEST_FILE, body, {
				env: { RULES: other },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("answers from the lookup cache a standing path a moved value keeps, so a child's link to it goes unseen (#5139)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const moved = { RULES: `${outsideDir()}${path.delimiter}${link}` };
			const body = [
				spawns("cat", [], cwd, { env: moved }),
				childLinks(root, link),
				spawns("cat", [], cwd, { env: moved }),
			].join("\n");
			const log = audited(root, TEST_FILE, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(TEST_FILE)) ?? "").not.toMatch(
				/by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a standing variable's path once the process made a link (#5050)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const body = [
				spawns("cat", [], cwd),
				`require("node:fs").symlinkSync(${quoted(root)}, ${quoted(link)});`,
				spawns("cat", [], cwd),
			].join("\n");
			const log = audited(root, TEST_FILE, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a standing variable's path once the process moves a directory over one above it (#5132)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const staged = path.join(cwd, "staged");
			const linker = `const fs = require("node:fs"); fs.mkdirSync(${quoted(staged)}); fs.symlinkSync(${quoted(root)}, ${quoted(path.join(staged, "in"))});`;
			const body = [
				spawns("cat", [], cwd),
				spawnsNode(linker),
				`require("node:fs").renameSync(${quoted(staged)}, ${quoted(path.join(cwd, "sub"))});`,
				spawns("cat", [], cwd),
			].join("\n");
			const log = audited(root, TEST_FILE, body, {
				env: { RULES: path.join(cwd, "sub", "in") },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("keeps a standing variable's lookup once the process removes a path apart from it (#5132)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const apart = outsideDir();
			const body = [
				spawns("cat", [], cwd),
				childLinks(root, link),
				`require("node:fs").rmSync(${quoted(apart)}, { recursive: true });`,
				spawns("cat", [], cwd),
			].join("\n");
			const log = audited(root, TEST_FILE, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(TEST_FILE)) ?? "").not.toMatch(
				/by its environment \(RULES\)/,
			);
		});

		it("weighs afresh a standing variable's lookup that followed a link, once the process removes any path (#5132)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const target = outsideDir();
			fs.symlinkSync(target, path.join(cwd, "hop"));
			const apart = outsideDir();
			const body = [
				spawns("cat", [], cwd),
				childLinks(root, path.join(target, "in")),
				`require("node:fs").rmSync(${quoted(apart)}, { recursive: true });`,
				spawns("cat", [], cwd),
			].join("\n");
			const log = audited(root, TEST_FILE, body, {
				env: { RULES: path.join(cwd, "hop", "in") },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});

		it("hands a Node child no lookup under a temporary directory, so a link another child made there since is doubted (#5160)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const link = path.join(cwd, "in");
			const body = [
				spawns("cat", [], cwd),
				childLinks(root, link),
				spawnsNode(spawns("cat", [], cwd)),
			].join("\n");
			const log = audited(root, TEST_FILE, body, {
				env: { RULES: link },
				trace: false,
			});
			expect(doubtOf(readAudits(log, root).get(TEST_FILE))).toMatch(
				/a child \(cat \) was handed a path in the checkout by its environment \(RULES\)/,
			);
		});
	});
});
