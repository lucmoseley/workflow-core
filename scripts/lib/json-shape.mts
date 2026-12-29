import { malformedAnswerError } from "./outcome-error.js";

export const isObject = (v: unknown): v is Record<string, unknown> =>
	v !== null && typeof v === "object" && !Array.isArray(v);

export const asObject = (v: unknown): Record<string, unknown> | null =>
	isObject(v) ? v : null;

export const objectsIn = (v: unknown): Record<string, unknown>[] =>
	Array.isArray(v)
		? v.flatMap((x) => {
				const o = asObject(x);
				return o ? [o] : [];
			})
		: [];

interface FieldKinds {
	string: string;
	number: number;
	stringOrNull: string | null;
}

export const isStringOrNull = (v: unknown): v is string | null =>
	v === null || typeof v === "string";

type FieldKindChecks = {
	[K in keyof FieldKinds]: {
		is: (v: unknown) => v is FieldKinds[K];
		noun: string;
	};
};

const FIELD_KINDS: FieldKindChecks = {
	string: { is: (v) => typeof v === "string", noun: "a string" },
	number: { is: (v) => typeof v === "number", noun: "a number" },
	stringOrNull: { is: isStringOrNull, noun: "a string or null" },
};

type FieldSpec = Record<string, keyof FieldKinds>;

export type RowOf<S extends FieldSpec> = Record<string, unknown> & {
	[K in keyof S]: FieldKinds[S[K]];
};

export const hasFields = <S extends FieldSpec>(
	o: Record<string, unknown>,
	fields: S,
): o is RowOf<S> =>
	Object.entries(fields).every(([field, kind]) =>
		FIELD_KINDS[kind].is(o[field]),
	);

export const objectOrThrow = <S extends FieldSpec = Record<never, never>>(
	v: unknown,
	what: string,
	fields?: S,
): RowOf<S> => {
	const o = asObject(v);
	if (!o) throw malformedAnswerError(`${what} is not an object`);
	for (const [field, kind] of Object.entries(fields ?? {}))
		if (!FIELD_KINDS[kind].is(o[field]))
			throw malformedAnswerError(
				`${what}: field ${field} is not ${FIELD_KINDS[kind].noun}`,
			);
	return o as RowOf<S>;
};

export const objectsOrThrow = <S extends FieldSpec = Record<never, never>>(
	v: unknown,
	what: string,
	fields?: S,
): RowOf<S>[] => {
	if (!Array.isArray(v)) throw malformedAnswerError(`${what}: not a list`);
	return v.map((x, i) => objectOrThrow(x, `${what}: row ${i}`, fields));
};

export const isStrings = (v: unknown): v is string[] =>
	Array.isArray(v) && v.every((x) => typeof x === "string");

export const isStringRecord = (v: unknown): v is Record<string, string> =>
	isObject(v) && Object.values(v).every((x) => typeof x === "string");

export const stringMembers = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];

export const stringRecord = (v: unknown): Record<string, string> => {
	const out: Record<string, string> = {};
	for (const [k, x] of Object.entries(asObject(v) ?? {}))
		if (typeof x === "string") out[k] = x;
	return out;
};

export const stringOrNull = (v: unknown): string | null =>
	typeof v === "string" ? v : null;

export const stringsOrNull = (v: unknown): string[] | null =>
	isStrings(v) ? v : null;

export const stringOrUndefined = (v: unknown): string | undefined =>
	typeof v === "string" ? v : undefined;

export const isOptionalString = (v: unknown): v is string | undefined =>
	v === undefined || typeof v === "string";

export const isOptionalNumber = (v: unknown): v is number | undefined =>
	v === undefined || typeof v === "number";

export const isNumberOrNull = (v: unknown): v is number | null =>
	v === null || typeof v === "number";

export const isOptionalStringOrNull = (
	v: unknown,
): v is string | null | undefined =>
	v === undefined || v === null || typeof v === "string";

export const stringOrEmpty = (v: unknown): string =>
	typeof v === "string" ? v : "";

export const oneOf = <T extends string>(
	kinds: readonly T[],
	v: unknown,
	what: string,
): T => {
	const known = kinds.find((k) => k === v);
	if (known === undefined)
		throw malformedAnswerError(`${what} is not one of ${kinds.join(", ")}`);
	return known;
};

export const numberOrNull = (v: unknown, what: string): number | null => {
	if (v === null || typeof v === "number") return v;
	throw malformedAnswerError(`${what} is not a number or null`);
};

export const labelNames = (v: unknown): string[] =>
	Array.isArray(v)
		? v.flatMap((l) => {
				const name = typeof l === "string" ? l : asObject(l)?.name;
				return typeof name === "string" ? [name] : [];
			})
		: [];

export const namedLabels = (v: unknown): { name: string }[] =>
	objectsIn(v).flatMap((l) =>
		typeof l.name === "string" ? [{ name: l.name }] : [],
	);
