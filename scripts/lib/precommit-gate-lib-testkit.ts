import { execFileSync } from "node:child_process";
import {
	registerTempCleanup,
	stagedRepo,
	writeFiles,
} from "./precommit-gate-harness.js";
import { LIB } from "./precommit-gate-testkit.ts";

export const temps = registerTempCleanup();

interface Run {
	code: number;
	output: string;
}

export function run(
	script: string,
	opts: {
		committed?: Record<string, string>;
		staged?: Record<string, string>;
		dirty?: Record<string, string>;
		env?: NodeJS.ProcessEnv;
	} = {},
): Run {
	const { root } = stagedRepo(
		"precommit-gate-",
		temps,
		opts.committed ?? {},
		opts.staged ?? {},
	);
	writeFiles(root, opts.dirty ?? {});

	try {
		return {
			code: 0,
			output: execFileSync("sh", ["-ec", `{\n${LIB}\n${script}\n} 2>&1`], {
				cwd: root,
				encoding: "utf8",
				env: opts.env ?? process.env,
				stdio: ["ignore", "pipe", "pipe"],
			}),
		};
	} catch (e) {
		const err = e as { status?: number; stdout?: string; stderr?: string };
		return {
			code: err.status ?? 1,
			output: `${err.stdout ?? ""}${err.stderr ?? ""}`,
		};
	}
}
