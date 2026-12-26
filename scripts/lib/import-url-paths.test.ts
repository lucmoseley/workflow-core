// @vitest-environment node

import { describe, expect, it } from "vitest";
import { spellUrlPaths } from "./import-url-paths.mts";
import { buildManifest } from "./read-edges-manifest.mts";

const SELF = "bot/v1.test.js";
const ZONES = "bot/zones.json";
const FIRST = "bot/migrations/001.sql";
const SECOND = "bot/migrations/002.sql";
const DEEP = "data/deep.json";
const tracked = new Set([SELF, ZONES, FIRST, SECOND, DEEP, "zones.json"]);

const ANCHORED = 'path.join(import.meta.dirname, "none");\n';
const HERE = "path.dirname(fileURLToPath(import.meta.url))";

const TEMPLATE = "a template literal with an interpolation it cannot resolve";
const COMPUTED = "a computed path argument";

function scan(body: string) {
	const { edges, unseen } = buildManifest(
		tracked,
		(p) => (p === SELF ? body : ""),
		{ sites: true },
	);
	return {
		edges: Object.keys(edges)
			.filter((p) => edges[p]?.includes(SELF))
			.sort(),
		sites: unseen[SELF] ?? [],
	};
}

const url = (arg: string) => `new URL(${arg}, import.meta.url)`;
const read = (arg: string) => `readFileSync(${arg}, "utf8");`;

describe("a test's reads anchored on import.meta.url (#8408)", () => {
	const seen: [string, string, string[]][] = [
		["a ./ literal", read(url('"./zones.json"')), [ZONES]],
		["a bare literal", read(url('"zones.json"')), [ZONES]],
		["a literal climbing with ..", read(url('"../bot/zones.json"')), [ZONES]],
		[
			"a literal in another directory",
			read(url('"../data/deep.json"')),
			[DEEP],
		],
		["a literal with a query", read(url('"./zones.json?v=1"')), [ZONES]],
		["a percent-encoded literal", read(url('"./%7Aones.json"')), [ZONES]],
		[
			"a call spread over lines",
			read('new URL(\n\t"./zones.json",\n\timport.meta.url,\n)'),
			[ZONES],
		],
		["a const", `const f = ${url('"./zones.json"')};\n${read("f")}`, [ZONES]],
		["fileURLToPath", read(`fileURLToPath(${url('"./zones.json"')})`), [ZONES]],
		[
			"fileURLToPath over a const",
			`const f = ${url('"./zones.json"')};\n${read("fileURLToPath(f)")}`,
			[ZONES],
		],
		[".pathname", read(`${url('"./zones.json"')}.pathname`), [ZONES]],
		[
			"a const's .pathname",
			`const f = ${url('"./zones.json"')};\n${read("f.pathname")}`,
			[ZONES],
		],
		[
			"a template with a literal directory",
			read(url("`./migrations/$" + "{name}`")),
			[FIRST, SECOND],
		],
		["a listing", `readdirSync(${url('"./migrations/"')});`, [FIRST, SECOND]],
		["the directory inline", read(`path.join(${HERE}, "zones.json")`), [ZONES]],
		[
			"the directory in a const",
			`const here = ${HERE};\n${read('path.join(here, "zones.json")')}`,
			[ZONES],
		],
		[
			"the directory of a filename in a const",
			`const file = fileURLToPath(import.meta.url);\nconst here = path.dirname(file);\n${read('path.join(here, "zones.json")')}`,
			[ZONES],
		],
		[
			"the directory of the URL's own pathname",
			`const here = path.dirname(new URL(import.meta.url).pathname);\n${read('path.join(here, "zones.json")')}`,
			[ZONES],
		],
		[
			"a listing under the directory in a const",
			`const here = ${HERE};\nreaddirSync(path.join(here, "migrations"));`,
			[FIRST, SECOND],
		],
		[
			"a bare dirname, spread over lines",
			`const here = dirname(\n\tfileURLToPath(import.meta.url),\n);\n${read('path.join(here, "zones.json")')}`,
			[ZONES],
		],
		[
			"a URL in a template's interpolation",
			`run(\`cat $\{fileURLToPath(${url('"./zones.json"')})}\`);`,
			[ZONES],
		],
	];

	it.each(seen)("records an edge for %s", (_, body, edges) => {
		expect(scan(body)).toEqual({ edges, sites: [] });
	});

	const held = (name: string) => `a path segment held in \`${name}\``;
	const listed: [string, string, string][] = [
		[
			"a template naming no directory",
			read(url("`./$" + "{n}.json`")),
			TEMPLATE,
		],
		[
			"a template climbing to no named directory",
			read(url("`../$" + "{n}.json`")),
			TEMPLATE,
		],
		[
			"a name from the environment",
			`const f = process.env.F;\n${read(url("f"))}`,
			held("f"),
		],
		["a computed argument", read(url("process.env.F")), COMPUTED],
		[
			"an unresolved URL held in a const",
			`const u = ${url("process.env.F")};\n${read("fileURLToPath(u)")}`,
			COMPUTED,
		],
		[
			"a name under the directory in a const",
			`const here = ${HERE};\n${read("path.join(here, pick())")}`,
			COMPUTED,
		],
	];

	it.each(listed)("lists %s under --unseen", (_, body, shape) => {
		const line = body.split("\n").length;
		expect(scan(body)).toEqual({ edges: [], sites: [{ line, shape }] });
		expect(scan(ANCHORED + body).sites).toEqual([{ line: line + 1, shape }]);
	});

	it("keeps a later read's line after calls spread over lines", () => {
		const body = `const here = dirname(\n\tfileURLToPath(\n\t\timport.meta.url,\n\t),\n);\nconst u = new URL(\n\t"./zones.json",\n\timport.meta.url,\n);\n${read("path.join(here, pick())")}`;
		expect(scan(body).sites).toEqual([
			{ line: body.split("\n").length, shape: COMPUTED },
		]);
	});

	it.each([
		["createRequire", 'createRequire(import.meta.url)("./zones.json");'],
		["an https URL", read(url('"https://x.test/zones.json"'))],
		["an https template", read(url("`https://x.test/$" + "{n}`"))],
		["a rooted path", read(url('"/zones.json"'))],
		["a URL of one argument", read('new URL("https://x.test/zones.json")')],
		["another base", read('new URL("./zones.json", base)')],
		["a URL spelt in a string", `const s = '${url('"./zones.json"')}';`],
		["a URL spelt in a comment", `// ${url('"./zones.json"')}`],
	])("gives %s no edge and lists nothing", (_, body) => {
		expect(scan(`${body}\nimport.meta.url;`)).toEqual({ edges: [], sites: [] });
	});
});

