export const AS_ROOT =
	typeof process.getuid === "function" && process.getuid() === 0;
