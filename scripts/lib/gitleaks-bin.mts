export const gitleaksBin = (env: NodeJS.ProcessEnv = process.env): string =>
	env.WFC_GITLEAKS || "gitleaks";
