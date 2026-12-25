import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { caught } from "./caught.js";

export interface HandedFile<T> {
	env: Record<string, string>;
	take: () => T | null;
}

export function makeHandedFile<T>(handed: {
	envName: string;
	name: string;
	read: (file: string) => T;
	unmade: string;
	say: (text: string) => unknown;
}): HandedFile<T> {
	const { envName, name, read, unmade, say } = handed;
	let dir: string;
	try {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), `wfc-${name}-`));
	} catch (error) {
		say(`no ${name} file would make (${caught(error).message}), so ${unmade}`);
		return { env: {}, take: () => null };
	}
	const file = path.join(dir, name);
	return {
		env: { [envName]: file },
		take: () => {
			const got = read(file);
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch (error) {
				say(
					`this run's ${name} file was not removed (${caught(error).message}); remove ${dir} by hand`,
				);
			}
			return got;
		},
	};
}
