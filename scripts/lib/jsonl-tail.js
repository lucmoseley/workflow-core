const fs = require("node:fs");

// guess, #5472
const READ_BYTES = 1 << 20;
const NEWLINE = 10;

class JsonlTail {
	/**
	 * @param {string} file
	 * @param {{ take: (line: string) => void, reset: () => void }} into
	 */
	constructor(file, { take, reset }) {
		this.file = file;
		this.take = take;
		this.reset = reset;
		this.ino = -1;
		this.offset = 0;
		this.rest = Buffer.alloc(0);
	}

	advance() {
		const fd = fs.openSync(this.file, "r");
		try {
			const { ino, size } = fs.fstatSync(fd);
			if (ino !== this.ino || size < this.offset) this.restart(ino);
			this.readTo(fd, size);
		} finally {
			fs.closeSync(fd);
		}
	}

	/** @param {number} ino */
	restart(ino) {
		this.ino = ino;
		this.offset = 0;
		this.rest = Buffer.alloc(0);
		this.reset();
	}

	/**
	 * @param {number} fd
	 * @param {number} size
	 */
	readTo(fd, size) {
		if (this.offset >= size) return;
		const buf = Buffer.alloc(Math.min(READ_BYTES, size - this.offset));
		while (this.offset < size) {
			const got = fs.readSync(fd, buf, 0, buf.length, this.offset);
			if (got <= 0) break;
			this.offset += got;
			const bytes = Buffer.concat([this.rest, buf.subarray(0, got)]);
			const cut = bytes.lastIndexOf(NEWLINE) + 1;
			this.rest = Buffer.from(bytes.subarray(cut));
			const lines = bytes.toString("utf8", 0, cut).split("\n");
			lines.pop();
			for (const line of lines) this.take(line);
		}
	}

	unended() {
		return this.rest.toString("utf8");
	}
}

module.exports = { JsonlTail };
