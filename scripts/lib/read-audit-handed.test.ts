// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildHanded, Settled } from "./read-audit-handed.js";

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const tmp = () => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rah-")));
	dirs.push(dir);
	return dir;
};

const layout = () => {
	const root = tmp();
	fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
	fs.writeFileSync(path.join(root, "a", "b", "file"), "");
	fs.symlinkSync(path.join(root, "a", "b"), path.join(root, "a", "hop"));
	const outside = tmp();
	fs.symlinkSync(root, path.join(outside, "in"));
	return { root, outside, named: buildHanded(root).from(outside) };
};

describe("a word that does not stand whole", () => {
	it.each([
		["one part past the deepest that stands", "in/a/b/new", "a/b/new"],
		["many parts past it", "in/a/x/y/z/w", "a/x/y/z/w"],
		["a part under a file", "in/a/b/file/x/y", "a/b/file/x/y"],
		["a missing part straight under the link", "in/gone/x", "gone/x"],
		["a link as the deepest part that stands", "in/a/hop/new", "a/b/new"],
	])("lands through the link at %s", (_, word, rel) => {
		const { outside, named } = layout();
		expect(named(path.join(outside, word))).toContain(rel);
	});

	it("lands a whole PATH value that starts in the checkout at the part that stands, with the rest as spelt", () => {
		const { outside, named } = layout();
		const value = `${path.join(outside, "in/a/b")}:/usr/bin:/no/such/dir`;
		expect(named(value)).toContain("a/b:/usr/bin:/no/such/dir");
	});

	it("names nothing in the checkout for a word that stands nowhere under it", () => {
		const { outside, named } = layout();
		expect(named(path.join(outside, "gone/a/b"))).toEqual([]);
	});
});

describe("a value settled once for many spawns", () => {
	const buildSettledLayout = () => {
		const { root, outside } = layout();
		const cache = new Settled();
		const value = `${path.join(outside, "in/a/hop")}:/no/such/dir`;
		const handed = buildHanded(root);
		return { outside, cache, value, handed };
	};

	it("names what the same value names unsettled", () => {
		const { outside, cache, value, handed } = buildSettledLayout();
		const named = handed.from(outside);
		expect(named(value, handed.settle(cache, value))).toEqual(named(value));
	});

	it("follows a link moved since, once the cache forgets it", () => {
		const { outside, cache, value, handed } = buildSettledLayout();
		handed.from(outside)(value, handed.settle(cache, value));
		const link = path.join(outside, "in");
		fs.rmSync(link);
		fs.symlinkSync(tmp(), link);
		cache.clear();
		expect(
			handed.from(outside)(value, handed.settle(cache, value)),
		).not.toContain("a/b");
	});

	it("moves the cache's version on a write and never on a read", () => {
		const { outside, cache, value, handed } = buildSettledLayout();
		const settling = handed.settle(cache, value);
		handed.from(outside)(value, settling);
		const { version } = cache;
		expect(version).toBeGreaterThan(0);
		handed.from(outside)(value, settling);
		expect(cache.version).toBe(version);
	});
});
