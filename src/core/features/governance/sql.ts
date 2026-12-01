/** Use with queries that join the page's current container as c and workspace as w. */
export const confidentialPublicLinksBlockedSql = "(c.classification='confidential' AND c.confidential_public_links=0)";
export const confidentialAiBlockedSql = "(c.classification='confidential' AND c.confidential_ai=0)";
export const publicLinksAllowedSql = `(c.public_link_access='allowed' AND w.public_link_access='allowed' AND NOT ${confidentialPublicLinksBlockedSql})`;
