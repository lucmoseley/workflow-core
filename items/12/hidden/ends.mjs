export default async function* ends(source) {
	for await (const { type, data } of source) {
		if (type !== "test:pass" && type !== "test:fail") continue;
		const fault = data.details?.error;
		const why = fault?.cause?.message ?? fault?.message ?? "";
		yield `${JSON.stringify([data.name, type === "test:pass", String(why).slice(0, 400)])}\n`;
	}
}
