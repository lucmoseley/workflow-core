export function escapeTableCell(s: string): string {
	return s.replace(/[\\|]/g, "\\$&");
}

export function tableRowCells(line: string): string[] {
	const cells: string[] = [];
	let cell = "";
	let endsOnPipe = false;
	const row = line.trim();
	for (let i = 0; i < row.length; i++) {
		const ch = row.charAt(i);
		const next = row.charAt(i + 1);
		endsOnPipe = false;
		// A cell holds a literal pipe as `\|` (GFM tables: https://github.github.com/gfm/#tables-extension-).
		if (ch === "\\" && (next === "|" || next === "\\")) {
			cell += next;
			i++;
		} else if (ch === "|") {
			cells.push(cell);
			cell = "";
			endsOnPipe = true;
		} else cell += ch;
	}
	if (!endsOnPipe) cells.push(cell);
	if (row.startsWith("|")) cells.shift();
	return cells.map((c) => c.trim());
}
