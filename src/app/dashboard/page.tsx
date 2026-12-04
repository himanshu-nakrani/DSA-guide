import { type ComponentType, ViewTransition } from "react";
import Link from "next/link";
import { ArrowRight, BookOpen, Code2, Flame, Target } from "lucide-react";
import { unstable_cache } from "next/cache";
import { ProgressStatus } from "@/generated/prisma";
import { ProblemCard } from "@/components/problems/ProblemCard";
import { Button } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/auth";
import { getBookmarkProblemIds } from "@/lib/lists";
import { ReadProgressSync } from "@/components/progress/ReadProgressSync";
import { ActivityChart } from "@/components/progress/ActivityChart";
import { Breadcrumbs } from "@/components/layout/Breadcrumbs";
import { PageHeader, PageShell } from "@/components/layout/PageShell";
import { progressLabel } from "@/components/problems/problem-ui";
import { prisma } from "@/lib/prisma";
import { publicArticleWhere } from "@/lib/publication";

// The dashboard is largely a read-only summary that does not need to be
// fully dynamic on every request. Tag-based revalidation is intentionally
// not used here (writes from the user flow are infrequent) — a 60s TTL
// keeps the page snappy and bounded, while still picking up progress
// changes within a minute.
export const revalidate = 60;

/**
 * Cached module/topic/article index.
 *
 * This is the same shape that `getSearchIndex` already produces, but scoped
 * to the lightweight summary fields the dashboard actually consumes. It is
 * `unstable_cache`d so multiple signed-in users hitting the page in the
 * 60s revalidation window share the same DB round-trip.
 */
const getModuleIndex = unstable_cache(
  async () => {
    return prisma.module.findMany({
      where: { topics: { some: { articles: { some: { status: "PUBLISHED" } } } } },
      orderBy: { order: "asc" },
      select: {
        id: true,
        name: true,
        topics: {
          orderBy: { order: "asc" },
          select: {
            id: true,
            name: true,
            articles: {
              where: { status: "PUBLISHED" },
              orderBy: [{ level: "asc" }, { order: "asc" }],
              select: { id: true, slug: true, title: true },
            },
          },
        },
      },
    });
  },
  ["dashboard:module-index"],
  { revalidate: 60, tags: ["module-index"] },
);

type DashboardProblem = {
  id: string;
  updatedAt: Date;
  status: ProgressStatus;
  problem: {
    id: string;
    slug: string;
    title: string;
    difficulty: "EASY" | "MEDIUM" | "HARD";
    acceptanceRate: number;
    hints: { id: string }[];
    editorial: { id: string } | null;
    topics: { topic: { name: string; module: { name: string } } }[];
  };
};

type DashboardArticle = {
  id: string;
  readAt: Date;
  article: { id: string; slug: string; title: string; topic: { name: string; module: { name: string } } };
};

