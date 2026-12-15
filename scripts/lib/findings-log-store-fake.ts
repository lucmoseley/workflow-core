import {
	inWindow,
	type LogEvent,
	type LogPorts,
	type Store,
} from "./findings-log.mts";

export const buildPassedVet: LogPorts["vet"] = (d) => ({
	refusal: null,
	body: d.body,
});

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
