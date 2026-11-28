import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(__dirname, "..", "..");
const PLUGIN_DIR = "scripts/biome";

interface BiomeConfig {
	plugins?: string[];
	overrides?: { plugins?: string[] }[];
}

export function copyBiomeConfig(dir: string): string[] {
	const config: BiomeConfig = JSON.parse(
		fs.readFileSync(path.join(ROOT, "biome.json"), "utf8"),
	);
	const names = new Set(
		[
			...(config.plugins ?? []),
			...(config.overrides ?? []).flatMap((o) => o.plugins ?? []),
		].map((p) => {
			const name = path.posix.relative(PLUGIN_DIR, path.posix.normalize(p));
			if (name.startsWith("..") || name.includes("/"))
				throw new Error(
					`biome.json names a plugin outside ${PLUGIN_DIR}: ${p}`,
				);
			return name;
		}),
	);
	fs.copyFileSync(path.join(ROOT, "biome.json"), path.join(dir, "biome.json"));
	fs.mkdirSync(path.join(dir, PLUGIN_DIR), { recursive: true });
	for (const name of names)
		fs.copyFileSync(
			path.join(ROOT, "scripts", "biome", `${name}`),
			path.join(dir, PLUGIN_DIR, name),
		);
	return ["biome.json", ...[...names].map((n) => `${PLUGIN_DIR}/${n}`)];
}
