const held: number[][] = [];

// guess, #6277
const BALLAST_LENGTH = 2 ** 22;

export const makeBallast = (): number[] =>
	new Array<number>(BALLAST_LENGTH).fill(0);

export const hold = (): number => held.push(makeBallast());
