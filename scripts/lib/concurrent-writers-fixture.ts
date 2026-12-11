import { keptSpawn } from "./kept-spawn.js";
import { exitCodeOf } from "./process-fixture.ts";

export const startNode = (code: string, env: Record<string, string>) =>
	keptSpawn("concurrent").spawn(process.execPath, ["-e", code], {
		env: { ...process.env, ...env },
		stdio: "inherit",
	});

export async function runConcurrently(
	scripts: string[],
	env: Record<string, string>,
) {
	const codes = await Promise.all(
		scripts.map((code) => exitCodeOf(startNode(code, env))),
	);
	if (codes.some((c) => c !== 0))
		throw new Error(`a writer exited ${codes.join(", ")}`);
}
