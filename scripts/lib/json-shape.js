const { malformedAnswerError } = require("./outcome-error");

/**
 * @param {unknown} v
 * @returns {Record<string, unknown> | null}
 */
const asObject = (v) =>
	v !== null && typeof v === "object" && !Array.isArray(v)
		? /** @type {Record<string, unknown>} */ (v)
		: null;

/**
 * @param {unknown} v
 * @returns {Record<string, unknown>[]}
 */
const objectsIn = (v) =>
	Array.isArray(v)
		? v.flatMap((x) => {
				const o = asObject(x);
				return o ? [o] : [];
			})
		: [];

/**
 * @param {unknown} v
 * @returns {(Record<string, unknown> & {number: number})[]}
 */
const numberedObjectsIn = (v) =>
	objectsIn(v).flatMap((o) =>
		typeof o.number === "number" ? [{ ...o, number: o.number }] : [],
	);

/** @typedef {{string: string, number: number}} FieldKinds */

/** @typedef {Record<string, keyof FieldKinds>} FieldSpec */

/**
 * @template {FieldSpec} S
 * @typedef {Record<string, unknown> & {[K in keyof S]: FieldKinds[S[K]]}} RowOf
 */

/**
 * @template {FieldSpec} [S={}]
 * @param {unknown} v
 * @param {string} what
 * @param {S} [fields]
 * @returns {RowOf<S>[]}
 */
const objectsOrThrow = (v, what, fields) => {
	if (!Array.isArray(v)) throw malformedAnswerError(`${what}: not a list`);
	return v.map((x, i) => {
		const o = asObject(x);
		if (!o) throw malformedAnswerError(`${what}: row ${i} is not an object`);
		for (const [field, kind] of Object.entries(fields ?? {}))
			if (typeof o[field] !== kind)
				throw malformedAnswerError(`${what}: row ${i} has no ${kind} ${field}`);
		return /** @type {RowOf<S>} */ (o);
	});
};

/**
 * @param {unknown} v
 * @returns {string[]}
 */
const stringMembers = (v) =>
	Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];

/**
 * @param {unknown} v
 * @returns {Record<string, string>}
 */
const stringRecord = (v) => {
	/** @type {Record<string, string>} */
	const out = {};
	for (const [k, x] of Object.entries(asObject(v) ?? {}))
		if (typeof x === "string") out[k] = x;
	return out;
};

/**
 * @param {unknown} v
 * @returns {string | null}
 */
const stringOrNull = (v) => (typeof v === "string" ? v : null);

/**
 * @param {unknown} v
 * @returns {string | undefined}
 */
const stringOrUndefined = (v) => (typeof v === "string" ? v : undefined);

/**
 * @param {unknown} v
 * @returns {v is string | undefined}
 */
const isOptionalString = (v) => v === undefined || typeof v === "string";

/**
 * @param {unknown} v
 * @returns {v is number | undefined}
 */
const isOptionalNumber = (v) => v === undefined || typeof v === "number";

/**
 * @param {unknown} v
 * @returns {v is string | null}
 */
const isStringOrNull = (v) => v === null || typeof v === "string";

/**
 * @param {unknown} v
 * @returns {v is number | null}
 */
const isNumberOrNull = (v) => v === null || typeof v === "number";

/**
 * @param {unknown} v
 * @returns {v is string | null | undefined}
 */
const isOptionalStringOrNull = (v) =>
	v === undefined || v === null || typeof v === "string";

/**
 * @param {unknown} v
 * @returns {string}
 */
const stringOrEmpty = (v) => (typeof v === "string" ? v : "");

/**
 * @param {unknown} v
 * @returns {string[]}
 */
const labelNames = (v) =>
	Array.isArray(v)
		? v.flatMap((l) => {
				const name = typeof l === "string" ? l : asObject(l)?.name;
				return typeof name === "string" ? [name] : [];
			})
		: [];

/**
 * @param {unknown} v
 * @returns {{name: string}[]}
 */
const namedLabels = (v) =>
	objectsIn(v).flatMap((l) =>
		typeof l.name === "string" ? [{ name: l.name }] : [],
	);

module.exports = {
	asObject,
	objectsIn,
	numberedObjectsIn,
	objectsOrThrow,
	stringMembers,
	stringRecord,
	stringOrNull,
	stringOrUndefined,
	isOptionalString,
	isOptionalNumber,
	isStringOrNull,
	isNumberOrNull,
	isOptionalStringOrNull,
	stringOrEmpty,
	labelNames,
	namedLabels,
};
