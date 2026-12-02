import registry from "./in-process-esm-registry.js";

let calls = 0;

export const make = (): object => registry.make();

export const count = () => {
	calls += 1;
	return calls;
};
