import { beforeEach, describe, expect, it, vi } from 'vitest';

const articles = [
  { id: 'a-pub', slug: 'binary-search', status: 'PUBLISHED' },
  { id: 'a-draft', slug: 'segment-tree-lazy', status: 'DRAFT' },
  { id: 'a-arch', slug: 'old-article', status: 'ARCHIVED' },
];

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  getCurrentUser: vi.fn(async () => ({ id: 'user-1' })),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ limited: false })),
}));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    article: { findFirst: mocks.findFirst, findUnique: mocks.findUnique },
    userArticleProgress: { upsert: mocks.upsert },
  },
}));

import { POST } from '../route';

function post(slug: string) {
  return POST(
    new Request('http://localhost/api/progress/article', {
      method: 'POST',
      body: JSON.stringify({ slug }),
    }),
  );
}

describe('POST /api/progress/article', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const lookup = async ({ where }: { where: { slug?: string; status?: string } }) => {
      const match = articles.find(
        (a) => a.slug === where.slug && (where.status === undefined || a.status === where.status),
      );
      return match ? { id: match.id } : null;
    };
    mocks.findFirst.mockImplementation(lookup);
    mocks.findUnique.mockImplementation(lookup);
    mocks.upsert.mockResolvedValue({});
  });

  it('records progress for a published article', async () => {
    const res = await post('binary-search');
    expect(res.status).toBe(200);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });

  it.each(['segment-tree-lazy', 'old-article', 'does-not-exist'])(
    'returns the same 404 and writes no progress for %s',
    async (slug) => {
      const res = await post(slug);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Article not found.' });
      expect(mocks.upsert).not.toHaveBeenCalled();
    },
  );
});
