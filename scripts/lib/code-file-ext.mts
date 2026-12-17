export const CODE_EXTENSIONS = {
	js: ["js", "cjs", "mjs", "jsx", "ts", "cts", "mts", "tsx"],
	py: ["py"],
	sh: ["sh", "bash"],
} as const;

const endingIn = (exts: readonly string[]) =>
	new RegExp(String.raw`\.(?:${exts.join("|")})$`);

export const JS_FILE = endingIn(CODE_EXTENSIONS.js);
export const PY_FILE = endingIn(CODE_EXTENSIONS.py);
export const SH_FILE = endingIn(CODE_EXTENSIONS.sh);
export const EXTENSIONLESS_FILE = /(?:^|\/)[^/.]+$/;
export const CODE_FILE = new RegExp(
	`${endingIn(Object.values(CODE_EXTENSIONS).flat()).source}|${EXTENSIONLESS_FILE.source}`,
);
