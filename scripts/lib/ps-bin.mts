export const psBin = (env: NodeJS.ProcessEnv = process.env): string =>
	env.WFC_PS || "ps";
