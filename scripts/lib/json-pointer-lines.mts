import { orFallback } from "./caught.js";
import { entryAt } from "./list-entry.mts";

export interface LineRange {
	from: number;
	to: number;
}

const TOKEN = /"(?:[^"\\]|\\.)*"|[[\]{},:]|[^\s[\]{},:"]+/g;

interface Token {
	text: string;
	line: number;
}

function readTokens(text: string): Token[] {
	const out: Token[] = [];
	let line = 1;
	let at = 0;
	for (const m of text.matchAll(TOKEN)) {
		line += text.slice(at, m.index).split("\n").length - 1;
		at = m.index;
		out.push({ text: m[0], line });
	}
	return out;
}

export const splitPointer = (pointer: string) =>
	pointer
		.split("/")
		.slice(1)
		.map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));

class Walk {
	found: LineRange | null = null;
	private at = 0;
	private readonly tokens: readonly Token[];

	constructor(tokens: readonly Token[]) {
		this.tokens = tokens;
	}

	private next(): Token {
		return entryAt(this.tokens, this.at++, "JSON token");
	}

	private peek(): string | undefined {
		return this.tokens[this.at]?.text;
	}

	value(rest: readonly string[] | null, from: number): void {
		const open = this.next();
		if (open.text === "{" || open.text === "[")
			this.members(open.text === "{", rest);
		const to = entryAt(this.tokens, this.at - 1, "JSON token").line;
		if (rest?.length === 0) this.found = { from, to };
	}

	private members(isObject: boolean, rest: readonly string[] | null): void {
		for (let i = 0; this.peek() !== "}" && this.peek() !== "]"; i++) {
			const line = entryAt(this.tokens, this.at, "JSON token").line;
			let key = String(i);
			if (isObject) {
				const name: unknown = JSON.parse(this.next().text);
				key = String(name);
				this.next();
			}
			this.value(rest?.[0] === key ? rest.slice(1) : null, line);
			if (this.peek() === ",") this.next();
		}
		this.next();
	}
}

export function pointerLines(text: string, pointer: string): LineRange | null {
	return orFallback(() => {
		JSON.parse(text);
		const walk = new Walk(readTokens(text));
		walk.value(splitPointer(pointer), 1);
		return walk.found;
	}, null);
}
