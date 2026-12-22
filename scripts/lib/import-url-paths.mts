import {
	closeOf,
	inertSpans,
	isTemplateText,
	spanAt,
	topLevelArgs,
} from "./js-lex.js";
import { escapeRe } from "./regex-group.mts";

const BASE = "import.meta.url";
const DIR = "import.meta.dirname";

const OWN_DIR_CALL =
	/(?<![\w$.])(?:path\.)?dirname\((?=\s*(?:url\.)?fileURLToPath\(\s*import\.meta\.url\s*,?\s*\)\s*,?\s*\))/g;
const URL_CALL = /(?<![\w$.])new\s+URL\(/g;
const TO_PATH_CALL = /(?<![\w$.])(?:url\.)?fileURLToPath\(/g;

const PATH_OF_URL = /^\s*\.\s*(?:pathname|href)(?![\w$])/;

const HELD_NAME =
	/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*$/;

const HAS_SCHEME_OR_ROOT = /^["'`](?:[a-z][a-z0-9+.-]*:|[/\\])/i;

const PLAIN_LITERAL = /^(["'`])([^"'`$\\\n]*)\1$/;

const TEMPLATE_UNDER_NAMED_DIR =
	/^`([^`$\\]*[^`$\\./][^`$\\]*)\/([^`$\\/]*\$\{[\s\S]*)$/;

interface Call {
	at: number;
	end: number;
	args: string[];
}

interface Spelling {
	text: string;
	end: number;
}

function isCodeAt(source: string, i: number): boolean {
	const spans = inertSpans(source);
	const span = spanAt(spans, i);
	if (span === undefined) return true;
	return source[span[0]] === "`" && !isTemplateText(source, spans, i);
}

const countLineBreaks = (text: string): number => text.split("\n").length - 1;

function respellCalls(
	source: string,
	head: RegExp,
	spell: (call: Call) => Spelling | null,
): string {
	let out = "";
	let from = 0;
	for (const m of source.matchAll(head)) {
		if (m.index < from || !isCodeAt(source, m.index)) continue;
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
		const file = decodePercent(literal.replace(/[?#].*$/, ""));
		return file === "" ? null : JSON.stringify(file);
	}
	const [, dir, tail] = TEMPLATE_UNDER_NAMED_DIR.exec(ref) ?? [];
	return dir === undefined || tail === undefined
		? ref
		: `${JSON.stringify(dir)}, \`${tail}`;
}

export function spellUrlPaths(source: string): string {
	if (!source.includes(BASE)) return source;
	const held = new Set<string>();
	const dirs = respellCalls(source, OWN_DIR_CALL, ({ end }) => ({
		text: DIR,
		end,
	}));
	const joins = respellCalls(dirs, URL_CALL, ({ at, end, args }) => {
		const [ref, base, ...rest] = args;
		if (ref === undefined || base !== BASE || rest.length > 0) return null;
		const joined = joinArgsOf(ref);
		if (joined === null) return null;
		const name = HELD_NAME.exec(dirs.slice(0, at))?.[1];
		if (name !== undefined) held.add(name);
		const tail = PATH_OF_URL.exec(dirs.slice(end))?.[0] ?? "";
		return { text: `path.join(${DIR}, ${joined})`, end: end + tail.length };
	});
	const paths = respellCalls(joins, TO_PATH_CALL, ({ end, args }) => {
		const [arg] = args;
		return arg === undefined || arg === BASE ? null : { text: arg, end };
	});
	if (held.size === 0) return paths;
	const names = [...held].map(escapeRe).join("|");
	return paths.replace(
		new RegExp(`(?<![\\w$.])(${names})\\.(?:pathname|href)(?![\\w$])`, "g"),
		"$1",
	);
}
