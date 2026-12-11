export const AS_ROOT =
	typeof process.geteuid === "function" && process.geteuid() === 0;
