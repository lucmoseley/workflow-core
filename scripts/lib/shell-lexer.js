const { QUOTED, SENTINEL_BYTE, MARK_BYTES } = require("./shell-words.js");
const { endRun } = require("./trim-run.mts");

const SPACE = " \t\n\v\f\r";

const MARK_RE = new RegExp(`[${MARK_BYTES}]`, "g");

/** @param {string} s */
const isWordStart = (s) => s === "" || `${SPACE};&|()`.includes(s.slice(-1));

/** @param {string} text @param {string} chars @param {number} from */
function indexOfAny(text, chars, from) {
	for (let j = from; j < text.length; j++)
		if (chars.includes(text.charAt(j))) return j;
	return -1;
}

/** @param {string} text @param {number} from */
function backtickEnd(text, from) {
	for (let j = from; j < text.length; j++) {
		const c = text.charAt(j);
		if (c === "`") return j + 1;
		if (c === "\\") j++;
	}
	return -1;
}

/** @param {string} text @param {number} j */
function pastQuoting(text, j) {
	const c = text.charAt(j);
	if (c === "\\") return j + 2;
	if (c === "'") return Lexer.frameEnd(text, j + 1, "S");
	if (c === '"') return Lexer.frameEnd(text, j + 1, "D");
	if (c === "`") return backtickEnd(text, j + 1);
	if (text.startsWith("$(", j)) return Lexer.substitutionEnd(text, j + 2);
	if (text.startsWith("${", j)) return parameterEnd(text, j + 1);
	return j + 1;
}

/** @param {string} text @param {number} open */
function parameterEnd(text, open) {
	let j = open + 1;
	while (j >= 0 && j < text.length) {
		if (text.charAt(j) === "}") return j + 1;
		j = pastQuoting(text, j);
	}
	return -1;
}

const SPAN_FORCING = new RegExp(`[${SPACE};&|<>()\`${MARK_BYTES}]`);

/**
 * @typedef {object} LexState
 * @property {string} frames
 * @property {string} out
 * @property {string} span
 * @property {string} quote
 * @property {string} prefix
 * @property {boolean} escaped
 * @property {boolean} inComment
 * @property {string} heredocLine
 * @property {{ from: LexState, text: string } | null} arith
 * @property {number[]} depth
 * @property {string[]} term
 * @property {string[]} dash
 */

class Lexer {
	/** @param {string[]} spans */
	constructor(spans) {
		this.spans = spans;
		this.opens = 0;
	}

	frames = "";
	out = "";
	span = "";
	quote = "";
	prefix = "";
	escaped = false;
	inComment = false;
	heredocLine = "";
	/** @type {{ from: LexState, text: string } | null} */
	arith = null;
	/** @type {number[]} */
	depth = [];
	/** @type {string[]} */
	term = [];
	/** @type {string[]} */
	dash = [];

	reset() {
		this.load(new Lexer(this.spans).save());
	}

	/** @returns {LexState} */
	save() {
		const {
			frames,
			out,
			span,
			quote,
			prefix,
			escaped,
			inComment,
			heredocLine,
			arith,
		} = this;
		return {
			frames,
			out,
			span,
			quote,
			prefix,
			escaped,
			inComment,
			heredocLine,
			arith,
			depth: [...this.depth],
			term: [...this.term],
			dash: [...this.dash],
		};
	}

	/** @param {LexState} saved */
	load(saved) {
		Object.assign(this, {
			...saved,
			depth: [...saved.depth],
			term: [...saved.term],
			dash: [...saved.dash],
		});
	}

	/**
	 * @param {string} frame
	 * @param {string} [term]
	 * @param {string} [dash]
	 */
	push(frame, term = "", dash = "") {
		const n = this.frames.length;
		this.frames += frame;
		this.depth[n] = 1;
		this.term[n] = term;
		this.dash[n] = dash;
	}

	/** @param {string} p */
	single(p) {
		const dollars = endRun(p, "$").length;
		this.push(dollars % 2 ? "E" : "S");
	}

	/** @param {string} recorded */
	recordSpan(recorded) {
		this.spans.push(recorded);
		return `${QUOTED}${this.spans.length - 1}${SENTINEL_BYTE}`;
	}

	/** @param {string} c */
	pop(c) {
		this.frames = this.frames.slice(0, -1);
		if (this.frames) {
			this.span += c;
			return;
		}
		this.out += this.recordSpan(this.quote + this.span);
		this.span = "";
	}

