const DAY_MS = 86_400_000;

const FULL_TIME_RE =
	/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(?:(Z)|([+-])(\d\d):(\d\d))$/;
const DATE_RE = /^(\d{4})-(\d\d)-(\d\d)$/;
const DAYS_RE = /^(\d+)d$/;

const FORMS =
	"an RFC 3339 time with its offset (2026-11-10T16:13:04Z), a date read as 00:00 UTC (2026-11-10), or <N>d for N days before now (30d)";

const formRefusal = (flag: string, value: string): string =>
	`${flag} takes ${FORMS}: ${value}${/^\d+$/.test(value) ? ` (did you mean ${value}d?)` : ""}`;

const ORDER_REFUSAL = "--since must fall before --until";
const FUTURE_REFUSAL = "--until must be no later than now";

export interface Window {
	since: number | null;
	until: number;
	label: string;
}

export interface StartedWindow extends Window {
	since: number;
}

interface WindowFlags {
	since?: string | null;
	until?: string | null;
	now: number;
	defaultSince?: string | null;
}

function utcDay(y: number, mo: number, d: number): number | null {
	const back = new Date(0);
	const t = back.setUTCFullYear(y, mo - 1, d);
	return y > 0 &&
		back.getUTCFullYear() === y &&
		back.getUTCMonth() === mo - 1 &&
		back.getUTCDate() === d
		? t
		: null;
}

const FIRST_MS = new Date(0).setUTCFullYear(1, 0, 1);
const LAST_MS = Date.UTC(10_000, 0, 1) - 1;

const bounded = (t: number | null): number | null =>
	t !== null && t >= FIRST_MS && t <= LAST_MS ? t : null;

function parseTime(value: string): number | null {
	const m = FULL_TIME_RE.exec(value);
	if (!m) return null;
	const day = utcDay(Number(m[1]), Number(m[2]), Number(m[3]));
	const [h, mi, s] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
	const [oh, om] = [Number(m[10] ?? 0), Number(m[11] ?? 0)];
	if (day === null || h > 23 || mi > 59 || s > 59 || oh > 23 || om > 59)
		return null;
	const ms = Number((m[7] ?? "").padEnd(3, "0").slice(0, 3));
	const offset = (m[9] === "-" ? -1 : 1) * (oh * 60 + om) * 60_000;
	return bounded(day + ((h * 60 + mi) * 60 + s) * 1000 + ms - offset);
}

function parseBound(value: string, now: number): number | null {
	const days = DAYS_RE.exec(value);
	if (days) {
		const n = Number(days[1]);
		return n > 0 ? bounded(now - n * DAY_MS) : null;
	}
	return parseDateOrTime(value);
}

function parseDateOrTime(value: string): number | null {
	const date = DATE_RE.exec(value);
	if (date) return utcDay(Number(date[1]), Number(date[2]), Number(date[3]));
	return parseTime(value);
}

export const parseInstant = (stamp: unknown): number | null =>
	typeof stamp === "string" ? parseDateOrTime(stamp) : null;

const iso = (t: number): string => new Date(t).toISOString();

export function parseWindow(
	flags: WindowFlags & ({ since: string } | { defaultSince: string }),
): StartedWindow | string;
export function parseWindow(flags: WindowFlags): Window | string;
export function parseWindow({
	since,
	until,
	now,
	defaultSince,
}: WindowFlags): Window | string {
	const untilMs = until == null ? now : parseBound(until, now);
	if (untilMs === null) return formRefusal("--until", String(until));
	let sinceMs: number | null = null;
	if (since != null) {
		sinceMs = parseBound(since, now);
		if (sinceMs === null) return formRefusal("--since", since);
	} else if (defaultSince != null) {
		sinceMs = parseBound(defaultSince, now);
		if (sinceMs === null)
			throw new Error(`default since is not an accepted form: ${defaultSince}`);
	}
	if (untilMs > now) return FUTURE_REFUSAL;
	if (sinceMs !== null && !(sinceMs < untilMs)) return ORDER_REFUSAL;
	return {
		since: sinceMs,
		until: untilMs,
		label:
			sinceMs === null
				? `until ${iso(untilMs)}`
				: `from ${iso(sinceMs)} to ${iso(untilMs)}`,
	};
}

export const isInWindow = (w: Window, t: number): boolean =>
	(w.since === null || t >= w.since) && t < w.until;
