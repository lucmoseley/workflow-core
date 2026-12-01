import fs from "node:fs";
import path from "node:path";
import { relativeUnder } from "./is-under.mts";

const ROOT = path.join(__dirname, "..", "..");
const CONFIG = "biome.json";
const PLUGIN_DIR = "scripts/biome";

interface BiomeConfig {
	plugins?: string[];
	overrides?: { plugins?: string[] }[];
}

export function copyBiomeConfig(dir: string): string[] {
	const config: BiomeConfig = JSON.parse(
		fs.readFileSync(path.join(ROOT, CONFIG), "utf8"),
	);
	const names = new Set(
		[
			...(config.plugins ?? []),
			...(config.overrides ?? []).flatMap((o) => o.plugins ?? []),
		].map((p) => {
			const name = relativeUnder(PLUGIN_DIR, path.normalize(p));
			if (!name || name !== path.basename(name))
				throw new Error(`${CONFIG} names a plugin outside ${PLUGIN_DIR}: ${p}`);
			return name;
		}),
	);
	fs.copyFileSync(path.join(ROOT, CONFIG), path.join(dir, CONFIG));
	fs.mkdirSync(path.join(dir, PLUGIN_DIR), { recursive: true });
	for (const name of names)
		fs.copyFileSync(
			path.join(ROOT, "scripts", "biome", `${name}`),
			path.join(dir, PLUGIN_DIR, name),
		);
	return [CONFIG, ...[...names].map((n) => `${PLUGIN_DIR}/${n}`)];
}