	/** @param {string} text */
	lex(text) {
		if (this.arith)
			this.arith = { ...this.arith, text: this.arith.text + text };
		let i = 0;
		while (i >= 0 && i < text.length) i = this.lexStep(text, i);
	}

	/** @param {string} text @param {number} i */
	lexStep(text, i) {
		if (this.escaped) return this.lexEscaped(text, i);
		const f = this.frames.slice(-1);
		const n = this.frames.length - 1;
		switch (f) {
			case "":
				return this.lexTop(text, i);
			case "S":
				return this.lexSingle(text, i);
			case "E":
			case "D":
				return this.lexQuoted(text, i, f);
			case "A":
			case "C":
				return this.lexSubst(text, i, n);
			default:
				return this.lexHeredoc(text, i, n);
		}
	}

	/** @param {string} text @param {number} i */
	lexEscaped(text, i) {
		this.escaped = false;
		const c = text.charAt(i);
		if (this.frames) this.span += c;
		else if (MARK_BYTES.includes(c)) this.out += this.recordSpan(`\\${c}`);
		else if (c !== "\n") this.out += `\\${c}`;
		return i + 1;
	}

	/** @param {string} text @param {number} from */
	lexTop(text, from) {
		let i = from;
		if (this.inComment) {
			const nl = text.indexOf("\n", i);
			if (nl < 0) return -1;
			i = nl;
			this.inComment = false;
		}
		const j = indexOfAny(text, `'"\\#({${MARK_BYTES}`, i);
		if (j < 0) {
			this.out += text.slice(i);
			return -1;
		}
		const p = text.slice(i, j);
		const c = text.charAt(j);
		this.out += p;
		if (c === "#") {
			if (isWordStart(this.out)) this.inComment = true;
			else this.out += "#";
		} else if (c === "\\") this.escaped = true;
		else if (c === "(") return this.lexParen(text, j);
		else if (c === "{") return this.lexBrace(text, j);
		else if (MARK_BYTES.includes(c)) this.out += this.recordSpan(c);
		else this.openQuote(c, p);
		return j + 1;
	}

	isDollarOpen() {
		const dollars = endRun(this.out, "$").length;
		const escaped = endRun(this.out.slice(0, -dollars), "\\").length % 2;
		return dollars > 0 && (dollars - escaped) % 2 === 1;
	}

	/** @param {string} text @param {number} j */
	lexBrace(text, j) {
		const end = this.isDollarOpen() ? parameterEnd(text, j) : -1;
		const body = end < 0 ? "" : text.slice(j, end);
		if (!SPAN_FORCING.test(body)) {
			this.out += "{";
			return j + 1;
		}
		this.out = this.out.slice(0, -1) + this.recordSpan(`$${body}`);
		return end;
	}

	/** @param {string} text @param {number} j */
	lexParen(text, j) {
		const head = this.out.slice(0, -1);
		const dollar = this.isDollarOpen();
		const inner =
			text.charAt(j + 1) === "(" && (dollar || isWordStart(this.out))
				? Lexer.substitutionEnd(text, j + 2)
				: 0;
		const quote = `${dollar ? "$" : ""}((`;
		if (inner < 0)
			return this.openArithmetic(text, j, quote, dollar ? head : this.out);
		if (inner === 0 || text.charAt(inner) !== ")") {
			this.out += "(";
			return j + 1;
		}
		if (dollar) this.out = head;
		this.out += this.recordSpan(`${quote}${text.slice(j + 2, inner + 1)}`);
		return inner + 1;
	}

	/** @param {string} text @param {number} j @param {string} quote @param {string} prefix */
	openArithmetic(text, j, quote, prefix) {
		this.arith = { from: this.save(), text: text.slice(j) };
		this.out = prefix;
		this.prefix = prefix;
		this.quote = quote;
		this.opens++;
		this.push("A");
		this.depth[0] = 2;
		return j + 2;
	}

	relexAsSubshells() {
		const { arith } = this;
		if (!arith) throw new Error("an arithmetic frame holds no opener state");
		this.load(arith.from);
		this.out += "(";
		this.lex(arith.text.slice(1));
		return -1;
	}

	/** @param {string} text @param {number} k @param {number} n */
	closeArithmetic(text, k, n) {
		this.depth[n] = (this.depth[n] ?? 0) - 1;
		if (this.depth[n] > 1) return k;
		if (text.charAt(k) !== ")") return this.relexAsSubshells();
		this.span += ")";
		this.arith = null;
		this.pop(")");
		return k + 1;
	}

