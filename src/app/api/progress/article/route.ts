import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";
import { publicArticleWhere } from "@/lib/publication";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as { slug?: string } | null;
  if (!body?.slug) {
    return NextResponse.json({ error: "Missing article slug." }, { status: 400 });
  }

  // SECURITY: Validate type and enforce strict maximum length constraints on JSON request body fields
  // before processing to prevent unhandled type exceptions and database-level resource exhaustion (DoS) attacks.
  if (typeof body.slug !== "string" || body.slug.length > 255) {
    return NextResponse.json({ error: "Invalid article slug." }, { status: 400 });
  }

  const rateLimit = await checkRateLimit("progress", {
    get: (key: string) => (key === "userId" ? user.id : null),
  } as unknown as FormData);
  if (rateLimit.limited) {
    return NextResponse.json(
      { error: "Too many requests." },
      {
        status: 429,
        headers: { "Retry-After": String(rateLimit.retryAfterSeconds) },
      },
    );
  }

  const article = await prisma.article.findFirst({
    where: publicArticleWhere(body.slug),
    select: { id: true },
  });
  if (!article) {
    // Return the same response for unknown and unpublished records so this
    // endpoint cannot be used as a draft-slug existence oracle.
    return NextResponse.json({ error: "Article not found." }, { status: 404 });
  }

  await prisma.userArticleProgress.upsert({
    where: {
      userId_articleId: {
        userId: user.id,
        articleId: article.id,
      },
    },
    update: { readAt: new Date() },
    create: {
      userId: user.id,
      articleId: article.id,
    },
  });

  // Keep the dashboard's activity feed and streak fresh without waiting out
  // its 60s ISR window.
  revalidatePath("/dashboard");

  return NextResponse.json({ ok: true });
}
