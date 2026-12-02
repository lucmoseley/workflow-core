const held: number[][] = [];

// guess, #6277: 2 ** 22 small integers is about 32 MB of heap
export const makeBallast = (): number[] =>
	Array.from({ length: 2 ** 22 }, (_, i) => i);

export const hold = (): number => held.push(makeBallast());
