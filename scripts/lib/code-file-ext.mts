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
export const EXTENSION_SOURCE = String.raw`\.(?:${[...LANG_OF_EXTENSION.keys()].join("|")})`;
export const CODE_EXTENSION = new RegExp(`${EXTENSION_SOURCE}$`);
export const CODE_FILE = new RegExp(
	`${CODE_EXTENSION.source}|${EXTENSIONLESS_FILE.source}`,
);
