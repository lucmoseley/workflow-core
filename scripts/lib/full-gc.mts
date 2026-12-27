import v8 from "node:v8";
import vm from "node:vm";

let collect: (() => void) | null = null;

export function fullGc(): void {
	if (!collect) {
		v8.setFlagsFromString("--expose-gc");
		const found: unknown = vm.runInNewContext("gc");
		if (typeof found !== "function")
			throw new Error("fullGc: --expose-gc gave no gc function.");
		collect = () => found();
	}
	collect();
}
