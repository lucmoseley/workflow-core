export const present = <T>(value: T | null): T => {
	if (value === null) throw new Error("read null where a value was expected");
	return value;
};
