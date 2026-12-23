"use strict";
// Preloaded beside the test file: notes each test's assertions, with their values, as hashes.
const crypto = require("node:crypto");
const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const runner = require("node:test");

const hash = (v) => crypto.hash("sha1", v).slice(0, 16);
const seen = {};
let now = "outside a test";

const wrapTest = (real) =>
	Object.assign((name, ...rest) => {
		const f = rest.at(-1);
		if (typeof f !== "function") return real(name, ...rest);
		return real(name, ...rest.slice(0, -1), function (...a) {
			now = name;
			seen[now] ??= [];
			return f.apply(this, a);
		});
	}, real);
const test = wrapTest(runner.test);
for (const k of ["test", "it"]) runner[k] = test;

const say = (v) =>
	JSON.stringify(v, (_, x) =>
		x instanceof RegExp || typeof x === "function" ? String(x) : x,
	) ?? "undefined";
function note(assert, k) {
	const real = assert[k];
	if (real.noted) return;
	const kind = k.replace("Strict", "").replace("strictE", "e");
	assert[k] = Object.assign(
		function (...a) {
			seen[now] ??= [];
			seen[now].push(hash(`${kind} ${a.slice(0, 2).map(say).join(" ")}`));
			return real.apply(this, a);
		},
		{ noted: true },
	);
}
const KINDS = [
	"deepEqual",
	"deepStrictEqual",
	"equal",
	"strictEqual",
	"notEqual",
	"notStrictEqual",
	"match",
	"doesNotMatch",
	"ok",
	"throws",
];
for (const name of ["node:assert", "node:assert/strict"])
	for (const k of KINDS) note(process.getBuiltinModule(name), k);
syncBuiltinESMExports();
process.on("exit", () =>
	fs.writeFileSync(process.env.TRIAL_NOTES, JSON.stringify(seen)),
);
