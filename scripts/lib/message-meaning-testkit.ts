const NO = { yes: false, quote: "" };

export const buildFound = (quote: string) => ({ yes: true, quote });

export const buildMeaningPlan = (found: object = {}) => ({
	reading: {
		secret: NO,
		approval: [],
		whoActs: [],
		stepsElsewhere: NO,
		...found,
	},
});
