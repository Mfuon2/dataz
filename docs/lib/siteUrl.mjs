// Use the local preview origin until a dataz documentation domain is configured.
export const SITE_URL = new URL(process.env.DATAZ_DOCS_URL || "http://localhost:3000").origin;
