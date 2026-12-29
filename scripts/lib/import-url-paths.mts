import { closeOf, inertSpans, isProse, topLevelArgs } from "./js-lex.js";
import { escapeRe } from "./regex-group.mts";

const BASE = "import.meta.url";
const DIR = "import.meta.dirname";

const OWN_FILE =
	/^(?:(?:url\.)?fileURLToPath\(\s*import\.meta\.url\s*(?:,\s*)?\)|new\s+URL\(\s*import\.meta\.url\s*(?:,\s*)?\)\s*\.\s*pathname)/;
const DECLARED = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g;
const DIRNAME_CALL = /(?<![\w$.])(?:path\.)?dirname\(/g;
const URL_CALL = /(?<![\w$.])new\s+URL\(/g;
const TO_PATH_CALL = /(?<![\w$.])(?:url\.)?fileURLToPath\(/g;

const PATH_OF_URL = /^\s*\.\s*(?:pathname|href)(?![\w$])/;

const HELD_NAME =
	/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*$/;

const HAS_SCHEME_OR_ROOT = /^["'`](?:[a-z][a-z0-9+.-]*:|[/\\])/i;

const PLAIN_LITERAL = /^(["'`])([^"'`$\\\n]*)\1$/;

const TEMPLATE_HEAD = /^`([^`$\\]*)\$\{/;

interface Call {
	at: number;
	end: number;
	args: string[];
}

interface Spelling {
	text: string;
	end: number;
}

const countLineBreaks = (text: string): number => text.split("\n").length - 1;

function respellCalls(
	source: string,
	head: RegExp,
	spell: (call: Call) => Spelling | null,
): string {
	let out = "";
	let from = 0;
	const spans = inertSpans(source);
	for (const m of source.matchAll(head)) {
		if (m.index < from || isProse(source, spans, m.index)) continue;
		const open = m.index + m[0].length - 1;
		const end = closeOf(source, open);
		if (end === -1) continue;
		const args = topLevelArgs(source.slice(open + 1, end - 1));
		const made = spell({ at: m.index, end, args });
		if (made === null) continue;
		const lost =
			countLineBreaks(source.slice(m.index, made.end)) -
			countLineBreaks(made.text);
		out += source.slice(from, m.index) + "\n".repeat(lost) + made.text;
		from = made.end;
	}
	return out + source.slice(from);
}

function decodePercent(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

function joinArgsOf(ref: string): string | null {
	if (HAS_SCHEME_OR_ROOT.test(ref)) return null;
	const literal = PLAIN_LITERAL.exec(ref)?.[2];
	if (literal !== undefined) {
		const file = decodePercent(literal.split(/[?#]/)[0] ?? "");
		return file === "" ? null : JSON.stringify(file);
	}
	const head = TEMPLATE_HEAD.exec(ref)?.[1] ?? "";
	const dir = head.slice(0, Math.max(0, head.lastIndexOf("/")));
	if (!/[^./]/.test(dir)) return ref;
	const tail = ref.slice(1 + dir.length + 1);
	return `${JSON.stringify(dir)}, \`${tail}`;
}

const ownFileNames = (source: string): Set<string> =>
	new Set(
		[...source.matchAll(DECLARED)]
			.filter((m) => OWN_FILE.test(source.slice(m.index + m[0].length)))
			.flatMap((m) => m[1] ?? []),
	);

export function spellUrlPaths(source: string): string {
	if (!source.includes(BASE)) return source;
	const held = new Set<string>();
	const ownFiles = ownFileNames(source);
	const withDirs = respellCalls(source, DIRNAME_CALL, ({ end, args }) => {
		const [file = ""] = args;
		const isOwn =
			ownFiles.has(file) || OWN_FILE.exec(file)?.[0].length === file.length;
		return file !== "" && isOwn ? { text: DIR, end } : null;
	});
	const withJoins = respellCalls(withDirs, URL_CALL, ({ at, end, args }) => {
		const [ref, base, ...rest] = args;
		if (ref === undefined || base !== BASE || rest.length > 0) return null;
		const joined = joinArgsOf(ref);
		if (joined === null) return null;
		const name = HELD_NAME.exec(withDirs.slice(0, at))?.[1];
		if (name !== undefined) held.add(name);
		const tail = PATH_OF_URL.exec(withDirs.slice(end))?.[0] ?? "";
		return { text: `path.join(${DIR}, ${joined})`, end: end + tail.length };
	});
	const withPaths = respellCalls(withJoins, TO_PATH_CALL, ({ end, args }) => {
		const [arg] = args;
		return arg === undefined || arg === BASE ? null : { text: arg, end };
	});
	if (held.size === 0) return withPaths;
	const spans = inertSpans(withPaths);
	const names = [...held].map(escapeRe).join("|");
	return withPaths.replace(
		new RegExp(`(?<![\\w$.])(${names})\\.(?:pathname|href)(?![\\w$])`, "g"),
		(all: string, name: string, at: number) =>
			isProse(withPaths, spans, at) ? all : name,
	);
}
