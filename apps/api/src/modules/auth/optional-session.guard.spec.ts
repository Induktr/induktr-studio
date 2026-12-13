import { createHmac } from 'crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { OptionalSessionGuard } from './optional-session.guard';

describe('OptionalSessionGuard', () => {
  const SESSION_SECRET = 'test-session-secret-key';

  function createGqlContext(headers: Record<string, string | undefined>, initialUser?: unknown): {
    context: ExecutionContext;
    req: Record<string, unknown>;
  } {
    const req: Record<string, unknown> = {
      headers,
      ...(initialUser ? { user: initialUser } : {}),
    };
    const context = {
      getType: () => 'graphql',
      getClass: () => OptionalSessionGuard,
      getHandler: () => ({}),
      getArgs: () => [undefined, undefined, { req }, undefined],
      getArgByIndex: (idx: number) => (idx === 2 ? { req } : undefined),
      switchToHttp: () => ({ getRequest: () => req }),
      switchToRpc: () => ({}) as never,
      switchToWs: () => ({}) as never,
    } as unknown as ExecutionContext;

    return { context, req };
  }

  function buildAuthService(sessionRecord: unknown, secret: string | null = SESSION_SECRET) {
    const mockConfig = {
      get: vi.fn((key: string) => (key === 'SESSION_SECRET' ? (secret ?? undefined) : undefined)),
    } as unknown as ConfigService;

    const mockPrisma = {
      session: {
        findUnique: vi.fn().mockResolvedValue(sessionRecord),
      },
    } as unknown as PrismaService;

    return {
      authService: new AuthService(mockConfig, mockPrisma),
      mockPrisma,
    };
  }

  it('resolves valid Bearer session token via HMAC-SHA256 and attaches req.user', async () => {
    const rawToken = 'ind_session_abc123def456';
    const expectedHash = createHmac('sha256', SESSION_SECRET).update(rawToken).digest('hex');

    const { authService, mockPrisma } = buildAuthService({
      id: 'sess-1',
      tokenHash: expectedHash,
      expiresAt: new Date(Date.now() + 60_000),
      user: {
        id: 'user-uuid-42',
        telegramId: '987654321',
        username: 'founder',
        firstName: 'Alex',
        role: 'CLIENT',
      },
    });

    const guard = new OptionalSessionGuard(authService);
    const { context, req } = createGqlContext({ authorization: `Bearer ${rawToken}` });

    const allowed = await guard.canActivate(context);

    expect(allowed).toBe(true);
    expect(mockPrisma.session.findUnique).toHaveBeenCalledWith({
      where: { tokenHash: expectedHash },
      include: { user: true },
    });
    expect(req.user).toEqual({
      id: 'user-uuid-42',
      telegramId: '987654321',
      username: 'founder',
      firstName: 'Alex',
      role: 'CLIENT',
    });
  });

  it('allows anonymous requests when Authorization header is missing', async () => {
    const { authService, mockPrisma } = buildAuthService(null);
    const guard = new OptionalSessionGuard(authService);
    const { context, req } = createGqlContext({});

    const allowed = await guard.canActivate(context);

    expect(allowed).toBe(true);
    expect(req.user).toBeUndefined();
    expect(mockPrisma.session.findUnique).not.toHaveBeenCalled();
  });

  it('falls back silently to undefined when session is expired', async () => {
    const rawToken = 'ind_session_expired';
    const { authService } = buildAuthService({
      id: 'sess-expired',
      tokenHash: 'ignored',
      expiresAt: new Date(Date.now() - 60_000),
      user: {
        id: 'user-expired',
        telegramId: null,
        username: 'expired',
        firstName: 'Expired',
        role: 'CLIENT',
      },
    });

    const guard = new OptionalSessionGuard(authService);
    const { context, req } = createGqlContext({ authorization: `Bearer ${rawToken}` });

    const allowed = await guard.canActivate(context);

    expect(allowed).toBe(true);
    expect(req.user).toBeUndefined();
  });

  it('falls back silently to undefined when signing secret is unconfigured', async () => {
    const { authService, mockPrisma } = buildAuthService(null, null);
    const guard = new OptionalSessionGuard(authService);
    const { context, req } = createGqlContext({ authorization: 'Bearer ind_session_anything' });

    const allowed = await guard.canActivate(context);

    expect(allowed).toBe(true);
    expect(req.user).toBeUndefined();
    expect(mockPrisma.session.findUnique).not.toHaveBeenCalled();
  });
});
