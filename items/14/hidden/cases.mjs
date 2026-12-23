export const SCRIPT = "scripts/check-ts-module-loads.mts";
export const ARGS = [["--json"], ["--list"], []];

const LOADS = [
	'const a1 = require("./clock.js");',
	'const {\n\tb1,\n\tb2: b3,\n} = require("./text.js");',
	'const c1: { run(): void } = require("./run.js");',
	'const d1 = require("./shape.js") as { of(): number };',
	'const e1 = require("./typed.js") as typeof import("./typed.js");',
	'const f1: typeof import("./one.js") = require("./two.js");',
	'const g1: typeof import("./same.js") = require("./same.js");',
	'const h1 = require("node:fs");',
	'const i1 = require("child_process").spawn;',
	"let j1; j1 = require(`./late.js`);",
	'const k1 = [1, 2].map(() => require("./inner.js"));',
	'// const l1 = require("./comment.js");',
	'const m1 = "require(\\"./text-only.js\\")";',
	'const n1 = require.resolve("./where.js");',
	'type O1 = typeof import("./types-only.js");',
	'const p1 = (require("./wrapped.js"));',
	'const q1 = require("./twice.js"); const q2 = require("./twice.js");',
	'function r1() {\n\treturn require("../up/one.js").default;\n}',
	'const s1 = module.require("./other-way.js");',
	'const t1 = <{ x: 1 }>require("./cast.js");',
];

/** Puts loads of many shapes into files spread over the whole repo. */
const spread = (every, from) => ({
	edit({ dir, fs, path }) {
		const files = fs
			.readdirSync(dir, { recursive: true })
			.filter((f) => /\.ts$/.test(f) && !f.startsWith("node_modules"))
			.sort();
		for (let i = from, k = from; i < files.length; i += every, k++) {
			const file = path.join(dir, files[i]);
			const lines = fs.readFileSync(file, "utf8").split("\n");
			const load = LOADS[k % LOADS.length].replaceAll(
				/\b([a-t]\d)\b/g,
				`$1_${i}`,
			);
			if (k % 3) lines.push(load);
			else lines.unshift(load);
			fs.writeFileSync(file, lines.join("\n"));
		}
	},
});

export const PLANTS = {
	"loads of many shapes": spread(9, 4),
	"loads of many shapes, elsewhere": spread(31, 11),
};
