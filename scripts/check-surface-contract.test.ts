// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	check,
	MANIFEST,
	V1,
	write,
	writeSurface,
	writeVersion,
} from "./lib/surface-contract-testkit.ts";

describe("check-surface-contract", () => {
	it("passes an added export and an added entry point, bumped or not", () => {
		writeSurface({
			...V1,
			"scripts/lib/a.js": ["one", "two", "three"],
			"scripts/lib/c.js": ["c"],
		});
		for (const v of ["1.0.0", "1.0.1", "1.1.0", "2.0.0"]) {
			writeVersion(v);
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(
				/OK: .*keeps every export v1\.0\.0 promised, and adds 2/,
			);
		}
	});

	it("fails a removed export on a minor cut, naming it", () => {
		writeSurface({ ...V1, "scripts/lib/a.js": ["one"] });
		writeVersion("1.1.0");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/lib/a.js no longer lists two");
		expect(r.out).toContain(
			"Either restore the entries, or bump plugin.json to the next major and\nwrite migrations/v1.1.0.md",
		);
		expect(r.keys).toEqual(["removed:scripts/lib/a.js#two"]);
	});

	it("fails a renamed export on a minor cut, as a removal keyed to the old export, naming both versions", () => {
		writeSurface({ ...V1, "scripts/lib/a.js": ["one", "twoRenamed"] });
		writeVersion("1.1.0");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"a rename\nreads as a removal. v1.1.0 is not a major bump over v1.0.0",
		);
		expect(r.keys).toEqual(["removed:scripts/lib/a.js#two"]);
	});

	it("fails a removed entry point on a minor cut, naming the file", () => {
		writeSurface({ "scripts/lib/a.js": ["one", "two"] });
		writeVersion("1.1.0");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"scripts/lib/b.sh is no longer a surface entry point",
		);
		expect(r.keys).toEqual(["removed:scripts/lib/b.sh"]);
	});

	it("passes a removal and a rename on a major cut carrying its migration note", () => {
		writeSurface({ "scripts/lib/a.js": ["one", "twoRenamed"] });
		writeVersion("2.0.0");
		write("migrations/v2.0.0.md", "# v2.0.0\n");
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(
			/OK: v2\.0\.0 is a major bump over v1\.0\.0 carrying migrations\/v2\.0\.0\.md/,
		);
	});

	it("fails a removal and a rename on a major cut with no migration note, naming the missing note", () => {
		writeSurface({ "scripts/lib/a.js": ["oneRenamed"] });
		writeVersion("2.0.0");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("ships no migrations/v2.0.0.md");
		expect(r.keys).toEqual([
			"removed:scripts/lib/a.js#one",
			"removed:scripts/lib/a.js#two",
			"removed:scripts/lib/b.sh",
		]);
	});

	it("is broken on a manifest with no entryPoints object", () => {
		write(MANIFEST, JSON.stringify({ entryPoints: ["scripts/lib/a.js"] }));
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toMatch(
			/BROKEN: scripts\/lib\/helper-surface\.json has no entryPoints object/,
		);
	});
});
