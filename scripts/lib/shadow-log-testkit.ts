import fs from "node:fs";
import path from "node:path";
import { readJsonl } from "./jsonl.js";

export const readShadowRowsIn = (config: string, log: string) => {
	const projects = path.join(config, "projects");
	return fs.existsSync(projects)
		? fs
				.readdirSync(projects)
				.flatMap((d) => readJsonl(path.join(projects, d, log))?.rows ?? [])
		: [];
};
