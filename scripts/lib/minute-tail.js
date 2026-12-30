const { parseJsonlRow } = require("./jsonl.js");
const { JsonlTail } = require("./jsonl-tail.mts");
const { writeFd } = require("./write-fd.js");

class MinuteTail {
	/**
	 * @param {string} file
	 * @param {(row: Record<string, unknown>) => boolean} counts
	 */
	constructor(file, counts) {
		this.file = file;
		this.counts = counts;
		this.count = 0;
		this.fresh = false;
		/** @type {Record<string, unknown>|null} */
		this.last = null;
		this.tail = new JsonlTail(file, {
			take: (line) => this.take(line),
			reset: () => {
				this.count = 0;
			},
		});
	}

	advance() {
		this.fresh = false;
		try {
			this.tail.advance();
		} catch (err) {
			const { code, syscall } = /** @type {NodeJS.ErrnoException} */ (err);
			if (syscall !== "open") throw err;
			if (code !== "ENOENT") writeFd(2, `${this.file}: ${String(err)}\n`);
		}
		return this.fresh;
	}

	/** @param {string} line */
	take(line) {
		const row = parseJsonlRow(line);
		if (!row) return;
		this.fresh = true;
		this.last = row;
		if (this.counts(row)) this.count += 1;
	}
}

module.exports = { MinuteTail };