describe("a const holding import.meta.dirname (#8408)", () => {
	it.each(["import.meta.dirname", "__dirname"])(
		"means the test's directory, held as %s",
		(dir) => {
			const head = `const here = ${dir};\n`;
			expect(
				scan(`${head}readdirSync(path.join(here, "migrations"));`).edges,
			).toEqual([FIRST, SECOND]);
			expect(scan(`${head}${read("path.join(here, pick())")}`).sites).toEqual([
				{ line: 2, shape: COMPUTED },
			]);
		},
	);
});

describe("a script's own read by URL (#8408)", () => {
	it("selects the test that reads the script", () => {
		const script = "bot/run.js";
		const sources: Record<string, string> = {
			[SELF]: 'readFileSync(path.join(import.meta.dirname, "run.js"));',
			[script]: read(url('"./zones.json"')),
		};
		const { edges } = buildManifest(
			new Set([...tracked, script]),
			(p) => sources[p] ?? "",
		);
		expect(edges[ZONES]).toEqual([SELF]);
	});
});

describe("spellUrlPaths", () => {
	it("leaves a held URL's name alone where a string spells it", () => {
		const said = 'say("see f.pathname");';
		expect(
			spellUrlPaths(`const f = ${url('"./a"')};\n${said}\nrun(f.pathname);`),
		).toBe(
			`const f = path.join(import.meta.dirname, "./a");\n${said}\nrun(f);`,
		);
	});

	it("returns a source holding no import.meta.url as it stands", () => {
		const source = 'const p = fileURLToPath(u);\nnew URL("./a", base);\n';
		expect(spellUrlPaths(source)).toBe(source);
	});

	it("leaves a malformed percent escape undecoded", () => {
		expect(spellUrlPaths(url('"./%zz"'))).toBe(
			'path.join(import.meta.dirname, "./%zz")',
		);
	});
});
