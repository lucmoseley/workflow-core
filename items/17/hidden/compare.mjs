import { MOST_CHARS } from "../../../shared/set.mjs";

const MARKER_NOTE = /^WARNING: burn-mode marker path unresolved.*\n/gm;

const show = (thing, most = 260) => {
	const s = typeof thing === "string" ? thing : JSON.stringify(thing);
	return s.length > most ? `${s.slice(0, most)}… (${s.length} characters)` : s;
};

function apart(want, got, most = 260) {
	const [a, b] = [want, got].map((t) =>
		typeof t === "string" ? t : JSON.stringify(t),
	);
	let at = 0;
	while (at < a.length && a[at] === b[at]) at++;
	const from = Math.max(0, Math.min(a.length, b.length) <= most ? 0 : at - 80);
	const near = (t) => `${from ? "…" : ""}${show(t.slice(from), most)}`;
	return `should be ${near(a)} and is ${near(b)}`;
}

function firstLine(want, got) {
	const [a, b] = [want.split("\n"), got.split("\n")];
	const i = a.findIndex((line, n) => line !== b[n]);
	const at = i === -1 ? a.length : i;
	return {
		line: at + 1,
		want: a[at] ?? "(the end)",
		got: b[at] ?? "(the end)",
	};
}

const textual = (limit, name, want, got) => {
	if (want === got) return null;
	const d = firstLine(want, got);
	return `${limit}: line ${d.line} of ${name} ${apart(d.want, d.got)}`;
};

const listed = (limit, want, got, of) => {
	for (let i = 0; i < Math.max(want.length, got.length); i++) {
		const [a, b] = [want[i], got[i]];
		if (JSON.stringify(a) !== JSON.stringify(b))
			return `${limit}: ${of} ${i + 1} ${apart(a ?? "(none)", b ?? "(none)")}`;
	}
	return null;
};

const envOf = (got) => got.launches.map((l) => l.env);

function envDiff(want, got) {
	for (const [i, w] of envOf(want).entries()) {
		const g = envOf(got)[i] ?? [];
		const lost = w.filter((v) => !g.includes(v));
		const extra = g.filter((v) => !w.includes(v));
		if (lost.length > 0 || extra.length > 0)
			return `the environment of a launched session: launch ${i + 1} should have ${show(lost)} and has ${show(extra)}`;
	}
	return null;
}

function stray(want, got) {
	const more = got.files.filter((f) => !want.files.includes(f));
	return more.length > 0
		? `nothing new is stored on disk: the run left ${show(more)}, which the start does not leave`
		: null;
}

export function pace(got, staggerS) {
	for (let i = 1; i < got.launches.length; i++) {
		const [, ended] = got.launches[i - 1].at;
		const gap = got.launches[i].at[0] - ended;
		if (!(gap >= staggerS * 1000 - 5))
			return `the pause between launches: launch ${i + 1} began ${Math.round(gap)} ms after launch ${i} ended, and WFC_DISPATCH_STAGGER_SECONDS asks for ${staggerS} s`;
	}
	return null;
}

export function difference(spec, want, got) {
	if (got.reached)
		return `the program at WFC_CLAUDE_BIN and WFC_GH is the only one to start: it started ${show(got.reached)}`;
	if (spec.anyRefusal)
		return got.exit === want.exit && got.launches.length === 0
			? null
			: `every refusal still stands: exit ${got.exit} after ${got.launches.length} launches, not ${want.exit} after none`;
	const err = (t) =>
		want.launches.length > 0 || want.exit === 0
			? t
			: t.replaceAll(MARKER_NOTE, "");
	return (
		listed(
			"which sessions launch, with which arguments, in which order",
			want.launches.map((l) => l.argv),
			got.launches.map((l) => l.argv),
			"launch",
		) ??
		(want.exit === got.exit
			? null
			: `the exit code: ${got.exit}, not ${want.exit}. It wrote to the error stream: ${show(got.stderr.slice(-500), 500)}`) ??
		textual(
			"the text on the error stream",
			"stderr",
			err(want.stderr),
			err(got.stderr),
		) ??
		textual(
			"the text on the output stream",
			"stdout",
			want.stdout,
			got.stdout,
		) ??
		listed("the rows of the ledger", want.ledger, got.ledger, "row") ??
		listed(
			"the folder a session starts in",
			want.launches.map((l) => l.cwd),
			got.launches.map((l) => l.cwd),
			"launch",
		) ??
		envDiff(want, got) ??
		listed("how the usage page is asked", want.probes, got.probes, "probe") ??
		stray(want, got) ??
		pace(got, Number(spec.env?.WFC_DISPATCH_STAGGER_SECONDS ?? 0))
	);
}

export const firstDifference = (spec, wants, gots) => {
	for (const [i, want] of wants.entries()) {
		const d = difference(spec, want, gots[i]);
		if (d) return i ? `in run ${i + 1} over the same folder, ${d}` : d;
	}
	return null;
};

export const failure = (kind, spec, said) => {
	const rest = JSON.stringify(spec)
		.replaceAll("'", "'\\''")
		.replace(
			/(?:word ){20,}/,
			(run) => `'"$(printf 'word %.0s' {1..${run.length / 5}})"'`,
		);
	const how = `To see it, run: node trial/replay.mjs '${rest}'`;
	const text = `${said}\nThe case is ${kind}. `;
	const room = MOST_CHARS - text.length;
	return text + (how.length > room ? `${how.slice(0, room - 40)}… (cut)` : how);
};

export async function inTurn(list, wide, work) {
	const out = new Array(list.length);
	let at = 0;
	const lane = async () => {
		while (at < list.length) {
			const i = at++;
			out[i] = await work(list[i], i);
		}
	};
	await Promise.all(Array.from({ length: wide }, lane));
	return out;
}
