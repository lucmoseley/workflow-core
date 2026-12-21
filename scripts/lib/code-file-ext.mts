export type Lang = "js" | "py" | "sh";

export const LANG_OF_EXTENSION: ReadonlyMap<string, Lang> = new Map([
	["js", "js"],
	["cjs", "js"],
	["mjs", "js"],
	["jsx", "js"],
	["ts", "js"],
	["cts", "js"],
	["mts", "js"],
	["tsx", "js"],
	["py", "py"],
	["sh", "sh"],
	["bash", "sh"],
]);

export const EXTENSIONLESS_FILE = /(?:^|\/)[^/.]+$/;
export const CODE_FILE = new RegExp(
	String.raw`\.(?:${[...LANG_OF_EXTENSION.keys()].join("|")})$|${EXTENSIONLESS_FILE.source}`,
);
