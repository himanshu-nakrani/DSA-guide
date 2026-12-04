import "server-only";

import { ArticleStatus, ProblemStatus } from "@/generated/prisma";

/**
 * The only problem state that may be exposed or mutated through learner-facing
 * routes. Keeping this predicate in one place prevents public query paths from
 * drifting apart when new problem surfaces are added.
 */
export const PUBLIC_PROBLEM_STATUS = ProblemStatus.PUBLISHED;

export function publicProblemWhere(slug?: string) {
  return {
    status: PUBLIC_PROBLEM_STATUS,
    ...(slug ? { slug } : {}),
  };
}

/** Article counterpart of `PUBLIC_PROBLEM_STATUS`. */
export const PUBLIC_ARTICLE_STATUS = ArticleStatus.PUBLISHED;

export function publicArticleWhere(slug?: string) {
  return {
    status: PUBLIC_ARTICLE_STATUS,
    ...(slug ? { slug } : {}),
  };
}
