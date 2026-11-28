const ANSI_C_ESCAPE =
	/\\(x\{[\dA-Fa-f]*\}?|x[\dA-Fa-f]{1,2}|u[\dA-Fa-f]{1,4}|U[\dA-Fa-f]{1,8}|[0-7]{1,3}|c\\\\|c.|.)/gs;
const ANSI_C_LETTERS = new Map(
	Object.entries({
		a: "\x07",
		b: "\b",
		e: "\x1b",
		E: "\x1b",
		f: "\f",
		n: "\n",
		r: "\r",
		t: "\t",
		v: "\v",
		"\\": "\\",
		"'": "'",
		'"': '"',
		"?": "?",
	}),
);

/** @param {string} body */
function decodeAnsiC(body) {
	const bytes = Buffer.from(body)
		.toString("latin1")
		.replace(ANSI_C_ESCAPE, decodeAnsiCEscape);
	const nul = bytes.indexOf("\0");
	return Buffer.from(
		nul < 0 ? bytes : bytes.slice(0, nul),
		"latin1",
	).toString();
}

/** @param {string} _ @param {string} esc */
function decodeAnsiCEscape(_, esc) {
	if (/^x./s.test(esc)) {
		const digits = esc.replace(/[^\dA-Fa-f]/g, "");
		return String.fromCharCode(Number.parseInt(digits.slice(-2) || "0", 16));
	}
	if (/^[uU]./s.test(esc)) return encodeUtf8(Number.parseInt(esc.slice(1), 16));
	if (/^[0-7]/.test(esc))
		return String.fromCharCode(Number.parseInt(esc, 8) & 255);
	if (/^c./s.test(esc))
		return esc[1] === "?"
			? "\x7f"
			: String.fromCharCode(esc.charCodeAt(1) & 31);
	return ANSI_C_LETTERS.get(esc) ?? `\\${esc}`;
}

/** @param {number} codePoint */
function encodeUtf8(codePoint) {
	if (codePoint > 0x7f_ff_ff_ff) return "";
	if (codePoint < 0x80) return String.fromCharCode(codePoint);
	let bytes = "";
	let rest = codePoint;
	let leadMax = 0x3f;
	let lead = 0x80;
	while (rest > leadMax) {
		bytes = String.fromCharCode(0x80 | (rest & 0x3f)) + bytes;
		rest >>= 6;
		leadMax >>= 1;
		lead = (lead >> 1) | 0x80;
	}
	return String.fromCharCode(lead | rest) + bytes;
}

module.exports = { decodeAnsiC };
