// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	expandHome,
	expandTildeWord,
	foldHome,
	foldHomeText,
	foldHomeWord,
} from "./home-path.js";

describe("expandHome", () => {
	it("reads a leading ~/ and a bare ~ against an absolute home", () => {
		expect(expandHome("~/a/b.md", "/home/u")).toBe("/home/u/a/b.md");
		expect(expandHome("~", "/home/u")).toBe("/home/u");
		expect(expandHome("~/x", "/home/u/")).toBe("/home/u/x");
		expect(expandHome("~", "/")).toBe("/");
		expect(expandHome("~/x", "/")).toBe("/x");
	});

	it("never folds a .. the shell has yet to resolve", () => {
		expect(expandHome("~/a/../b", "/home/u")).toBe("/home/u/a/../b");
	});

	it("returns any other path as written, ~user included", () => {
		expect(expandHome("/abs/x", undefined)).toBe("/abs/x");
		expect(expandHome("rel/x", "/home/u")).toBe("rel/x");
		expect(expandHome("~user/x", "/home/u")).toBe("~user/x");
	});

	it("is null where home is unset or empty", () => {
		expect(expandHome("~/x", undefined)).toBeNull();
		expect(expandHome("~/x", null)).toBeNull();
		expect(expandHome("~", "")).toBeNull();
	});

	it("is null where home is relative", () => {
		expect(expandHome("~/x", "home/u")).toBeNull();
		expect(expandHome("~", ".")).toBeNull();
	});
});

describe("expandTildeWord", () => {
	it("refuses ~user and an unexpandable ~, passes other words through", () => {
		expect(expandTildeWord("~user/x", "/home/u")).toBeNull();
		expect(expandTildeWord("~/x", undefined)).toBeNull();
		expect(expandTildeWord("~/x", null)).toBeNull();
		expect(expandTildeWord("~/x", "/home/u")).toBe("/home/u/x");
		expect(expandTildeWord("a/~", "/home/u")).toBe("a/~");
	});

	it("expands against an empty or relative HOME, as bash does", () => {
		expect(expandTildeWord("~/x", "")).toBe("/x");
		expect(expandTildeWord("~", "")).toBe("");
		expect(expandTildeWord("~/x", "rel")).toBe("rel/x");
		expect(expandTildeWord("~/a/../b", "/h")).toBe("/h/a/../b");
	});
});

describe("folding a path under home for tracker text (#7288)", () => {
	it("writes a path under home ~/-relative and leaves any other as it is", () => {
		expect(foldHome("/home/u/.claude3", "/home/u")).toBe("~/.claude3");
		expect(foldHome("/home/u", "/home/u/")).toBe("~");
		expect(foldHome("/home/u2/x", "/home/u")).toBe("/home/u2/x");
		expect(foldHome("/srv/x", "/home/u")).toBe("/srv/x");
		expect(foldHome("rel/x", "/home/u")).toBe("rel/x");
	});

	it("quotes a shell word past its ~/ so the shell still expands it", () => {
		expect(foldHomeWord("/home/u/a b", "/home/u")).toBe("~/'a b'");
		expect(foldHomeWord("/home/u/ab", "/home/u")).toBe("~/ab");
		expect(foldHomeWord("/srv/a b", "/home/u")).toBe("'/srv/a b'");
	});

	it("folds every home path inside text, and no longer name sharing its prefix", () => {
		expect(
			foldHomeText(
				"ENOENT: '/home/u/x.log' and /home/u, not /home/u2/y or /x/home/u/z",
				"/home/u",
			),
		).toBe("ENOENT: ~/x.log and ~, not /home/u2/y or /x/home/u/z");
		expect(foldHomeText("cat '/home/u/a b.md' '/home/u'", "/home/u")).toBe(
			"cat ~/'a b.md' ~",
		);
		expect(foldHomeText("/a/b", "/")).toBe("/a/b");
	});
});
