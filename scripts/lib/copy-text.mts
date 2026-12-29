// workflow-core#8570
export const copyText = (piece: string): string =>
	Buffer.from(piece, "utf16le").toString("utf16le");
