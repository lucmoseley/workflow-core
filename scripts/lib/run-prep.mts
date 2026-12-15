import { performance } from "node:perf_hooks";
import { asObject, objectsIn } from "./json-shape.mts";

type DeriveCache = "hit" | "partial" | "miss";

export interface RenderSpend {
	ms: number;
	derived: number;
	tests: number;
}

export interface RunPrep {
	renderS?: number;
	renderInWaitS?: number;
	renders?: number;
	deriveCache?: DeriveCache;
	rowsDerived?: number;
	snapshotS?: number;
	snapshotInWaitS?: number;
}

export interface InWait {
	inWait?: boolean;
}

const DERIVE_CACHE: readonly DeriveCache[] = ["hit", "partial", "miss"];

interface Held {
	renders: (RenderSpend & { inWait: boolean })[];
	snapshotMs: number | null;
	snapshotInWaitMs: number | null;
}

let held: Held | null = null;

function heldOrFresh(): Held {
	held ??= { renders: [], snapshotMs: null, snapshotInWaitMs: null };
	return held;
}

export function noteRender(
	{ ms, derived, tests }: RenderSpend,
	{ inWait = false }: InWait = {},
): void {
	heldOrFresh().renders.push({ ms, derived, tests, inWait });
}

function noteSnapshot(ms: number, { inWait = false }: InWait): void {
	const h = heldOrFresh();
	h.snapshotMs = (h.snapshotMs ?? 0) + ms;
	if (inWait) h.snapshotInWaitMs = (h.snapshotInWaitMs ?? 0) + ms;
}

export function timedSnapshot<T>(make: () => T, at: InWait = {}): T {
	const from = performance.now();
	try {
		return make();
	} finally {
		noteSnapshot(performance.now() - from, at);
	}
}

const seconds = (ms: number) => Math.round(ms) / 1000;

function cacheOutcome({ derived, tests }: RenderSpend): DeriveCache {
	if (derived === 0) return "hit";
	return derived >= tests ? "miss" : "partial";
}

const sumOf = (values: number[]) => values.reduce((a, b) => a + b, 0);

export function takeRenders(): RenderSpend[] {
	if (!held) return [];
	const renders = held.renders.map(({ ms, derived, tests }) => ({
		ms,
		derived,
		tests,
	}));
	held.renders = [];
	return renders;
}

function renderFields(renders: Held["renders"]): RunPrep {
	const [first] = renders;
	if (!first) return {};
	const inWait = renders.filter((r) => r.inWait);
	return {
		renderS: seconds(sumOf(renders.map((r) => r.ms))),
		...(inWait.length > 0
			? { renderInWaitS: seconds(sumOf(inWait.map((r) => r.ms))) }
			: {}),
		renders: renders.length,
		deriveCache: cacheOutcome(first),
		rowsDerived: sumOf(renders.map((r) => r.derived)),
	};
}

export function takePrep(): RunPrep | null {
	const h = held;
	held = null;
	if (!h) return null;
	const prep: RunPrep = {
		...renderFields(h.renders),
		...(h.snapshotMs === null ? {} : { snapshotS: seconds(h.snapshotMs) }),
		...(h.snapshotInWaitMs === null
			? {}
			: { snapshotInWaitS: seconds(h.snapshotInWaitMs) }),
	};
	return Object.keys(prep).length > 0 ? prep : null;
}

const isCount = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v) && v >= 0;

const isWhole = (v: unknown): v is number => Number.isInteger(v) && isCount(v);

export function validPrep(raw: unknown): RunPrep | null {
	const o = asObject(raw);
	if (!o) return null;
	const cache = DERIVE_CACHE.find((c) => c === o.deriveCache);
	const prep: RunPrep = {
		...(isCount(o.renderS) ? { renderS: o.renderS } : {}),
		...(isCount(o.renderInWaitS) ? { renderInWaitS: o.renderInWaitS } : {}),
		...(isWhole(o.renders) ? { renders: o.renders } : {}),
		...(cache ? { deriveCache: cache } : {}),
		...(isWhole(o.rowsDerived) ? { rowsDerived: o.rowsDerived } : {}),
		...(isCount(o.snapshotS) ? { snapshotS: o.snapshotS } : {}),
		...(isCount(o.snapshotInWaitS)
			? { snapshotInWaitS: o.snapshotInWaitS }
			: {}),
	};
	return Object.keys(prep).length > 0 ? prep : null;
}

export function validRenders(raw: unknown): RenderSpend[] {
	return objectsIn(raw).flatMap(({ ms, derived, tests }) =>
		isCount(ms) && isCount(derived) && isCount(tests)
			? [{ ms, derived, tests }]
			: [],
	);
}
