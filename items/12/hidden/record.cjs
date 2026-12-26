"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const runner = require("node:test");

const SHOWN = Number(process.env.TRIAL_SHOWN);
const isNamesOnly = process.env.TRIAL_NAMES_ONLY === "1";
const made = {};
let now = "outside a test";

function wrapTest(real) {
	return Object.assign((...given) => {
		const [name] = given;
		const run = given.at(-1);
		if (typeof name !== "string" || typeof run !== "function")
			return real(...given);
		const recorded = function (context, ...more) {
			if (isNamesOnly) return;
			now = name;
			made[now] ??= [];
			if (typeof context?.test === "function")
				Object.defineProperty(context, "test", {
					value: wrapTest(context.test.bind(context)),
				});
			return run.call(this, context, ...more);
		};
		return real(...given.slice(0, -1), recorded);
	}, real);
}
for (const k of ["test", "it"]) runner[k] = wrapTest(runner[k]);
const recordedRunner = wrapTest(runner);
const load = Module._load;
Module._load = (name, ...more) =>
	name === "node:test" ? recordedRunner : load(name, ...more);

const withKeysInOrder = (x) =>
	Object.fromEntries(
		Object.keys(x)
			.sort()
			.map((k) => [k, x[k]]),
	);
const plain = (value) =>
	JSON.stringify(value, (_, x) => {
		if (x instanceof RegExp || typeof x === "function") return String(x);
		return x && typeof x === "object" && !Array.isArray(x)
			? withKeysInOrder(x)
			: x;
	}) ?? "undefined";
function record(assert, name) {
	const real = assert[name];
	if (real.isRecorded) return;
	const kind = name.replace("Strict", "").replace("strictE", "e");
	assert[name] = Object.assign(
		function (...given) {
			const text = `${kind} ${given.slice(0, 2).map(plain).join(" ")}`;
			made[now] ??= [];
			made[now].push([
				crypto.hash("sha1", text).slice(0, 16),
				text.slice(0, SHOWN),
			]);
			return real.apply(this, given);
		},
		{ isRecorded: true },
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
for (const module of ["node:assert", "node:assert/strict"])
	for (const name of KINDS) record(process.getBuiltinModule(module), name);
Module.syncBuiltinESMExports();
process.on("exit", () =>
	fs.writeFileSync(process.env.TRIAL_NOTES, JSON.stringify(made)),
);
