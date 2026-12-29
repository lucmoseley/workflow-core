import fs from "node:fs";

// guess, workflow-core#5472
const READ_BYTES = 1 << 20;
const NEWLINE = 10;

interface Into {
	take: (line: string) => void;
	reset: () => void;
}

export class JsonlTail {
	readonly file: string;
	private readonly into: Into;
	private ino = -1;
	private offset = 0;
	private rest = Buffer.alloc(0);

	constructor(file: string, into: Into) {
		this.file = file;
		this.into = into;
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

	unendedLine() {
		return this.rest.toString("utf8");
	}

	private restart(ino: number) {
		this.ino = ino;
		this.offset = 0;
		this.rest = Buffer.alloc(0);
		this.into.reset();
	}

	private readTo(fd: number, size: number) {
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
			for (const line of lines) this.into.take(line);
		}
	}
}
