import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { caught } from "./caught.js";
import { endTrees } from "./end-trees.mts";
import type { RowApart, RowRan } from "./precommit-dispatch.js";
import { ROW_END } from "./precommit-row-end.mts";

// code-edges loads: ./precommit-row-worker.mts
const WORKER = path.join(import.meta.dirname, "precommit-row-worker.mts");

// measured 21-23 s at 4 checks, 22-27 s at 3, 34-42 s at 2, 40-47 s in order, two landings overlapping, workflow-core#8309
const AT_ONCE = 4; // ruling:R8309-3
// measured 80 s for the slowest check over 943 landing runs, workflow-core#8309
const ROW_LIMIT_MS = 600_000; // ruling:R8309-6
// guess, workflow-core#8309
export const END_GRACE_MS = 5000;
// guess, workflow-core#8309
const LAST_WORDS_MS = 1000;

type Verdict = RowApart["verdict"];

interface Hand {
	id: string;
	ran: RowRan | null;
	settle: (verdict: Verdict) => void;
}

interface Worker {
	child: ChildProcess;
	heard: { 1: string; 2: string };
	hand: Hand | null;
}

function takeHeard({ heard }: Worker): RowApart["heard"] {
	const said: RowApart["heard"] = [];
	for (const fd of [2, 1] as const) {
		const at = heard[fd].indexOf(ROW_END);
		const text = at === -1 ? heard[fd] : heard[fd].slice(0, at);
		heard[fd] = at === -1 ? "" : heard[fd].slice(at + ROW_END.length);
		if (text) said.push([fd, text]);
	}
	return said;
}

function settleOnceAllHeard({ heard, hand }: Worker) {
	if (hand?.ran && heard[1].includes(ROW_END) && heard[2].includes(ROW_END))
		hand.settle(hand.ran);
}

export function openRowPool({ limitMs = ROW_LIMIT_MS } = {}) {
	const idle: Worker[] = [];
	const live = new Set<Worker>();
	const end = () =>
		endTrees(
			[...live].flatMap(({ child }) => child.pid ?? []),
			END_GRACE_MS,
		);
	process.once("exit", end);

	const start = async (): Promise<Worker> => {
		const child = fork(WORKER, { stdio: ["ignore", "pipe", "pipe", "ipc"] });
		await once(child, "spawn");
		const worker: Worker = { child, heard: { 1: "", 2: "" }, hand: null };
		live.add(worker);
		for (const [fd, stream] of [
			[1, child.stdout],
			[2, child.stderr],
		] as const)
			stream?.setEncoding("utf8").on("data", (text: string) => {
				worker.heard[fd] += text;
				settleOnceAllHeard(worker);
			});
		child.on("message", (ran) => {
			if (worker.hand) worker.hand.ran = ran as RowRan;
			settleOnceAllHeard(worker);
		});
		child.on("error", (e) => worker.hand?.settle({ fault: e.message }));
		child.once("exit", async (code, signal) => {
			live.delete(worker);
			if (idle.includes(worker)) idle.splice(idle.indexOf(worker), 1);
			await Promise.race([once(child, "close"), delay(LAST_WORDS_MS)]);
			worker.hand?.settle({
				fault: `its process ended (${signal ?? `exit ${code}`}) before it gave a verdict`,
			});
		});
		return worker;
	};

	const judge = (worker: Worker, id: string): Promise<RowApart> =>
		new Promise((resolve) => {
			const limit = setTimeout(() => {
				worker.hand?.settle({
					fault: `it gave no verdict in ${limitMs / 1000} s, so its process was ended`,
				});
				if (worker.child.pid) endTrees([worker.child.pid], END_GRACE_MS);
			}, limitMs);
			const settle = (verdict: Verdict) => {
				clearTimeout(limit);
				worker.hand = null;
				if ("exit" in verdict) idle.push(worker);
				resolve({ heard: takeHeard(worker), verdict });
			};
			worker.hand = { id, ran: null, settle };
			worker.child.send(id);
		});

	const run = async ({ id }: { id: string }): Promise<RowApart> => {
		try {
			return await judge(idle.pop() ?? (await start()), id);
		} catch (e) {
			return {
				heard: [],
				verdict: { fault: `its process did not start: ${caught(e).message}` },
			};
		}
	};

	return {
		atOnce: AT_ONCE,
		run,
		end,
		inHand: () => [...live].flatMap(({ hand }) => hand?.id ?? []),
	};
}
