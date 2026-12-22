import { type ChildProcess, fork } from "node:child_process";
import path from "node:path";
import type { RowRan } from "./precommit-dispatch.js";

// code-edges loads: ./precommit-row-worker.mts
const WORKER = path.join(import.meta.dirname, "precommit-row-worker.mts");

// measured 21-23 s at 4 checks, 22-27 s at 3, 34-42 s at 2, 40-47 s in order, two landings overlapping, #8309
const AT_ONCE = 4; // ruling:R8309-3

export function openRowPool(atOnce: number = AT_ONCE) {
	const idle: ChildProcess[] = [];
	const inHand = new Map<ChildProcess, string>();
	const live = new Set<ChildProcess>();
	const end = () => {
		for (const child of live) child.kill("SIGKILL");
	};
	process.once("exit", end);

	const start = (): ChildProcess => {
		const child = fork(WORKER);
		live.add(child);
		child.once("exit", () => {
			live.delete(child);
			const at = idle.indexOf(child);
			if (at !== -1) idle.splice(at, 1);
		});
		return child;
	};

	const run = ({ id }: { id: string }): Promise<RowRan> =>
		new Promise((resolve, reject) => {
			const child = idle.pop() ?? start();
			inHand.set(child, id);
			const settle = () => {
				inHand.delete(child);
				child.removeListener("message", onMessage);
				child.removeListener("exit", onExit);
				child.removeListener("error", onError);
			};
			const onMessage = (ran: unknown) => {
				settle();
				idle.push(child);
				resolve(ran as RowRan);
			};
			const onExit = (code: number | null, signal: string | null) => {
				settle();
				reject(
					new Error(
						`its process ended (${signal ?? `exit ${code}`}) before it gave a verdict`,
					),
				);
			};
			const onError = (e: Error) => {
				settle();
				child.kill("SIGKILL");
				reject(e);
			};
			child.on("message", onMessage);
			child.on("exit", onExit);
			child.on("error", onError);
			child.send(id);
		});

	return { atOnce, run, end, inHand: () => [...inHand.values()] };
}
