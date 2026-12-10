interface EnvNumberOpts {
	allowZero?: boolean;
	integer?: boolean;
	below?: number;
	env?: Record<string, string | undefined>;
}

export function envNumber(
	name: string,
	fallback: number,
	{
		allowZero = false,
		integer = false,
		below,
		env = process.env,
	}: EnvNumberOpts = {},
): number {
	const raw = env[name]?.trim();
	// #7386
	if (!raw || !/^[+-]?(\d+|\d*\.\d+)$/.test(raw)) return fallback;
	const n = Number(raw);
	const fits =
		Number.isFinite(n) &&
		(allowZero ? n >= 0 : n > 0) &&
		(!integer || Number.isInteger(n)) &&
		(below === undefined || n < below);
	return fits ? n : fallback;
}
