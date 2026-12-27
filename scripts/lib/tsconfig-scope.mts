import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { caught, orFallback } from "./caught.js";
import { dataOrThrow, readText } from "./file-read.js";
import { asObject } from "./json-shape.mts";

type Scope =
	| { readonly ok: true; readonly covers: (rel: string) => boolean }
	| { readonly ok: false; readonly message: string };

interface Specs {
	readonly dir: string;
	readonly specs: readonly string[];
}

interface Config {
	files?: Specs;
	include?: Specs;
	exclude?: Specs;
	outDir?: Specs;
}

export type ReadConfig = (file: string) => string | null;

interface Load {
	readonly read: ReadConfig;
	readonly configDir: string;
	readonly chain: string[];
}

const DEFAULT_EXCLUDE = ["node_modules", "bower_components", "jspm_packages"];
const IMPLICIT_EXCLUDE = `(?!(?:${DEFAULT_EXCLUDE.join("|")})(?:/|$))`;
const RESERVED = /[-/\\^$+.()|[\]{}*?]/g;
const IMPLICIT_GLOB = /[.*?]/;

const STAR_SHY_OF_MIN_JS = String.raw`(?:[^./]|\.(?!min\.js$))*`;

const JSONC_COMMENT = /("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
const JSONC_TRAILING_COMMA = /("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g;

const stripJsonc = (text: string): string =>
	text
		.replace(JSONC_COMMENT, (_m, str?: string) => str ?? " ")
		.replace(
			JSONC_TRAILING_COMMA,
			(_m, str?: string, close?: string) => str ?? close ?? "",
		);

type Usage = "include" | "exclude";

const wildcard = (component: string, star: string): string =>
	component.replace(RESERVED, (ch) => {
		if (ch === "*") return star;
		if (ch === "?") return "[^/]";
		return `\\${ch}`;
	});

const GLOBSTAR: Record<Usage, string> = {
	include: `(?:/${IMPLICIT_EXCLUDE}[^/.][^/]*)*`,
	exclude: "(?:/.+?)?",
};

const LEADING_DOTLESS: Record<string, string> = {
	"*": `(?:[^./]${STAR_SHY_OF_MIN_JS})?`,
	"?": "[^./]",
};

function componentPattern(part: string, usage: Usage): string {
	if (part === "**") return GLOBSTAR[usage];
	if (usage === "exclude") return `/${wildcard(part, "[^/]*")}`;
	const lead = LEADING_DOTLESS[part.charAt(0)];
	const body =
		lead === undefined
			? wildcard(part, STAR_SHY_OF_MIN_JS)
			: lead + wildcard(part.slice(1), STAR_SHY_OF_MIN_JS);
	return `/${body === part ? body : IMPLICIT_EXCLUDE + body}`;
}

function specPattern(spec: string, usage: Usage): string | null {
	const parts = spec.split("/").filter((c) => c !== "" && c !== ".");
	if (parts.includes("..")) return null;
	const last = parts.at(-1);
	if (usage === "include" && last === "**") return null;
	if (usage === "include" && last !== undefined && !IMPLICIT_GLOB.test(last))
		parts.push("**", "*");
	const source = parts.map((part) => componentPattern(part, usage)).join("");
	return usage === "include" ? `^${source}$` : `^${source}(?:$|/)`;
}

export const readOnDisk: ReadConfig = (file) => dataOrThrow(readText(file));

function readConfigFile(
	file: string,
	read: ReadConfig,
): Record<string, unknown> | null {
	const text = read(file);
	if (text === null) return null;
	const parsed: unknown = JSON.parse(stripJsonc(text));
	const config = asObject(parsed);
	if (!config) throw new Error(`${file} does not hold a JSON object`);
	return config;
}

function resolveExtends(name: string, dir: string): string {
	if (path.isAbsolute(name) || name.startsWith("."))
		return (
			[name, `${name}.json`]
				.map((n) => path.resolve(dir, n))
				.find((f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile()) ??
			path.resolve(dir, name)
		);
	const req = createRequire(path.join(dir, "tsconfig.json"));
	for (const candidate of [name, `${name}.json`, `${name}/tsconfig.json`]) {
		const found = orFallback(() => req.resolve(candidate), null);
		if (found !== null) return found;
	}
	throw new Error(`its extends names ${name}, which does not resolve`);
}

const CONFIG_DIR = "\u0024{configDir}";

const specsOf = (
	value: unknown,
	dir: string,
	configDir: string,
): Specs | undefined => {
	const list = Array.isArray(value) ? (value as unknown[]) : null;
	if (list === null) return undefined;
	return {
		dir,
		specs: list
			.filter((s): s is string => typeof s === "string")
			.map((s) => s.replaceAll(CONFIG_DIR, configDir)),
	};
};

function loadConfig(file: string, load: Load): Config | null {
	if (load.chain.includes(file)) throw new Error(`${file} extends itself`);
	const raw = readConfigFile(file, load.read);
	if (raw === null) {
		if (load.chain.length === 0) return null;
		throw new Error(`its extends names ${file}, which does not exist`);
	}
	const dir = path.dirname(file);
	const ext = raw.extends;
	const bases: unknown[] = Array.isArray(ext) ? ext : [ext];
	const merged: Config = {};
	load.chain.push(file);
	for (const base of bases)
		if (typeof base === "string")
			Object.assign(merged, loadConfig(resolveExtends(base, dir), load) ?? {});
	load.chain.pop();
	for (const key of ["files", "include", "exclude"] as const) {
		const own = specsOf(raw[key], dir, load.configDir);
		if (own) merged[key] = own;
	}
	const outDir = asObject(raw.compilerOptions)?.outDir;
	if (typeof outDir === "string")
		merged.outDir = specsOf([outDir], dir, load.configDir);
	return merged;
}

const relSpec = (root: string, dir: string, spec: string): string =>
	path.relative(root, path.resolve(dir, spec)).split(path.sep).join("/");

const relPatterns = (root: string, specs: Specs, usage: Usage): RegExp[] =>
	specs.specs.flatMap((spec) => {
		const source = specPattern(relSpec(root, specs.dir, spec), usage);
		return source === null ? [] : [new RegExp(source)];
	});

export function tsconfigScope(
	root: string,
	read: ReadConfig = readOnDisk,
): Scope {
	const file = path.join(root, "tsconfig.json");
	let config: Config | null;
	try {
		config = loadConfig(file, { read, configDir: root, chain: [] });
	} catch (e) {
		return {
			ok: false,
			message: `${file} would not read: ${caught(e).message}`,
		};
	}
	if (config === null)
		return {
			ok: false,
			message: `there is no tsconfig.json at ${root}, so no file is in its include. Add one whose include covers your programs.`,
		};
	const files = config.files;
	const exact = new Set(
		(files?.specs ?? []).map((spec) => relSpec(root, files?.dir ?? root, spec)),
	);
	const defaultInclude = config.files ? [] : ["**/*"];
	const include = relPatterns(
		root,
		config.include ?? { dir: root, specs: defaultInclude },
		"include",
	);
	const exclude = [
		...relPatterns(
			root,
			config.exclude ?? { dir: root, specs: DEFAULT_EXCLUDE },
			"exclude",
		),
		...(config.exclude || !config.outDir
			? []
			: relPatterns(root, config.outDir, "exclude")),
	];
	return {
		ok: true,
		covers(rel) {
			if (exact.has(rel)) return true;
			const at = `/${rel}`;
			return (
				include.some((re) => re.test(at)) && !exclude.some((re) => re.test(at))
			);
		},
	};
}
