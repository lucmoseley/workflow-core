import { entryAt } from "./list-entry.mts";

const BLOCK_INDICATORS = new Set([">", "|", ">-", "|-"]);

type Frontmatter =
	| { state: "closed"; text: string; body: string }
	| { state: "unclosed"; body: string }
	| { state: "none"; body: string };

const isFence = (line: string): boolean => line.trimEnd() === "---";

export function splitFrontmatter(source: string): Frontmatter {
	const unmarked = source.replace(/^\uFEFF/, "");
	const lines = unmarked.split(/\r?\n/);
	if (!isFence(entryAt(lines, 0, "the first line")))
		return { state: "none", body: unmarked };
	const end = lines.findIndex((line, i) => i > 0 && isFence(line));
	if (end === -1) return { state: "unclosed", body: unmarked };
	return {
		state: "closed",
		text: lines.slice(1, end).join("\n"),
		body: lines.slice(end + 1).join("\n"),
	};
}

const isBlankOrComment = (rest: string): boolean =>
	rest === "" || rest.startsWith("#");

function stripComment(plain: string): string {
	if (plain.startsWith("#")) return "";
	const at = plain.search(/[ \t]#/);
	return at === -1 ? plain : plain.slice(0, at).trimEnd();
}

function parseScalar(raw: string): string {
	const quote = raw[0];
	if (quote !== '"' && quote !== "'") return stripComment(raw);
	const close = raw.indexOf(quote, 1);
	if (close === -1 || !isBlankOrComment(raw.slice(close + 1).trim()))
		return raw;
	return raw.slice(1, close);
}

export function frontmatterValue(source: string, key: string): string | null {
	const fm = splitFrontmatter(source);
	if (fm.state !== "closed") return null;
	const lines = fm.text.split("\n");
	const at = lines.findIndex(
		(l) => l.startsWith(`${key}:`) && /^(\s|$)/.test(l.slice(key.length + 1)),
	);
	const line = lines[at];
	if (line === undefined) return null;
	const raw = line.slice(key.length + 1).trim();
	if (!BLOCK_INDICATORS.has(raw)) return parseScalar(raw);
	const folded = [];
	for (const l of lines.slice(at + 1)) {
		if (/^\S/.test(l)) break;
		folded.push(l.trim());
	}
	return folded.join(" ").trim();
}
