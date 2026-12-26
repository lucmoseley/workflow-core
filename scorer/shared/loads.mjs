import { builtinModules } from "node:module";

const STATIC =
	/^(?:import|export)\b(?:[^"'`;]*?\bfrom)?\s*["']([^"'\n]+)["']/gm;
const CALLED =
	/^(?!\s*(?:\*|\/\/))(?:(?!\/\/)[^"'`\n])*\b(?:require|import)\(\s*["']([^"'\n]+)["']/gm;

const nameOf = (loaded) =>
	loaded.split("/", loaded.startsWith("@") ? 2 : 1).join("/");

export const packagesIn = (text) =>
	[STATIC, CALLED]
		.flatMap((form) => [...text.matchAll(form)].map((m) => m[1]))
		.filter((loaded) => !/^(?:\.|\/|node:)/.test(loaded))
		.map(nameOf)
		.filter((name) => !builtinModules.includes(name));
