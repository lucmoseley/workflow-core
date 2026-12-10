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

	it.each([
		"a['x]']=",
		'a["]"]=',
		'a["\\"]"]=',
		"a[$'\\']']=",
		'a[$\u007Bx["]"]}]=',
		'a["$\u007Bx:-"]"}"]=',
		'a["$(echo "\'")"]=',
		'a["$(echo "]")"]=',
		"a[$(echo ])]=",
		"a[`echo ]`]=",
	])(
		"reads %j, a bracket nested in its subscript, as an assignment end (#7424)",
		(before) => {
			expect(isArrayAssignEnd(before)).toBe(true);
		},
	);

	it.each([
		"a[$(case x in (x) echo k;; esac)]=",
		"a[$(case ] in (x) echo k;; esac)]=",
		"a[$( (case x in x) echo ];; esac) )]=",
		"a[$(echo $(case x in x) echo k;; esac) ])]=",
		"a[$(echo case x in x)]=",
		"a[$(echo k #)]\n)]=",
		"a[$(echo k#])]=",
		'a["$(case x in x) echo ];; esac)"]=',
		"a[$\u007Bx:-$(case x in x) echo ];; esac)}]=",
		"a[$(echo $(f() { case x in x) echo k;; esac; }; f) ])]=",
		"a[$(case x in x) echo k;; esac #]\n)]=",
	])(
		"reads %j, a case or comment in its subscript's $(…), as bash 5.2 does: an assignment end (#7582)",
		(before) => {
			expect(isArrayAssignEnd(before)).toBe(true);
		},
	);

	it.each([
		"a[$(case x in (x) echo ];; esac)]=",
		"a[$(case x in x) echo ];; esac)]=",
		"a[$(case x in (x|y) echo k;; (z) echo ];; esac)]=",
		"a[$( (case x in x) echo k;; esac) ; echo ])]=",
		"a[$(if true; then case x in x) echo ];; esac; fi)]=",
		"a[$(f() { case x in (x) echo ];; esac; }; f)]=",
		"a[$(time -p case x in (x) echo ];; esac)]=",
		"a[$(time -p -- case x in (x) echo ];; esac)]=",
		"a[$(coproc N { case x in (x) echo ];; esac; })]=",
	])(
		"reads %j, a case pattern's ) closing its subscript's $(…) early, as bash 5.2 does: no assignment end (#7582)",
		(before) => {
			expect(isArrayAssignEnd(before)).toBe(false);
		},
	);

	it.each(["a[$'x\\'']=", "a[\\$'x\\']=", 'a["$\'x"]='])(
		"reads %j, a quote escaped or literal in its subscript, as an assignment end (#7424)",
		(before) => {
			expect(isArrayAssignEnd(before)).toBe(true);
		},
	);

	it.each(["a['x]=", 'a["x]=', "a['\\']']=", 'a["$\u007Bx:-\'}"]='])(
		"reads %j, its subscript quote unclosed, as no assignment end (#7424)",
		(before) => {
			expect(isArrayAssignEnd(before)).toBe(false);
		},
	);
});
