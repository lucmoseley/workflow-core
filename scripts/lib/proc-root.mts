export const REAL_PROC = "/proc";

export const procRoot = (): string => process.env.WFC_PROC || REAL_PROC;

export const meminfoPath = (): string =>
	process.env.WFC_MEMINFO || `${REAL_PROC}/meminfo`;
