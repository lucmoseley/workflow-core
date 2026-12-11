import type { ChildProcess } from "node:child_process";
import { keptSpawn } from "./kept-spawn.js";

export const exitCodeOf = (child: ChildProcess) =>
	new Promise<number | null>((resolve, reject) => {
		child.on("error", reject);
		child.on("exit", resolve);
	});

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
