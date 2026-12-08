import { describe, expect, it } from "vitest";
import { isArrayAssignEnd } from "./shell-top-scopes.mts";

describe("isArrayAssignEnd (#6823)", () => {
	it.each([
		"a=",
		"a+=",
		"a[1]+=",
		"x a[1]=",
		"echo; a[1]=",
		"(a=",
		"a[b[1]]=",
		"a[$\u007Bx[1]}]=",
		"a[\\]]=",
		"a[$(echo x y)]=",
	])("reads %j as an assignment end", (before) => {
		expect(isArrayAssignEnd(before)).toBe(true);
	});

	it.each(["1a=", "+=", "=", "x$a=", "a[[1]=", "a[1]", "cat <a="])(
		"reads %j as no assignment end",
		(before) => {
			expect(isArrayAssignEnd(before)).toBe(false);
		},
	);
});