	/** @param {string} c @param {string} p */
	openQuote(c, p) {
		this.prefix = this.out;
		this.quote = c;
		this.opens++;
		if (c === '"') this.push("D");
		else this.single(p);
	}

	/** @param {string} text @param {number} i */
	lexSingle(text, i) {
		const j = text.indexOf("'", i);
		if (j < 0) {
			this.span += text.slice(i);
			return -1;
		}
		this.span += text.slice(i, j);
		this.pop("'");
		return j + 1;
	}

	/** @param {string} text @param {number} i @param {string} f */
	lexQuoted(text, i, f) {
		const j = indexOfAny(text, f === "E" ? "'\\" : '"\\$', i);
		if (j < 0) {
			this.span += text.slice(i);
			return -1;
		}
		this.span += text.slice(i, j);
		const c = text.charAt(j);
		const k = j + 1;
		if (c === "\\") {
			this.span += c;
			this.escaped = true;
		} else if (c === "$") {
			this.span += c;
			if (text.charAt(k) === "(") {
				this.span += "(";
				this.push("C");
				return k + 1;
			}
		} else this.pop(c);
		return k;
	}

	/** @param {string} text @param {number} i @param {number} n */
	lexSubst(text, i, n) {
		const j = indexOfAny(text, "()'\"\\<\n", i);
		if (j < 0) {
			this.span += text.slice(i);
			return -1;
		}
		const p = text.slice(i, j);
		const c = text.charAt(j);
		const k = j + 1;
		this.span += p + c;
		switch (c) {
			case "(":
				this.depth[n] = (this.depth[n] ?? 0) + 1;
				break;
			case ")":
				if (this.frames === "A") return this.closeArithmetic(text, k, n);
				this.closeSubst(n);
				break;
			case "\\":
				this.escaped = true;
				break;
			case "'":
				this.single(p);
				break;
			case '"':
				this.push("D");
				break;
			case "<":
				if (this.frames === "A") break;
				return this.lexHeredocOpener(text, k, n);
			default:
				this.openHeredocBody(n);
		}
		return k;
	}

	/** @param {number} n */
	closeSubst(n) {
		this.depth[n] = (this.depth[n] ?? 0) - 1;
		if (this.depth[n] === 0) this.frames = this.frames.slice(0, -1);
	}

	/** @param {string} text @param {number} i @param {number} n */
	lexHeredocOpener(text, i, n) {
		if (text.startsWith("<<", i)) {
			this.span += "<<";
			return i + 2;
		}
		const m =
			/^<(-?)[ \t\n\v\f\r]*\\?(['"]?)([A-Za-z_][A-Za-z0-9_]*)(['"]?)/.exec(
				text.slice(i),
			);
		if (this.term[n] || !m || m[2] !== m[4]) return i;
		this.dash[n] = m[1] ?? "";
		this.term[n] = m[3] ?? "";
		this.span += m[0];
		return i + m[0].length;
	}

	/** @param {number} n */
	openHeredocBody(n) {
		const term = this.term[n];
		if (!term) return;
		this.push("H", term, this.dash[n]);
		this.term[n] = "";
		this.heredocLine = "";
	}

	/** @param {string} text @param {number} i @param {number} n */
	lexHeredoc(text, i, n) {
		const j = text.indexOf("\n", i);
		if (j < 0) {
			this.span += text.slice(i);
			this.heredocLine += text.slice(i);
			return -1;
		}
		const p = text.slice(i, j);
		this.span += `${p}\n`;
		let line = this.heredocLine + p;
		this.heredocLine = "";
		if (this.dash[n]) line = line.replace(/^\t+/, "");
		if (line === this.term[n]) this.frames = this.frames.slice(0, -1);
		return j + 1;
	}

	/** @param {string} text @param {number} from */
	static substitutionEnd(text, from) {
		return Lexer.frameEnd(text, from, "C");
	}

	/** @param {string} text @param {number} from @param {string} frame */
	static frameEnd(text, from, frame) {
		const lx = new Lexer([]);
		lx.push(frame);
		let i = from;
		while (lx.frames && i >= 0 && i < text.length) i = lx.lexStep(text, i);
		return lx.frames ? -1 : i;
	}

	open() {
		if (this.frames) return this.quote;
		return this.escaped ? "\\" : "";
	}

	masked() {
		if (!this.frames) return this.out;
		const tail = this.span.replace(MARK_RE, (c) => this.recordSpan(c));
		return this.prefix + this.quote + tail;
	}
}

module.exports = { Lexer, SPACE, backtickEnd };