export default async function DashboardPage() {
  const user = await getCurrentUser();

  if (!user) {
    return (
      <PageShell width="default">
        <PageHeader
          eyebrow="Dashboard"
          title="Track your learning arc"
          lede="Sign in to sync article completion, problem status, and roadmap progress across devices."
        />

        <section className="surface-card p-8 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <div className="eyebrow mb-2">Progress sync</div>
            <h2 className="font-display text-2xl font-medium">No account connected</h2>
            <p className="mt-2 text-small text-muted-foreground">Create an account to unlock your personal dashboard.</p>
          </div>
          <Button render={<Link href="/auth" />}>
            Sign in or create account
            <ArrowRight className="h-4 w-4" />
          </Button>
        </section>
      </PageShell>
    );
  }

  // Four queries instead of the previous eight. The cached `getModuleIndex`
  // is shared across users; the remaining three are scoped to this user.
  const [modules, bookmarkIds, userProblemProgress, articleProgress] = await Promise.all([
    getModuleIndex(),
    getBookmarkProblemIds(user.id),
    prisma.userProblemProgress.findMany({
      where: { userId: user.id, problem: { status: "PUBLISHED" } },
      orderBy: [{ updatedAt: "desc" }],
      select: {
        id: true,
        updatedAt: true,
        status: true,
        problem: {
          // ⚡ Bolt + audit I-1: Use `select` instead of `include` to avoid
          // fetching large text fields (like `statementMd`, `examplesJson`).
          // We only need the first topic for the breadcrumb, hence `take: 1`.
          select: {
            id: true,
            slug: true,
            title: true,
            difficulty: true,
            acceptanceRate: true,
            hints: { select: { id: true } },
            editorial: { select: { id: true } },
            topics: {
              select: { topic: { select: { name: true, module: { select: { name: true } } } } },
              take: 1,
            },
          },
        },
      },
    }),
    prisma.userArticleProgress.findMany({
      where: { userId: user.id, article: publicArticleWhere() },
      orderBy: { readAt: "desc" },
      select: {
        id: true,
        readAt: true,
        article: {
          select: {
            id: true,
            slug: true,
            title: true,
            topic: { select: { name: true, module: { select: { name: true } } } },
          },
        },
      },
    }),
  ]);

  // The original code ran two extra `findMany`s just to pull `readAt` /
  // `updatedAt` again for the activity chart. With the consolidated fetch
  // above we already have those columns locally, so we derive everything
  // from these two arrays.
  const recentProblems: DashboardProblem[] = userProblemProgress;
  const allProblems = userProblemProgress;
  const recentReads: DashboardArticle[] = articleProgress.slice(0, 6);
  const allArticles = articleProgress;

  // ⚡ Bolt: Single pass explicit iteration prevents redundant Sets and hidden mapped Array allocations
  const readSlugSet = new Set<string>();
  for (const entry of articleProgress) {
    readSlugSet.add(entry.article.slug);
  }
  const readSlugs = Array.from(readSlugSet);


  const displayedStatuses = [
    ProgressStatus.ATTEMPTED,
    ProgressStatus.NEEDS_REVISION,
    ProgressStatus.SOLVED,
    ProgressStatus.MASTERED,
  ] as const;
  type DisplayedStatus = (typeof displayedStatuses)[number];
  const bucketMap: Record<DisplayedStatus, DashboardProblem[]> = {
    [ProgressStatus.ATTEMPTED]: [],
    [ProgressStatus.NEEDS_REVISION]: [],
    [ProgressStatus.SOLVED]: [],
    [ProgressStatus.MASTERED]: [],
  };

  let solvedCount = 0;
  let attemptedCount = 0;
  for (const entry of allProblems) {
    if (entry.status === ProgressStatus.SOLVED || entry.status === ProgressStatus.MASTERED) {
      solvedCount++;
    } else if (entry.status === ProgressStatus.ATTEMPTED || entry.status === ProgressStatus.NEEDS_REVISION) {
      attemptedCount++;
    }
    const bucket = bucketMap[entry.status as DisplayedStatus];
    if (bucket) bucket.push(entry);
  }



  const statusBuckets = displayedStatuses.map((status) => ({
    status,
    items: bucketMap[status],
  }));

  const activityDates: Date[] = [];
  for (const entry of allArticles) activityDates.push(entry.readAt);
  for (const entry of allProblems) activityDates.push(entry.updatedAt);
  const activityDays = buildActivityDays(activityDates);
  const currentStreak = computeCurrentStreak(activityDays.map((day) => day.dateKey));
  // ⚡ Bolt: Consolidate aggregations using a single explicit for...of pass to prevent redundant O(N) traversals and array allocations
  let totalArticles = 0;
  let nextModule: { name: string } | undefined = undefined;
  const moduleCompletion: ModuleCompletion[] = [];
  for (const trackModule of modules) {
    let readCount = 0;
    let total = 0;
    let nextArticle: { id: string; slug: string; title: string; } | null = null;
    let hasUnread = false;

    for (const topic of trackModule.topics) {
      for (const article of topic.articles) {
        total++;
        if (readSlugSet.has(article.slug)) {
          readCount++;
        } else if (!nextArticle) {
          nextArticle = article;
          hasUnread = true;
        }
      }
    }
    totalArticles += total;
    if (hasUnread && !nextModule) {
      nextModule = trackModule;
    }

    const pct = total === 0 ? 0 : Math.round((readCount / total) * 100);
    moduleCompletion.push({
      name: trackModule.name,
      readCount,
      total,
      pct,
      nextArticle,
    });
  }

  const articlePct = totalArticles === 0 ? 0 : Math.round((readSlugs.length / totalArticles) * 100);

  return (
    <PageShell width="wide" className="space-y-10 md:space-y-12">
      <ReadProgressSync slugs={readSlugs} />

      <div>
        <Breadcrumbs items={[{ label: "Home", href: "/" }, { label: "Dashboard" }]} />
        <PageHeader
          eyebrow="Dashboard"
          title={`Welcome back, ${user.name || user.email}`}
          lede="A quick view of what you’ve read, what you’ve solved, and what to tackle next."
        />
      </div>

      <MilestoneNote solvedCount={solvedCount} currentStreak={currentStreak} />

      <section className="surface-card overflow-hidden grid grid-cols-2 xl:grid-cols-4 gap-px bg-border">
        <StatCard icon={BookOpen} label="Articles read" value={`${readSlugs.length}/${totalArticles}`} detail={`${articlePct}% of the curriculum`} />
        <StatCard icon={Code2} label="Problems solved" value={String(solvedCount)} detail={`${attemptedCount} still in progress`} />
        <StatCard icon={Target} label="Next module" value={nextModule?.name ?? "Revision loop"} detail={nextModule ? "Continue where your reading trail stops" : "You’ve completed every current module"} />
        <StatCard icon={Flame} label="Current streak" value={`${currentStreak} day${currentStreak === 1 ? "" : "s"}`} detail="Based on article reads and problem updates" />
      </section>

      <WeekStrip activityDays={activityDays} moduleCompletion={moduleCompletion} />

      <section className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <div className="surface-card p-6 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="eyebrow mb-2">Activity</div>
              <h2 className="font-display text-2xl font-medium">Last 7 days</h2>
            </div>
            <span className="text-xs font-mono uppercase tracking-[0.12em] text-muted-foreground">Reads + progress updates</span>
          </div>
          <div className="rounded-xl border border-rule px-4 py-5">
            <ActivityChart days={activityDays} />
          </div>
        </div>

        <div className="surface-card p-6 space-y-5">
          <div>
            <div className="eyebrow mb-2">Problem states</div>
            <h2 className="font-display text-2xl font-medium">Your current queue</h2>
          </div>
          <div className="space-y-4">
            {statusBuckets.map(({ status, items }) => (
              <Link key={status} href={`/problems?status=${status}`} className="block rounded-xl border border-rule px-4 py-3 hover:border-ink-blue transition-colors">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm font-medium">{progressLabel[status]}</span>
                  <span className="text-xs font-mono uppercase tracking-[0.12em] text-muted-foreground">{items.length}</span>
                </div>
              </Link>
            ))}
          </div>
          <Link href="/problems" className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-blue link-quill">
            Open problem library
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          <Link href="/lists" className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-blue link-quill">
            Open saved lists
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="surface-card p-6 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="eyebrow mb-2">Module completion</div>
              <h2 className="font-display text-2xl font-medium">Where your reading stands</h2>
            </div>
            <Link href="/roadmap" className="link-quill text-sm text-ink-blue inline-flex items-center gap-1.5">
              Open roadmap
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="space-y-4">
            {moduleCompletion.map((module) => (
              <div key={module.name} className="rounded-xl border border-rule px-4 py-3">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="font-medium text-ink">{module.name}</div>
                    <div className="mt-1 text-note font-mono uppercase tracking-[0.1em] text-muted-foreground">
                      {module.readCount}/{module.total} read · {module.pct}%
                    </div>
                  </div>
                  {module.nextArticle ? (
                    <Link href={`/learn/${module.nextArticle.slug}`} className="text-sm text-ink-blue link-quill shrink-0">
                      Continue
                    </Link>
                  ) : (
                    <span className="pill border-rule text-muted-foreground">Complete</span>
                  )}
                </div>
                <div className="mt-3 h-1.5 rounded-full bg-border overflow-hidden">
                  <div className="h-full bg-ink-blue transition-[width]" style={{ width: `${module.pct}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="surface-card p-6 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="eyebrow mb-2">Recent reading</div>
              <h2 className="font-display text-2xl font-medium">Your latest article trail</h2>
            </div>
            <Link href="/learn" className="link-quill text-sm text-ink-blue inline-flex items-center gap-1.5">
              Browse library
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="space-y-3">
            {recentReads.length === 0 ? (
              <p className="text-sm text-muted-foreground">No synced article progress yet. Open an article to start your trail.</p>
            ) : (
              recentReads.map((entry) => (
                <Link
                  key={entry.id}
                  href={`/learn/${entry.article.slug}`}
                  className="block rounded-xl border border-rule px-4 py-3 hover:border-ink-blue transition-colors"
                >
                  <ViewTransition name={`article-title-${entry.article.slug}`}>
                    <div className="font-medium text-ink">{entry.article.title}</div>
                  </ViewTransition>
                  <div className="mt-1 text-note font-mono uppercase tracking-[0.1em] text-muted-foreground">
                    {entry.article.topic.module.name} · {entry.article.topic.name}
                  </div>
                </Link>
              ))
            )}
          </div>
        </div>
      </section>

      <section className="space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="eyebrow mb-2">Practice focus</div>
            <h2 className="font-display text-2xl font-medium">Problems you’ve touched recently</h2>
          </div>
          <Link href="/problems?status=ATTEMPTED" className="link-quill text-sm text-ink-blue inline-flex items-center gap-1.5">
            Filter by status
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {recentProblems.length === 0 ? (
          <div className="surface-card p-8 text-muted-foreground">No synced problem progress yet. Mark a problem as attempted or solved to populate this section.</div>
        ) : (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {recentProblems.slice(0, 8).map((entry) => {
              const primaryTopic = entry.problem.topics[0]?.topic;
              return (
                <ProblemCard
                  key={entry.id}
                  problem={entry.problem}
                  moduleName={primaryTopic?.module.name}
                  topicName={primaryTopic?.name}
                  status={entry.status}
                  bookmarked={bookmarkIds.has(entry.problem.id)}
                  signedIn
                  returnTo="/dashboard"
                />
              );
            })}
          </div>
        )}
      </section>
    </PageShell>
  );
}

/**
 * MilestoneNote — quiet, inline acknowledgment of a milestone (first solve,
 * 7-day streak). Renders nothing when there's nothing to celebrate; no modal,
 * no confetti, just a single line in the flow.
 */
function MilestoneNote({
  solvedCount,
  currentStreak,
}: {
  solvedCount: number;
  currentStreak: number;
}) {
  let message: string | null = null;
  if (solvedCount === 1) {
    message = "First problem solved — the hardest one is behind you.";
  } else if (currentStreak >= 7) {
    message = `${currentStreak}-day streak going strong. Keep the thread running.`;
  }

  if (!message) return null;

  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-ink-blue/25 bg-ink-blue-wash px-4 py-2.5 text-sm text-ink-blue">
      <Flame className="h-4 w-4 shrink-0" strokeWidth={1.6} />
      <span className="font-medium">{message}</span>
    </div>
  );
}

type ModuleCompletion = {
  name: string;
  readCount: number;
  total: number;
  pct: number;
  nextArticle: { id: string; slug: string; title: string } | null;
};

function WeeklyRing({ active, total }: { active: number; total: number }) {
  const size = 64;
  const stroke = 7;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const frac = total === 0 ? 0 : Math.min(1, active / total);
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      width={size}
      height={size}
      className="shrink-0 -rotate-90"
      role="img"
      aria-label={`${active} of ${total} active days this week`}
    >
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth={stroke} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--ink-blue)"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={`${c * frac} ${c}`}
        style={{ transition: "stroke-dasharray 480ms var(--ease-out)" }}
      />
    </svg>
  );
}

function WeekStrip({
  activityDays,
  moduleCompletion,
}: {
  activityDays: { dateKey: string; count: number }[];
  moduleCompletion: ModuleCompletion[];
}) {
  let activeDays = 0;
  for (const d of activityDays) {
    if (d.count > 0) activeDays++;
  }
  const todayActive = (activityDays[activityDays.length - 1]?.count ?? 0) > 0;

  // ⚡ Bolt: Removed .filter().sort()[0] array chaining to find the weakest module. Using single-pass iteration reduces time complexity from O(N log N) to O(N) and prevents intermediate array allocations during component render.
  let weakest: ModuleCompletion | undefined = undefined;
  for (const m of moduleCompletion) {
    if (m.total > 0 && (!weakest || m.pct < weakest.pct)) weakest = m;
  }

  return (
    <section className="grid gap-4 md:grid-cols-2">
      <div className="surface-card p-5 md:p-6 flex items-center gap-5">
        <WeeklyRing active={activeDays} total={7} />
        <div className="min-w-0">
          <div className="eyebrow mb-1.5">This week</div>
          <div className="text-lg font-semibold tracking-tight text-foreground tabular-nums">
            {activeDays}/7 active days
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {todayActive ? "Today counts — keep the streak alive." : "Nothing logged today yet."}
          </p>
        </div>
      </div>
      <div className="surface-card p-5 md:p-6 flex items-center gap-5">
        <div className="min-w-0 flex-1">
          <div className="eyebrow mb-1.5">Weakest area</div>
          {weakest ? (
            <>
              <div className="truncate text-lg font-semibold tracking-tight text-foreground">
                {weakest.name}
                <span className="ml-2 font-mono text-sm font-medium tabular-nums text-muted-foreground">
                  {weakest.pct}%
                </span>
              </div>
              {weakest.nextArticle ? (
                <Link
                  href={`/learn/${weakest.nextArticle.slug}`}
                  className="mt-1 inline-flex items-center gap-1.5 text-sm font-medium text-ink-blue hover:underline"
                >
                  Resume: {weakest.nextArticle.title}
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">
                  Fully read — revisit it from the roadmap to stay sharp.
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">No modules published yet.</p>
          )}
        </div>
      </div>
    </section>
  );
}

function StatCard({  icon: Icon,
  label,
  value,
  detail,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <div className="bg-surface-1 p-5 md:p-6 space-y-3 min-w-0">
      <div className="h-9 w-9 rounded-lg grid place-items-center border border-border text-ink-blue bg-surface-2">
        <Icon className="h-[1.1rem] w-[1.1rem]" />
      </div>
      <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground truncate">{label}</div>
      <div className="font-display text-2xl font-medium text-ink truncate">{value}</div>
      <p className="text-sm text-muted-foreground leading-relaxed line-clamp-2">{detail}</p>
    </div>
  );
}

// `toISOString().slice(0, 10)` reads the date in UTC, but `setHours(0,0,0,0)`
// writes midnight in the server's local time. The two are not the same
// day for any non-zero UTC offset (e.g. UTC+9: local midnight on Jun 15 is
// 15:00 UTC on Jun 14). Using `getFullYear`/`getMonth`/`getDate` keeps the
// bucket assignment in local time, which matches the user's wall clock.
function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function buildActivityDays(dates: Date[]) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const counts = new Map<string, number>();
  for (const date of dates) {
    const key = localDateKey(new Date(date));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(today);
    day.setDate(today.getDate() - (6 - index));
    const dateKey = localDateKey(day);
    return {
      dateKey,
      count: counts.get(dateKey) ?? 0,
      label: day.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
      shortLabel: day.toLocaleDateString("en-US", { weekday: "short" }).slice(0, 3),
    };
  });
}

function computeCurrentStreak(dateKeys: string[]) {
  const unique = new Set(dateKeys);
  let streak = 0;
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);

  while (true) {
    const key = localDateKey(cursor);
    if (!unique.has(key)) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  return streak;
}
