import { createRequire } from "node:module";
import path from "node:path";
import { orFallback } from "./caught.js";
import type { Reader, Snapshot } from "./census-digest.js";
import { codeVersion } from "./code-version.mts";
import { asObject, isStrings } from "./json-shape.mts";
import { once } from "./once.mts";
import { COMMITS_KEPT, hashOf, openResultStore } from "./result-store.mts";

const DIGEST_CODE = "lib/census-digest.js";

type Readers = Map<string, Reader[]>;

type Asked = [rel: string, entries: string[]][];

function readInstalledVersion(name: string): string | null {
	const inPackage = path.join("node_modules", name);
	for (const from of [
		path.join(process.cwd(), "package.json"),
		import.meta.filename,
	]) {
		const load = createRequire(from);
		const version = orFallback(() => {
			const entry = load.resolve(name);
			const at = entry.lastIndexOf(inPackage) + inPackage.length;
			return asObject(load(path.join(entry.slice(0, at), "package.json")))
				?.version;
		}, undefined);
		if (typeof version === "string") return version;
	}
	return null;
}

const readDigestHost = once(() => ({
	code: codeVersion(DIGEST_CODE),
	typescript: readInstalledVersion("typescript"),
	shfmt: process.env.WFC_SHFMT || readInstalledVersion("@wasm-fmt/shfmt"),
}));

const packReaders = (readers: Readers, rels: string[]) => {
	const at = new Map(rels.map((rel, i) => [rel, i]));
	const placeOf = (rel: string) => {
		const place = at.get(rel);
		if (place === undefined)
			throw new Error(`${rel} reads a file but is not on the guard list`);
		return place;
	};
	return [...readers].map(([file, by]) => [
		file,
		by.map(({ rel, unhashed }) => 2 * placeOf(rel) + (unhashed ? 1 : 0)),
	]);
};

function unpackReader(code: unknown, rels: string[]): Reader | undefined {
	if (typeof code !== "number") return undefined;
	const rel = rels[Math.floor(code / 2)];
	return rel === undefined ? undefined : { rel, unhashed: code % 2 === 1 };
}

function unpackReaders(value: unknown, rels: string[]): Readers | undefined {
	if (!Array.isArray(value)) return undefined;
	const readers: Readers = new Map();
	for (const row of value) {
		if (!Array.isArray(row)) return undefined;
		const [file, by]: unknown[] = row;
		if (typeof file !== "string" || !Array.isArray(by)) return undefined;
		const named = by.flatMap((code) => unpackReader(code, rels) ?? []);
		if (named.length < by.length) return undefined;
		readers.set(file, named);
	}
	return readers;
}

const isDecidedByCommit = ({ commit, disk }: Snapshot) =>
	commit !== null && !disk;

function keep<T>(
	snap: Snapshot,
	{
		store: name,
		asked,
		read,
		unpack,
		pack,
	}: {
		store: string;
		asked: Asked;
		read: () => T;
		unpack: (value: unknown) => T | undefined;
		pack: (value: T) => unknown;
	},
): T {
	if (!isDecidedByCommit(snap)) return read();
	const store = openResultStore(snap.root, name, COMMITS_KEPT);
	const key = {
		commit: snap.commit, // ruling:R8469-1
		asked: hashOf(asked), // ruling:R8469-1
		...readDigestHost(), // ruling:R8469-1
	};
	const held = unpack(store.read(key));
	if (held !== undefined) return held;
	const value = read();
	store.write(key, pack(value));
	return value;
}

export const keptReaders = (
	snap: Snapshot,
	asked: Asked,
	read: () => Readers,
): Readers => {
	const rels = asked.map(([rel]) => rel);
	return keep(snap, {
		store: "census-readers",
		asked,
		read,
		unpack: (value) => unpackReaders(value, rels),
		pack: (readers) => packReaders(readers, rels),
	});
};

export const keptReads = (
	snap: Snapshot,
	asked: Asked,
	read: () => string[],
): string[] =>
	keep(snap, {
		store: "census-reads",
		asked,
		read,
		unpack: (value) => (isStrings(value) ? value : undefined),
		pack: (reads) => reads,
	});
