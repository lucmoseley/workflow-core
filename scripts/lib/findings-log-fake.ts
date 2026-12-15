import { inWindow, type LogEvent, type Store } from "./findings-log.mts";

export function memoryFindingsStore(seed: LogEvent[] = []) {
	const events = [...seed];
	const store: Store = {
		read: (now) => events.filter((e) => inWindow(e, now)),
		transact: (now, fn) =>
			fn(
				store.read(now),
				(e) => {
					events.push(e);
				},
				true,
			),
	};
	return { store, events };
}
