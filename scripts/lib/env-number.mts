interface EnvNumberOpts {
	allowZero?: boolean;
	integer?: boolean;
	below?: number;
	env?: Record<string, string | undefined>;
}

// workflow-core#7567
const DECIMAL = /^(0|[1-9]\d*)(\.\d+)?$/;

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
	if (!raw || !DECIMAL.test(raw)) return fallback;
	const n = Number(raw);
	const fits =
		Number.isFinite(n) &&
		(allowZero ? n >= 0 : n > 0) &&
		(!integer || !raw.includes(".")) &&
		(below === undefined || n < below);
	return fits ? n : fallback;
}
