import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AuthResponseSchema,
  TelegramAuthSchema,
  TelegramInitDataUserSchema,
  UserProfileSchema,
  pickWhiteList,
} from '@induktr/contracts';
import type { Prisma } from '../../generated/prisma';
import { PrismaService } from '../prisma/prisma.service';
import type { CurrentUserData } from '../../common/decorators/current-user.decorator';
import type { UserResponse } from '../ecommerce/dto/ecommerce.dto';

export interface TelegramParsedUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

interface RawUserRecord {
  id: string;
  telegramId: string | null;
  username: string | null;
  firstName: string | null;
  email?: string | null;
  role: string;
  createdAt: Date;
}

function isPrismaUniqueConstraintError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 'P2002';
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly botToken: string | undefined;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    this.botToken = this.config.get<string>('TELEGRAM_BOT_TOKEN');
  }

  private getSessionSalt(): string {
    const secret =
      this.config.get<string>('SESSION_SECRET')?.trim() ||
      this.botToken?.trim();
    if (!secret) {
      this.logger.error('Missing SESSION_SECRET and TELEGRAM_BOT_TOKEN — denying session token hashing');
      throw new UnauthorizedException('Authentication signing credentials are not configured');
    }
    return secret;
  }

  async resolveSessionUser(authHeader?: string): Promise<CurrentUserData | undefined> {
    if (!authHeader || typeof authHeader !== 'string') {
      return undefined;
    }

    const trimmed = authHeader.trim();
    if (!trimmed.startsWith('Bearer ')) {
      return undefined;
    }

    const token = trimmed.slice(7).trim();
    if (!token) {
      return undefined;
    }

    const secret =
      this.config.get<string>('SESSION_SECRET')?.trim() ||
      this.botToken?.trim();
    if (!secret) {
      return undefined;
    }

    try {
      const tokenHash = createHmac('sha256', secret).update(token).digest('hex');
      const session = await this.prisma.session.findUnique({
        where: { tokenHash },
        include: { user: true },
      });

      if (!session || !session.user || session.expiresAt <= new Date()) {
        return undefined;
      }

      return {
        id: session.user.id,
        telegramId: session.user.telegramId ?? undefined,
        username: session.user.username ?? undefined,
        firstName: session.user.firstName ?? undefined,
        role: session.user.role,
      };
    } catch {
      return undefined;
    }
  }

  private formatUserProfile(user: RawUserRecord): UserResponse {
    return UserProfileSchema.parse({
      id: user.id,
      telegramId: user.telegramId ?? undefined,
      username: user.username ?? undefined,
      firstName: user.firstName ?? undefined,
      email: user.email ?? undefined,
      role: user.role,
      createdAt: user.createdAt.toISOString(),
    });
  }

  private async createSessionToken(
    userId: string,
    options?: { prefix?: string; ip?: string; userAgent?: string },
  ): Promise<string> {
    const rawHex = randomBytes(options?.prefix ? 24 : 32).toString('hex');
    const sessionToken = options?.prefix ? `${options.prefix}${rawHex}` : rawHex;
    const tokenHash = createHmac('sha256', this.getSessionSalt())
      .update(sessionToken)
      .digest('hex');
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days

    await this.prisma.session.create({
      data: {
        userId,
        tokenHash,
        expiresAt,
        ...(options?.ip ? { ipAddress: options.ip } : {}),
        ...(options?.userAgent ? { userAgent: options.userAgent } : {}),
      },
    });

    return sessionToken;
  }

  /**
   * Enterprise Due-Diligence Security Audit Telemetry
   * Logs structured security events for SOC2/ISO27001 compliance and persists
   * audit trail in NotificationLog when available.
   */
  private async recordSecurityAudit(event: {
    eventType:
      | 'REPLAY_ATTACK_DETECTED'
      | 'SIGNATURE_VERIFICATION_FAILURE'
      | 'MALFORMED_AUTH_PAYLOAD'
      | 'MISSING_CREDENTIALS'
      | 'SESSION_CREATED';
    severity: 'WARNING' | 'CRITICAL' | 'INFO';
    reason: string;
    metadata?: Record<string, unknown>;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<void> {
    const auditPayload = {
      timestamp: new Date().toISOString(),
      eventType: event.eventType,
      severity: event.severity,
      reason: event.reason,
      ipAddress: event.ipAddress || 'UNKNOWN',
      userAgent: event.userAgent || 'UNKNOWN',
      metadata: event.metadata || {},
    };

    if (event.severity === 'CRITICAL' || event.severity === 'WARNING') {
      this.logger.warn(`[SECURITY_AUDIT:${event.eventType}] ${JSON.stringify(auditPayload)}`);
    } else {
      this.logger.log(`[SECURITY_AUDIT:${event.eventType}] ${JSON.stringify(auditPayload)}`);
    }

    try {
      if (this.prisma.notificationLog) {
        await this.prisma.notificationLog.create({
          data: {
            channel: 'SECURITY_AUDIT',
            recipient: 'STUDIO_SOC_AUDIT',
            payload: auditPayload as Prisma.InputJsonObject,
            delivered: true,
            attempts: 1,
          },
        });
      }
    } catch (err) {
      this.logger.warn('Failed to persist security audit record to notificationLog', err);
    }
  }

  async authenticateWithTelegram(
    rawInitData: string,
    clientContext?: { ip?: string; userAgent?: string },
  ): Promise<{ token: string; user: UserResponse }> {
    const { initData } = TelegramAuthSchema.parse({ initData: rawInitData });

    const isValid = this.verifyTelegramSignature(initData, clientContext);
    if (!isValid) {
      throw new UnauthorizedException('Invalid Telegram cryptographic signature');
    }

    const params = new URLSearchParams(initData);
    const userJson = params.get('user');
    if (!userJson) {
      this.recordSecurityAudit({
        eventType: 'MALFORMED_AUTH_PAYLOAD',
        severity: 'WARNING',
        reason: 'Missing user payload in Telegram initData',
        ipAddress: clientContext?.ip,
        userAgent: clientContext?.userAgent,
      }).catch(() => {});
      throw new UnauthorizedException('Missing user payload in Telegram initData');
    }

    let rawUserObj: unknown;
    try {
      rawUserObj = JSON.parse(userJson);
    } catch {
      this.logger.warn('Failed to parse Telegram user JSON payload');
      this.recordSecurityAudit({
        eventType: 'MALFORMED_AUTH_PAYLOAD',
        severity: 'WARNING',
        reason: 'Malformed JSON in Telegram user payload',
        ipAddress: clientContext?.ip,
        userAgent: clientContext?.userAgent,
      }).catch(() => {});
      throw new UnauthorizedException('Malformed Telegram user JSON payload');
    }

    if (!rawUserObj || typeof rawUserObj !== 'object' || Array.isArray(rawUserObj)) {
      this.recordSecurityAudit({
        eventType: 'MALFORMED_AUTH_PAYLOAD',
        severity: 'WARNING',
        reason: 'Invalid object format in Telegram user payload',
        ipAddress: clientContext?.ip,
        userAgent: clientContext?.userAgent,
      }).catch(() => {});
      throw new UnauthorizedException('Invalid Telegram user payload format');
    }

    // Rule 12: Sterile white-list projection + Zod contract validation with null-prototype isolation
    const sterileRaw = pickWhiteList(rawUserObj as Record<string, unknown>, [
      'id',
      'first_name',
      'last_name',
      'username',
      'language_code',
      'is_premium',
    ] as const);

    const parsedUserResult = TelegramInitDataUserSchema.safeParse({
      ...sterileRaw,
      id: Number(sterileRaw.id),
      first_name: sterileRaw.first_name !== undefined ? String(sterileRaw.first_name) : '',
      last_name: sterileRaw.last_name !== undefined ? String(sterileRaw.last_name) : undefined,
      username: sterileRaw.username !== undefined ? String(sterileRaw.username) : undefined,
      language_code: sterileRaw.language_code !== undefined ? String(sterileRaw.language_code) : undefined,
    });

    if (!parsedUserResult.success) {
      this.recordSecurityAudit({
        eventType: 'MALFORMED_AUTH_PAYLOAD',
        severity: 'WARNING',
        reason: 'Invalid Telegram user fields or non-positive user ID',
        ipAddress: clientContext?.ip,
        userAgent: clientContext?.userAgent,
      }).catch(() => {});
      throw new UnauthorizedException('Invalid or missing numeric user ID in Telegram payload');
    }

    const tgUser: TelegramParsedUser = Object.assign(
      Object.create(null),
      parsedUserResult.data,
    );

    const user = await this.syncTelegramUser(tgUser);
    const sessionToken = await this.createSessionToken(user.id, {
      ip: clientContext?.ip,
      userAgent: clientContext?.userAgent,
    });

    this.recordSecurityAudit({
      eventType: 'SESSION_CREATED',
      severity: 'INFO',
      reason: 'Telegram authentication successful, session created',
      metadata: { userId: user.id, telegramId: user.telegramId, role: user.role },
      ipAddress: clientContext?.ip,
      userAgent: clientContext?.userAgent,
    }).catch(() => {});

    return AuthResponseSchema.parse({
      token: sessionToken,
      user,
    });
  }

  async syncTelegramUser(tgUser: TelegramParsedUser): Promise<UserResponse> {
    const tgIdStr = String(tgUser.id);
    let user = await this.prisma.user.findFirst({
      where: { telegramId: tgIdStr },
    });

    if (!user) {
      this.logger.log(`Provisioning new Studio User for Telegram ID ${tgIdStr} (${tgUser.username || tgUser.first_name})`);
      try {
        user = await this.prisma.user.create({
          data: {
            telegramId: tgIdStr,
            username: tgUser.username,
            firstName: tgUser.first_name,
            role: 'CLIENT',
          },
        });
      } catch (err: unknown) {
        if (isPrismaUniqueConstraintError(err)) {
          const existing = await this.prisma.user.findFirst({
            where: { telegramId: tgIdStr },
          });
          if (existing) {
            return this.formatUserProfile(existing);
          }
        }
        throw err;
      }
    } else if (user.username !== tgUser.username || user.firstName !== tgUser.first_name) {
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: {
          username: tgUser.username,
          firstName: tgUser.first_name,
        },
      });
    }

    return this.formatUserProfile(user);
  }

  async getMe(userId: string): Promise<UserResponse> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    return this.formatUserProfile(user);
  }

  async checkUserExists(identifier: string): Promise<{ exists: boolean; user?: UserResponse | null }> {
    const trimmed = identifier.trim();
    if (!trimmed) {
      return { exists: false, user: null };
    }

    const user = await this.prisma.user.findFirst({
      where: {
        OR: [
          { id: trimmed },
          { telegramId: trimmed },
          { email: trimmed.toLowerCase() },
          { username: trimmed.toLowerCase() },
        ],
      },
    });

    if (!user) {
      return { exists: false, user: null };
    }

    return {
      exists: true,
      user: this.formatUserProfile(user),
    };
  }

  async registerUser(input: {
    username?: string;
    firstName?: string;
    email?: string;
    telegramId?: string;
  }): Promise<{ token: string; user: UserResponse }> {
    const user = await this.prisma.user.create({
      data: {
        username: input.username?.trim(),
        firstName: input.firstName?.trim() || 'Studio Member',
        email: input.email?.trim()?.toLowerCase(),
        telegramId: input.telegramId?.trim(),
        role: 'CLIENT',
      },
    });

    const sessionToken = await this.createSessionToken(user.id);

    return {
      token: sessionToken,
      user: this.formatUserProfile(user),
    };
  }

  async loginAsDemoFounder(): Promise<{ token: string; user: UserResponse }> {
    let user = await this.prisma.user.findFirst({
      where: {
        OR: [
          { telegramId: '123456789' },
          { username: 'alexmorgan' },
        ],
      },
    });

    if (!user) {
      this.logger.log('Provisioning Founder Alex Morgan for demo session');
      user = await this.prisma.user.create({
        data: {
          id: 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41',
          telegramId: '123456789',
          username: 'alexmorgan',
          firstName: 'Alex Morgan',
          email: 'alex@orbit.build',
          role: 'CLIENT',
        },
      });
    }

    const sessionToken = await this.createSessionToken(user.id, { prefix: 'ind_session_' });

    return {
      token: sessionToken,
      user: this.formatUserProfile(user),
    };
  }

  generateDevTelegramInitData(
    userId = '123456789',
    username = 'alexmorgan',
    firstName = 'Alex',
    lastName = 'Morgan',
  ): string {
    if (process.env.NODE_ENV === 'production') {
      throw new UnauthorizedException('Dev Telegram initData oracle is disabled in production');
    }

    const userPayload = JSON.stringify({
      id: Number(userId) || 123456789,
      first_name: firstName,
      last_name: lastName,
      username,
      language_code: 'en',
    });

    const now = Math.floor(Date.now() / 1000);
    const params = new Map<string, string>();
    params.set('auth_date', String(now));
    params.set('user', userPayload);

    const dataCheckString = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');

    let hash = 'simulated_dev_hmac_hash';
    if (this.botToken) {
      const secretKey = createHmac('sha256', 'WebAppData').update(this.botToken).digest();
      hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    }

    return `user=${encodeURIComponent(userPayload)}&auth_date=${now}&hash=${hash}`;
  }

  private verifyTelegramSignature(
    initData: string,
    clientContext?: { ip?: string; userAgent?: string },
  ): boolean {
    if (!this.botToken) {
      this.logger.error('TELEGRAM_BOT_TOKEN is not configured — denying Telegram signature verification');
      this.recordSecurityAudit({
        eventType: 'MISSING_CREDENTIALS',
        severity: 'CRITICAL',
        reason: 'TELEGRAM_BOT_TOKEN is not configured in environment',
        ipAddress: clientContext?.ip,
        userAgent: clientContext?.userAgent,
      }).catch(() => {});
      throw new UnauthorizedException('TELEGRAM_BOT_TOKEN is not configured');
    }

    try {
      const params = new URLSearchParams(initData);
      const hash = params.get('hash');
      if (!hash) {
        this.recordSecurityAudit({
          eventType: 'SIGNATURE_VERIFICATION_FAILURE',
          severity: 'WARNING',
          reason: 'Missing hash param in Telegram initData',
          ipAddress: clientContext?.ip,
          userAgent: clientContext?.userAgent,
        }).catch(() => {});
        return false;
      }

      const authDateStr = params.get('auth_date');
      if (!authDateStr) {
        this.logger.warn('Missing auth_date in Telegram initData');
        this.recordSecurityAudit({
          eventType: 'MALFORMED_AUTH_PAYLOAD',
          severity: 'WARNING',
          reason: 'Missing auth_date in Telegram initData',
          ipAddress: clientContext?.ip,
          userAgent: clientContext?.userAgent,
        }).catch(() => {});
        return false;
      }
      const authDate = Number(authDateStr);
      if (isNaN(authDate)) {
        this.logger.warn('Non-numeric auth_date in Telegram initData');
        this.recordSecurityAudit({
          eventType: 'MALFORMED_AUTH_PAYLOAD',
          severity: 'WARNING',
          reason: 'Non-numeric auth_date in Telegram initData',
          ipAddress: clientContext?.ip,
          userAgent: clientContext?.userAgent,
        }).catch(() => {});
        return false;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      if (nowSec - authDate > 86400 || authDate > nowSec + 60) {
        const drift = nowSec - authDate;
        this.logger.warn(`Telegram initData auth_date outside freshness window: authDate=${authDate}, now=${nowSec}`);
        this.recordSecurityAudit({
          eventType: 'REPLAY_ATTACK_DETECTED',
          severity: 'CRITICAL',
          reason: drift > 86400 ? `Expired timestamp (replay window exceeded: ${drift}s)` : `Future timestamp drift: ${-drift}s`,
          metadata: { authDate, nowSec, driftSeconds: drift },
          ipAddress: clientContext?.ip,
          userAgent: clientContext?.userAgent,
        }).catch(() => {});
        return false;
      }

      if (!/^[0-9a-fA-F]{64}$/.test(hash)) {
        this.logger.warn('Telegram initData hash failed strict 64-char hex validation');
        this.recordSecurityAudit({
          eventType: 'SIGNATURE_VERIFICATION_FAILURE',
          severity: 'CRITICAL',
          reason: 'Malformed hex digest length or characters in Telegram initData hash',
          ipAddress: clientContext?.ip,
          userAgent: clientContext?.userAgent,
        }).catch(() => {});
        return false;
      }

      params.delete('hash');
      const dataCheckString = Array.from(params.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join('\n');

      const secretKey = createHmac('sha256', 'WebAppData').update(this.botToken).digest();
      const computedHash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

      const hashBuf = Buffer.from(hash, 'hex');
      const computedBuf = Buffer.from(computedHash, 'hex');

      if (hashBuf.length !== computedBuf.length || hashBuf.length !== 32) {
        this.logger.warn('Telegram initData hash buffer length mismatch');
        this.recordSecurityAudit({
          eventType: 'SIGNATURE_VERIFICATION_FAILURE',
          severity: 'CRITICAL',
          reason: 'Hash buffer length mismatch or invalid hex length',
          metadata: { providedLen: hashBuf.length, expectedLen: computedBuf.length },
          ipAddress: clientContext?.ip,
          userAgent: clientContext?.userAgent,
        }).catch(() => {});
        return false;
      }

      const isMatch = timingSafeEqual(hashBuf, computedBuf);
      if (!isMatch) {
        this.logger.warn('Telegram cryptographic signature mismatch');
        this.recordSecurityAudit({
          eventType: 'SIGNATURE_VERIFICATION_FAILURE',
          severity: 'CRITICAL',
          reason: 'HMAC-SHA256 signature verification failed (tampered payload or wrong key)',
          ipAddress: clientContext?.ip,
          userAgent: clientContext?.userAgent,
        }).catch(() => {});
        return false;
      }

      return true;
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      this.logger.warn('Error during Telegram signature verification', err);
      return false;
    }
  }
}
