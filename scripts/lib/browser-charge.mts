import { hasFields, type RowOf } from "./json-shape.mts";
import { readJsonl } from "./jsonl.js";
import { isInPeakWindow, openPeakLog, pricedPeakMb } from "./peak-price.mts";

const BROWSER_PEAK_LOG = ".browser-peaks.jsonl";

// measured 2,287 MB, an access check whose page crashed at 163 s; the largest finished run took 1,927 MB, workflow-core#8575
const BROWSER_SEED_MB = 2300;

const PEAK_ROW = {
	at: "string",
	check: "string",
	peakMb: "number",
	code: "number",
} as const;

const hasVerdict = ({ code }: { code: number }) => code === 0 || code === 1;

const peakLog = openPeakLog<RowOf<typeof PEAK_ROW>>(BROWSER_PEAK_LOG, (file) =>
	(readJsonl(file)?.rows ?? []).filter((r) => hasFields(r, PEAK_ROW)),
);

export const browserPeakLogPath = peakLog.pathOf;

export function browserChargeMb(check?: string, root?: string): number {
	const now = Date.now();
	const rows = root === undefined ? [] : peakLog.rowsOf(root);
	const own = rows.filter((r) => r.check === check && isInPeakWindow(r, now)); // ruling:R8575-2
	const peaksOf = (runs: typeof own) => runs.map((r) => r.peakMb);
	return Math.max(
		pricedPeakMb(peaksOf(own.filter(hasVerdict)), BROWSER_SEED_MB),
		pricedPeakMb(peaksOf(own.filter((r) => !hasVerdict(r))), 0),
	);
}
