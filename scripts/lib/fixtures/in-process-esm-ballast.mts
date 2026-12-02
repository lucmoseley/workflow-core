const held: number[][] = [];

// guess, #6277
const BALLAST_LENGTH = 2 ** 22;

export const makeBallast = (): number[] =>
	Array.from({ length: BALLAST_LENGTH }, (_, i) => i);

export const hold = (): number => held.push(makeBallast());
