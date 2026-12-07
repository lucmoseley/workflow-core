export interface IssueRef {
	repo: string | null;
	number: number;
}

export function parseIssueRef(url: string | null | undefined): IssueRef | null {
	if (!url) return null;
	const m = String(url).match(/\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/?$/);
	if (m) return { repo: m[1] ?? null, number: Number(m[2]) };
	const n = Number(String(url).split("/").pop());
	return Number.isInteger(n) && n > 0 ? { repo: null, number: n } : null;
}

export function parseQualifiedRef(
	text: unknown,
): { repo: string; number: number } | null {
	const m =
		typeof text === "string" ? /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(text) : null;
	return m?.[1] && m[2] ? { repo: m[1], number: Number(m[2]) } : null;
}

export function parseRepoOfUrl(url: string | null | undefined): string | null {
	const m = url ? String(url).match(/\/repos\/([^/]+\/[^/]+)\/?$/) : null;
	return m?.[1] ?? null;
}

export const isSameRepo = (a: string | null, b: string | null): boolean =>
	!!a && !!b && a.toLowerCase() === b.toLowerCase();

export const isInOtherRepo = (
	ref: IssueRef,
	childRepo: string | null,
): boolean => !!ref.repo && !isSameRepo(ref.repo, childRepo);

export const refLabel = (ref: IssueRef, childRepo: string | null): string =>
	isInOtherRepo(ref, childRepo)
		? `${ref.repo}#${ref.number}`
		: `#${ref.number}`;

export function refRepoOf<S extends string | null>(
	ref: { owner: string | null; name: string | null },
	self: S,
): string | S {
	if (ref.name === null) return self;
	const owner = ref.owner ?? self?.split("/")[0] ?? null;
	return [owner, ref.name].filter(Boolean).join("/");
}

export const refKey = (ref: IssueRef): string =>
	`${(ref.repo ?? "").toLowerCase()}#${ref.number}`;

interface RefForm {
	notAfter: RegExp | null;
	ownerName: boolean;
	bare: RegExp | null;
	wordEnd: boolean;
	skip?: RegExp;
}

interface ScannedRef {
	text: string;
	index: number;
	owner: string | null;
	name: string | null;
	number: number;
}

interface Prefix {
	prefixEnd: number;
	ownerEnd: number | null;
}

export const SECTION = /§[A-Z]?\d+(?:\.\d+)*/g;

export const REF_FORMS = {
	identifier: {
		notAfter: /[\w&/]/,
		ownerName: false,
		bare: /[\w.-]/,
		wordEnd: true,
		skip: SECTION,
	},
	citation: {
		notAfter: /[\w&{$]/,
		ownerName: true,
		bare: /[\w-]/,
		wordEnd: true,
	},
	blocker: { notAfter: null, ownerName: true, bare: null, wordEnd: false },
};

const WORD = /\w/;
const NAME = /[\w.-]/;

function runEnds(text: string, cls: RegExp): Int32Array {
	const ends = new Int32Array(text.length + 1);
	let end = text.length;
	ends[end] = end;
	for (let i = text.length - 1; i >= 0; i--) {
		if (!cls.test(text.charAt(i))) end = i;
		ends[i] = end;
	}
	return ends;
}

function endAt(ends: Int32Array, i: number): number {
	const end = ends[i];
	if (end === undefined) throw new RangeError(`no run end at ${i}`);
	return end;
}

export function scanIssueRefs(text: string, form: RefForm): ScannedRef[] {
	const names = runEnds(text, NAME);
	const bares = form.bare ? runEnds(text, form.bare) : names;
	const digits = runEnds(text, /\d/);
	const skip = form.skip && new RegExp(form.skip.source, "y");
	const numberEnd = (at: number): number | null => {
		if (text.charAt(at) !== "#") return null;
		const end = endAt(digits, at + 1);
		if (end === at + 1) return null;
		return form.wordEnd && WORD.test(text.charAt(end)) ? null : end;
	};
	const prefixesAt = (at: number): Prefix[] => {
		const out: Prefix[] = [];
		const ownerEnd = endAt(names, at);
		if (form.ownerName && ownerEnd > at && text.charAt(ownerEnd) === "/") {
			const nameEnd = endAt(names, ownerEnd + 1);
			if (nameEnd > ownerEnd + 1) out.push({ prefixEnd: nameEnd, ownerEnd });
		}
		const bareEnd = endAt(bares, at);
		if (form.bare && bareEnd > at)
			out.push({ prefixEnd: bareEnd, ownerEnd: null });
		out.push({ prefixEnd: at, ownerEnd: null });
		return out;
	};
	const admitted = (at: number): boolean =>
		!form.notAfter || at === 0 || !form.notAfter.test(text.charAt(at - 1));
	const refOf = (
		at: number,
		{ prefixEnd, ownerEnd }: Prefix,
		end: number,
	): ScannedRef => ({
		text: text.slice(at, end),
		index: at,
		owner: ownerEnd === null ? null : text.slice(at, ownerEnd),
		name:
			prefixEnd === at
				? null
				: text.slice(ownerEnd === null ? at : ownerEnd + 1, prefixEnd),
		number: Number(text.slice(prefixEnd + 1, end)),
	});
	const refAt = (at: number): ScannedRef | null => {
		if (!admitted(at)) return null;
		for (const prefix of prefixesAt(at)) {
			const end = numberEnd(prefix.prefixEnd);
			if (end !== null) return refOf(at, prefix, end);
		}
		return null;
	};
	const refs: ScannedRef[] = [];
	for (let at = 0; at < text.length; ) {
		const ref = refAt(at);
		if (ref) refs.push(ref);
		if (skip) skip.lastIndex = at;
		const skipped = ref ? null : skip?.exec(text);
		at = ref ? at + ref.text.length : at + (skipped?.[0].length || 1);
	}
	return refs;
}
