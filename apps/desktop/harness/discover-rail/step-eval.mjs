// Evaluate args[0] in the page.
export default async (page, { args }) => page.evaluate(args[0]);
