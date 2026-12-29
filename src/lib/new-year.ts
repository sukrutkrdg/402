/** The New Year look (snow, tree, reindeer) turns itself off at the end of 3 January 2027, Istanbul time. */
export const NEW_YEAR_ENDS_AT = Date.parse("2027-01-04T00:00:00+03:00");

export const isNewYearSeason = (now: number) => now < NEW_YEAR_ENDS_AT;
