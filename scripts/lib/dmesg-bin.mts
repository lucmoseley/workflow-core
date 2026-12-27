export const dmesgBin = (env: NodeJS.ProcessEnv = process.env): string =>
	env.WFC_DMESG || "dmesg";
