import cp from "node:child_process";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pidAlive } from "./arbiter-proc.js";
import { caught } from "./caught.js";
import { asObject, isStrings } from "./json-shape.mts";
import { parseJsonlRow } from "./jsonl.js";
import { rewriteSnapshotManifest } from "./manifest-freshen.js";
import { readAvailableMb } from "./meminfo.js";
import { noop } from "./noop.js";
import { pidLock } from "./pid-lock.js";
import { type RenderSpend, takeRenders, validRenders } from "./run-prep.mts";
import { defaultQueueDir, readPeerClimbMb } from "./suite-queue.js";

// guess, workflow-core#7977
const RENDER_FLOOR_MB = 1800;

// guess, workflow-core#7977
const LOCK_POLL_MS = 250;

const CHILD = path.join(import.meta.dirname, "..", "wait-render.mts");

const lockFile = () => path.join(os.tmpdir(), "wfc-wait-render.lock");

type MbResult = { ok: true; mb: number } | { ok: false; error: string };
interface Writer {
	write: (s: string) => unknown;
}

interface Rewrite {
	given: string | null;
	text: string;
}

type Edges = Record<string, string[]>;

interface RenderRequest {
	dir: string;
	home: string;
	session: string | null;
}

type RenderResult =
	| {
			state: "rendered";
			err: string;
			rewrite: Rewrite | null;
			edges: Edges;
			renders: RenderSpend[];
	  }
	| { state: "skipped"; why: string }
	| { state: "failed"; why: string }
	| { state: "withdrawn" };

type Phase = "locked-out" | "rendering";

interface ChildSeams {
	say: (line: Record<string, unknown>) => void;
	lock?: { acquire: () => boolean; release: () => void };
	availableMb?: () => MbResult;
	climbMb?: () => number;
	render?: (
		request: RenderRequest,
		err: Writer,
	) => { edges: Edges | null; rewrite: Rewrite | null };
	takeRenders?: () => RenderSpend[];
	sleep?: (ms: number) => Promise<void>;
	alive?: (pid: number) => boolean;
}

function roomRefusal(availableMb: () => MbResult, climbMb: () => number) {
	const available = availableMb();
	if (!available.ok) return `MemAvailable would not read (${available.error})`;
	const climb = climbMb();
	if (available.mb - climb >= RENDER_FLOOR_MB) return null;
	return `MemAvailable ${available.mb} MB less the gate's climb ${climb} MB is under the ${RENDER_FLOOR_MB} MB render floor`;
}

const renderInto = ({ dir, home, session }: RenderRequest, err: Writer) =>
	rewriteSnapshotManifest(dir, home, { session, err });

export async function renderWhenFree(
	request: RenderRequest & { parent: number },
	{
		say,
		lock = pidLock(lockFile(), path.basename(CHILD)),
		availableMb = readAvailableMb,
		climbMb = () => readPeerClimbMb(defaultQueueDir()),
		render = renderInto,
		takeRenders: takeOwnRenders = takeRenders,
		sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		alive = pidAlive,
	}: ChildSeams,
): Promise<void> {
	let saidLockedOut = false;
	while (!lock.acquire()) {
		if (!saidLockedOut) say({ state: "locked-out" });
		saidLockedOut = true;
		await sleep(LOCK_POLL_MS);
		if (!alive(request.parent)) return;
	}
	try {
		const refusal = roomRefusal(availableMb, climbMb);
		if (refusal) {
			say({ state: "skipped", why: refusal });
			return;
		}
		say({ state: "rendering" });
		const err: string[] = [];
		try {
			takeOwnRenders();
			const done = render(request, { write: (s) => err.push(s) });
			const renders = takeOwnRenders();
			say(
				done.edges
					? {
							state: "rendered",
							err: err.join(""),
							rewrite: done.rewrite,
							edges: done.edges,
							renders,
						}
					: { state: "skipped", why: err.join("").trim() },
			);
		} catch (error) {
			say({ state: "failed", why: caught(error).message });
		}
	} finally {
		lock.release();
	}
}

function parseRewrite(value: unknown): Rewrite | null {
	const rewrite = asObject(value);
	const given = rewrite?.given;
	const text = rewrite?.text;
	if (typeof text !== "string") return null;
	return { given: typeof given === "string" ? given : null, text };
}

function parseEdges(value: unknown): Edges | null {
	const edges = asObject(value);
	if (!edges) return null;
	const entries = Object.entries(edges);
	return entries.every(([, readers]) => isStrings(readers))
		? Object.fromEntries(entries as [string, string[]][])
		: null;
}

function parseLine(value: unknown): RenderResult | Phase | null {
	const line = asObject(value);
	const state = line?.state;
	if (state === "locked-out" || state === "rendering") return state;
	const edges = parseEdges(line?.edges);
	if (state === "rendered" && edges)
		return {
			state,
			err: String(line?.err ?? ""),
			rewrite: parseRewrite(line?.rewrite),
			edges,
			renders: validRenders(line?.renders),
		};
	if (state === "skipped" || state === "failed")
		return { state, why: String(line?.why ?? "") };
	return null;
}

export interface WaitRender {
	settle: () => Promise<RenderResult>;
	discard: () => RenderSpend[];
}

export function startWaitRender(
	request: RenderRequest,
	script = CHILD,
): WaitRender {
	const child = cp.spawn(process.execPath, [script], {
		stdio: ["pipe", "ignore", "inherit", "pipe"],
	});
	let phase: "starting" | Phase = "starting";
	let result: RenderResult | null = null;
	let settling = false;
	const ended = new Promise<void>((resolve) => {
		child.once("close", () => resolve());
		child.once("error", (error) => {
			result ??= { state: "failed", why: caught(error).message };
			resolve();
		});
	});
	const withdrawIfHeld = () => {
		if (settling && phase === "locked-out" && result === null)
			child.kill("SIGTERM");
	};
	let pending: string[] = [];
	const readAnswer = (chunk: string) => {
		pending.push(chunk);
		if (!chunk.includes("\n")) return;
		const lines = pending.join("").split("\n");
		pending = [lines.pop() ?? ""];
		for (const text of lines) {
			const parsed = parseLine(parseJsonlRow(text));
			if (parsed === null) continue;
			if (typeof parsed === "string") phase = parsed;
			else result = parsed;
		}
		withdrawIfHeld();
	};
	const answer = child.stdio[3];
	if (answer instanceof Readable)
		answer.setEncoding("utf8").on("data", readAnswer);
	child.stdin?.on("error", noop);
	child.stdin?.end(JSON.stringify({ ...request, parent: process.pid }));
	return {
		async settle() {
			settling = true;
			withdrawIfHeld();
			await ended;
			if (result) return result;
			if (phase === "locked-out") return { state: "withdrawn" };
			return {
				state: "failed",
				why: "the render child exited without an answer",
			};
		},
		discard() {
			if (child.exitCode === null && child.signalCode === null)
				child.kill("SIGKILL");
			return result?.state === "rendered" ? result.renders : [];
		},
	};
}
