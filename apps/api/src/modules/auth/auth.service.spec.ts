import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service';
import { GqlUserRole } from '../ecommerce/dto/ecommerce.dto';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  let mockConfig: ConfigService;
  let mockPrisma: {
    user: {
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    session: {
      create: ReturnType<typeof vi.fn>;
    };
    notificationLog: {
      create: ReturnType<typeof vi.fn>;
    };
  };
  let service: AuthService;

  beforeEach(() => {
    mockConfig = {
      get: vi.fn((key: string) => {
        if (key === 'TELEGRAM_BOT_TOKEN') return 'fake-bot-token';
        return undefined;
      }),
    } as unknown as ConfigService;

    mockPrisma = {
      user: {
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        findUnique: vi.fn(),
      },
      session: {
        create: vi.fn(),
      },
      notificationLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-log-1' }),
      },
    };

    service = new AuthService(mockConfig, mockPrisma as unknown as PrismaService);
  });

  it('provisions new User on first Telegram sync', async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue({
      id: 'uuid-user-1',
      telegramId: '123456789',
      username: 'tech_lead',
      firstName: 'Nikita',
      role: 'CLIENT',
      createdAt: new Date('2026-10-23T12:00:00Z'),
    });

    const user = await service.syncTelegramUser({
      id: 123456789,
      first_name: 'Nikita',
      username: 'tech_lead',
    });

    expect(user.id).toBe('uuid-user-1');
    expect(user.telegramId).toBe('123456789');
    expect(user.role).toBe(GqlUserRole.CLIENT);
    expect(mockPrisma.user.create).toHaveBeenCalledWith({
      data: {
        telegramId: '123456789',
        username: 'tech_lead',
        firstName: 'Nikita',
        role: 'CLIENT',
      },
    });
  });

  it('updates existing User when username or name changes', async () => {
    mockPrisma.user.findFirst.mockResolvedValue({
      id: 'uuid-user-1',
      telegramId: '123456789',
      username: 'old_username',
      firstName: 'Nikita',
      role: 'CLIENT',
      createdAt: new Date('2026-10-23T12:00:00Z'),
    });

    mockPrisma.user.update.mockResolvedValue({
      id: 'uuid-user-1',
      telegramId: '123456789',
      username: 'new_username',
      firstName: 'Nikita',
      role: 'CLIENT',
      createdAt: new Date('2026-10-23T12:00:00Z'),
    });

    const user = await service.syncTelegramUser({
      id: 123456789,
      first_name: 'Nikita',
      username: 'new_username',
    });

    expect(user.username).toBe('new_username');
    expect(mockPrisma.user.update).toHaveBeenCalledWith({
      where: { id: 'uuid-user-1' },
      data: {
        username: 'new_username',
        firstName: 'Nikita',
      },
    });
  });

  it('retrieves user profile via getMe', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 'uuid-user-1',
      telegramId: '123456789',
      username: 'nikita',
      firstName: 'Nikita',
      email: 'nikita@induktr.studio',
      role: 'ADMIN',
      createdAt: new Date('2026-10-23T12:00:00Z'),
    });

    const profile = await service.getMe('uuid-user-1');
    expect(profile.id).toBe('uuid-user-1');
    expect(profile.role).toBe(GqlUserRole.ADMIN);
  });

  it('checks if user exists in database by identifier', async () => {
    mockPrisma.user.findFirst.mockResolvedValueOnce({
      id: 'uuid-user-1',
      telegramId: '123456789',
      username: 'tech_lead',
      firstName: 'Nikita',
      role: 'CLIENT',
      createdAt: new Date('2026-10-23T12:00:00Z'),
    });

    const found = await service.checkUserExists('tech_lead');
    expect(found.exists).toBe(true);
    expect(found.user?.username).toBe('tech_lead');

    mockPrisma.user.findFirst.mockResolvedValueOnce(null);
    const notFound = await service.checkUserExists('non_existing_user');
    expect(notFound.exists).toBe(false);
    expect(notFound.user).toBeNull();
  });

  it('registers new user and creates session in database', async () => {
    mockPrisma.user.create.mockResolvedValueOnce({
      id: 'uuid-new-user',
      telegramId: '987654321',
      username: 'new_client',
      firstName: 'Sarah',
      email: 'sarah@example.com',
      role: 'CLIENT',
      createdAt: new Date('2026-10-26T12:00:00Z'),
    });
    mockPrisma.session.create.mockResolvedValueOnce({
      id: 'session-1',
      userId: 'uuid-new-user',
    });

    const response = await service.registerUser({
      username: 'new_client',
      firstName: 'Sarah',
      email: 'sarah@example.com',
      telegramId: '987654321',
    });

    expect(response.token).toBeDefined();
    expect(response.user.id).toBe('uuid-new-user');
    expect(response.user.username).toBe('new_client');
    expect(mockPrisma.user.create).toHaveBeenCalled();
    expect(mockPrisma.session.create).toHaveBeenCalled();
  });

  it('logs in as demo founder and creates persistent session', async () => {
    mockPrisma.user.findFirst.mockResolvedValueOnce({
      id: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
      telegramId: '123456789',
      username: 'alexmorgan',
      firstName: 'Alex Morgan',
      email: 'alex@orbit.build',
      role: 'CLIENT',
      createdAt: new Date('2026-10-23T12:00:00Z'),
    });
    mockPrisma.session.create.mockResolvedValueOnce({
      id: 'session-demo',
      userId: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
    });

    const response = await service.loginAsDemoFounder();
    expect(response.token).toContain('ind_session_');
    expect(response.user.username).toBe('alexmorgan');
    expect(mockPrisma.session.create).toHaveBeenCalled();
  });

  it('throws UnauthorizedException when TELEGRAM_BOT_TOKEN is not configured', async () => {
    const unconfiguredConfig = {
      get: vi.fn(() => undefined),
    } as unknown as ConfigService;
    const unconfiguredService = new AuthService(unconfiguredConfig, mockPrisma as unknown as PrismaService);

    const initData = unconfiguredService.generateDevTelegramInitData();
    await expect(unconfiguredService.authenticateWithTelegram(initData)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects authentication when auth_date is older than 86400 seconds (anti-replay)', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const staleTime = nowSec - 90000; // 25 hours old

    const userPayload = JSON.stringify({ id: 123456789, first_name: 'Stale', username: 'stale_user' });
    const { createHmac } = await import('crypto');
    const secretKey = createHmac('sha256', 'WebAppData').update('fake-bot-token').digest();
    const dataCheckString = `auth_date=${staleTime}\nuser=${userPayload}`;
    const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    const staleInitData = `user=${encodeURIComponent(userPayload)}&auth_date=${staleTime}&hash=${hash}`;

    await expect(service.authenticateWithTelegram(staleInitData)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects authentication when auth_date has future clock drift > 60s', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const futureTime = nowSec + 120; // 2 minutes in future

    const userPayload = JSON.stringify({ id: 123456789, first_name: 'Future', username: 'future_user' });
    const { createHmac } = await import('crypto');
    const secretKey = createHmac('sha256', 'WebAppData').update('fake-bot-token').digest();
    const dataCheckString = `auth_date=${futureTime}\nuser=${userPayload}`;
    const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    const futureInitData = `user=${encodeURIComponent(userPayload)}&auth_date=${futureTime}&hash=${hash}`;

    await expect(service.authenticateWithTelegram(futureInitData)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('authenticates valid Telegram initData and creates session with config salt', async () => {
    mockPrisma.user.findFirst.mockResolvedValueOnce({
      id: 'uuid-user-valid',
      telegramId: '123456789',
      username: 'valid_user',
      firstName: 'Valid',
      role: 'CLIENT',
      createdAt: new Date('2026-10-23T12:00:00Z'),
    });
    mockPrisma.session.create.mockResolvedValueOnce({
      id: 'session-valid',
      userId: 'uuid-user-valid',
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const userPayload = JSON.stringify({ id: 123456789, first_name: 'Valid', username: 'valid_user' });
    const { createHmac } = await import('crypto');
    const secretKey = createHmac('sha256', 'WebAppData').update('fake-bot-token').digest();
    const dataCheckString = `auth_date=${nowSec}\nuser=${userPayload}`;
    const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    const validInitData = `user=${encodeURIComponent(userPayload)}&auth_date=${nowSec}&hash=${hash}`;

    const res = await service.authenticateWithTelegram(validInitData);
    expect(res.token).toBeDefined();
    expect(res.user.id).toBe('uuid-user-valid');
    expect(mockPrisma.session.create).toHaveBeenCalled();
  });

  describe('Enterprise Due-Diligence & Audit Logging', () => {
    it('records security audit telemetry on replay attack detection', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const expiredAuthDate = nowSec - 90000; // 25 hours old

      const userPayload = JSON.stringify({ id: 123456789, first_name: 'Attacker', username: 'attacker' });
      const { createHmac } = await import('crypto');
      const secretKey = createHmac('sha256', 'WebAppData').update('fake-bot-token').digest();
      const dataCheckString = `auth_date=${expiredAuthDate}\nuser=${userPayload}`;
      const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
      const expiredInitData = `user=${encodeURIComponent(userPayload)}&auth_date=${expiredAuthDate}&hash=${hash}`;

      await expect(
        service.authenticateWithTelegram(expiredInitData, {
          ip: '198.51.100.42',
          userAgent: 'Mozilla/5.0 Enterprise-Audit-Test',
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            channel: 'SECURITY_AUDIT',
            recipient: 'STUDIO_SOC_AUDIT',
            payload: expect.objectContaining({
              eventType: 'REPLAY_ATTACK_DETECTED',
              severity: 'CRITICAL',
              ipAddress: '198.51.100.42',
              userAgent: 'Mozilla/5.0 Enterprise-Audit-Test',
            }),
          }),
        }),
      );
    });

    it('records security audit telemetry on cryptographic signature forgery attempt', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const userPayload = JSON.stringify({ id: 123456789, first_name: 'Tamper', username: 'tamper' });
      // Attacker provides forged hash
      const forgedHash = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
      const forgedInitData = `user=${encodeURIComponent(userPayload)}&auth_date=${nowSec}&hash=${forgedHash}`;

      await expect(
        service.authenticateWithTelegram(forgedInitData, {
          ip: '203.0.113.195',
          userAgent: 'curl/8.1.2 Malicious-Probe',
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            channel: 'SECURITY_AUDIT',
            recipient: 'STUDIO_SOC_AUDIT',
            payload: expect.objectContaining({
              eventType: 'SIGNATURE_VERIFICATION_FAILURE',
              severity: 'CRITICAL',
              ipAddress: '203.0.113.195',
              userAgent: 'curl/8.1.2 Malicious-Probe',
            }),
          }),
        }),
      );
    });

    it('fails fast when both SESSION_SECRET and TELEGRAM_BOT_TOKEN are missing on session creation', async () => {
      const unconfiguredConfig = {
        get: vi.fn(() => undefined),
      } as unknown as ConfigService;
      const unconfiguredService = new AuthService(unconfiguredConfig, mockPrisma as unknown as PrismaService);

      mockPrisma.user.create.mockResolvedValueOnce({
        id: 'usr-no-salt',
        telegramId: null,
        username: 'nosalt',
        firstName: 'NoSalt',
        email: null,
        role: 'CLIENT',
        createdAt: new Date('2026-10-23T12:00:00Z'),
      });

      await expect(
        unconfiguredService.registerUser({ username: 'nosalt', firstName: 'NoSalt' }),
      ).rejects.toThrow(UnauthorizedException);
      expect(mockPrisma.session.create).not.toHaveBeenCalled();
    });

    it('blocks generateDevTelegramInitData oracle when NODE_ENV is production', () => {
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        expect(() => service.generateDevTelegramInitData()).toThrow(UnauthorizedException);
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    });

    it('recovers gracefully from P2002 race condition in syncTelegramUser', async () => {
      mockPrisma.user.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'uuid-race-winner',
          telegramId: '555666777',
          username: 'race_winner',
          firstName: 'Winner',
          role: 'CLIENT',
          createdAt: new Date('2026-10-23T12:00:00Z'),
        });

      class MockP2002Error extends Error {
        code = 'P2002';
      }
      mockPrisma.user.create.mockRejectedValueOnce(new MockP2002Error());

      const user = await service.syncTelegramUser({
        id: 555666777,
        first_name: 'Winner',
        username: 'race_winner',
      });

      expect(user.id).toBe('uuid-race-winner');
      expect(user.telegramId).toBe('555666777');
    });
  });
});
