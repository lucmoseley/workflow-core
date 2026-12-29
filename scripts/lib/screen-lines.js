const ESC = String.fromCharCode(27);
const TOKEN = new RegExp(
	String.raw`${ESC}\[([0-9;?]*)([@-~])|${ESC}P[\s\S]*?${ESC}\\|${ESC}[\s\S]?|([\s\S])`,
	"gu",
);

/**
 * @param {number} height
 */
function createScreen(height) {
	/** @type {string[][]} */
	const rows = Array.from({ length: height }, () => []);
	let row = 0;
	let col = 0;
	return {
		/** @param {string} ch */
		put(ch) {
			const line = rows[row];
			if (line) {
				while (line.length < col) line.push(" ");
				line[col] = ch;
			}
			col++;
		},
		/** @param {string} params */
		move(params) {
			const [r = 1, c = 1] = params.split(";").map((n) => Number(n) || 1);
			row = r - 1;
			col = c - 1;
		},
		/** @param {boolean} below */
		erase(below) {
			rows[row]?.splice(col);
			if (below) for (let r = row + 1; r < height; r++) rows[r] = [];
		},
		lines: () => rows.map((line) => line.join("").trimEnd()),
	};
}

/**
 * @param {string} frame
 * @param {number} height
 * @returns {string[]}
 */
function buildScreenLines(frame, height) {
	const screen = createScreen(height);
	for (const [, params = "", final, printed] of frame.matchAll(TOKEN)) {
		if (printed !== undefined) screen.put(printed);
		else if (final === "H") screen.move(params);
		else if (final === "K" || final === "J") screen.erase(final === "J");
	}
	const lines = screen.lines();
	while (lines.at(-1) === "") lines.pop();
	return lines;
}

module.exports = { buildScreenLines };
