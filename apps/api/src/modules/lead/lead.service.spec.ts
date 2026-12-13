import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service';
import type { TelegramService } from '../telegram/telegram.service';
import { GqlLeadStatus } from './dto/lead.dto';
import { LeadService } from './lead.service';

interface MockPrismaClient {
  lead: {
    findUnique: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
  };
  notificationLog: {
    create: ReturnType<typeof vi.fn>;
  };
}

interface MockTelegramService {
  sendLeadNotification: ReturnType<typeof vi.fn>;
}

describe('LeadService', () => {
  let mockPrisma: MockPrismaClient;
  let mockTelegram: MockTelegramService;
  let service: LeadService;

  beforeEach(() => {
    mockPrisma = {
      lead: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        create: vi.fn(),
        findMany: vi.fn(),
      },
      notificationLog: {
        create: vi.fn().mockResolvedValue({ id: 'nl-1' }),
      },
    };

    mockTelegram = {
      sendLeadNotification: vi.fn().mockResolvedValue(true),
    };

    service = new LeadService(
      mockPrisma as unknown as PrismaService,
      mockTelegram as unknown as TelegramService,
    );
  });

  it('guarantees idempotency by returning existing lead when idempotencyKey matches', async () => {
    const existingDate = new Date('2026-10-20T10:00:00Z');
    mockPrisma.lead.findUnique.mockResolvedValue({
      id: 'existing-uuid',
      name: 'Existing Client',
      contact: '@client',
      budget: '$5,000+',
      description: 'First submission',
      status: 'NEW',
      createdAt: existingDate,
    });

    const validIdempKey = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
    const result = await service.submitLead({
      name: 'Existing Client',
      contact: '@client',
      budget: '$5,000+',
      description: 'First submission',
      idempotencyKey: validIdempKey,
    });

    expect(result.id).toBe('existing-uuid');
    expect(result.name).toBe('Existing Client');
    expect(mockPrisma.lead.findUnique).toHaveBeenCalledWith({
      where: { idempotencyKey: validIdempKey },
    });
    // Ensure no duplicate insertion or alert was made
    expect(mockPrisma.lead.create).not.toHaveBeenCalled();
    expect(mockTelegram.sendLeadNotification).not.toHaveBeenCalled();
  });

  it('serves duplicate submissions directly from SQLite L1 cache without calling Prisma', async () => {
    const existingDate = new Date('2026-10-20T10:00:00Z');
    mockPrisma.lead.findUnique.mockResolvedValue({
      id: 'cached-uuid',
      name: 'Cached Client',
      contact: '@cached',
      budget: '$5,000+',
      description: 'First submission',
      status: 'NEW',
      createdAt: existingDate,
    });

    const idempKey = 'lead-a1b2c3d4e5f6';
    // First call: populates cache via Prisma
    const firstResult = await service.submitLead({
      name: 'Cached Client',
      contact: '@cached',
      budget: '$5,000+',
      description: 'First submission',
      idempotencyKey: idempKey,
    });
    expect(firstResult.id).toBe('cached-uuid');
    expect(mockPrisma.lead.findUnique).toHaveBeenCalledTimes(1);

    // Second call: must hit L1 SQLite cache without querying Prisma again
    const secondResult = await service.submitLead({
      name: 'Cached Client',
      contact: '@cached',
      budget: '$5,000+',
      description: 'First submission',
      idempotencyKey: idempKey,
    });
    expect(secondResult.id).toBe('cached-uuid');
    expect(mockPrisma.lead.findUnique).toHaveBeenCalledTimes(1);
  });

  it('cleans up and finalizes SQLite L1 cache on module destroy', () => {
    expect(() => service.onModuleDestroy()).not.toThrow();
  });

  it('recovers gracefully from Prisma P2002 collision by re-fetching existing lead and populating L1 cache', async () => {
    mockPrisma.lead.findUnique.mockResolvedValueOnce(null);

    class MockP2002Error extends Error {
      code = 'P2002';
      constructor() {
        super('Unique constraint failed on the fields: (idempotencyKey)');
      }
    }
    mockPrisma.lead.create.mockRejectedValueOnce(new MockP2002Error());

    const createdAt = new Date('2026-10-22T12:00:00Z');
    mockPrisma.lead.findUnique.mockResolvedValueOnce({
      id: 'concurrent-winner-id',
      name: 'Concurrent Winner',
      contact: 'winner@example.com',
      budget: '$20,000+',
      description: 'Concurrent lead submission',
      status: 'NEW',
      createdAt,
    });

    const raceKey = 'c3d4e5f6-a7b8-4c9d-0e1f-2a3b4c5d6e7f';
    const result = await service.submitLead({
      name: 'Concurrent Loser',
      contact: 'loser@example.com',
      budget: '$20,000+',
      description: 'Concurrent lead submission',
      idempotencyKey: raceKey,
    });

    expect(result.id).toBe('concurrent-winner-id');
    expect(result.name).toBe('Concurrent Winner');
    expect(mockPrisma.lead.findUnique).toHaveBeenCalledTimes(2);

    // Verify L1 cache is populated by calling submitLead again and confirming no DB call
    const cachedResult = await service.submitLead({
      name: 'Third Attempt',
      contact: 'third@example.com',
      budget: '$20,000+',
      description: 'Concurrent lead submission',
      idempotencyKey: raceKey,
    });
    expect(cachedResult.id).toBe('concurrent-winner-id');
    expect(mockPrisma.lead.findUnique).toHaveBeenCalledTimes(2);
  });

  it('creates new lead and queues asynchronous Telegram notification', async () => {
    mockPrisma.lead.findUnique.mockResolvedValue(null);
    const createdAt = new Date('2026-10-22T12:00:00Z');

    mockPrisma.lead.create.mockResolvedValue({
      id: 'lead-new-1',
      name: 'John Doe',
      contact: 'john@example.com',
      budget: '$15,000+',
      description: 'High performance portal',
      serviceType: 'FULL_CYCLE_ENGINEERING',
      referrer: 'https://google.com',
      status: 'NEW',
      createdAt,
    });

    const freshIdempKey = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
    const result = await service.submitLead({
      name: 'John Doe',
      contact: 'john@example.com',
      budget: '$15,000+',
      description: 'High performance portal',
      referrer: 'https://google.com',
      idempotencyKey: freshIdempKey,
    });

    expect(result.id).toBe('lead-new-1');
    expect(result.status).toBe(GqlLeadStatus.NEW);
    expect(mockPrisma.lead.create).toHaveBeenCalledWith({
      data: {
        name: 'John Doe',
        contact: 'john@example.com',
        budget: '$15,000+',
        description: 'High performance portal',
        serviceType: 'FULL_CYCLE_ENGINEERING',
        referrer: 'https://google.com',
        idempotencyKey: freshIdempKey,
      },
    });

    // Wait for microtask queue to execute async Telegram dispatch
    await new Promise((res) => setTimeout(res, 50));
    expect(mockTelegram.sendLeadNotification).toHaveBeenCalledWith({
      id: 'lead-new-1',
      name: 'John Doe',
      contact: 'john@example.com',
      budget: '$15,000+',
      description: 'High performance portal',
      serviceType: 'FULL_CYCLE_ENGINEERING',
      referrer: 'https://google.com',
    });
  });

  it('retrieves all leads ordered by createdAt descending', async () => {
    const date = new Date('2026-10-22T12:00:00Z');
    mockPrisma.lead.findMany.mockResolvedValue([
      {
        id: 'l-1',
        name: 'Client 1',
        contact: 'c1',
        budget: '$5,000',
        description: 'Desc 1',
        status: 'NEW',
        createdAt: date,
      },
    ]);

    const leads = await service.getAllLeads();
    expect(leads).toHaveLength(1);
    expect(leads[0]?.id).toBe('l-1');
    expect(leads[0]?.status).toBe(GqlLeadStatus.NEW);
  });

  it('retrieves single lead by id or idempotencyKey slug', async () => {
    const date = new Date('2026-10-22T12:00:00Z');
    mockPrisma.lead.findFirst.mockResolvedValue({
      id: 'lead-123',
      name: 'Client Slug',
      contact: '@clientslug',
      budget: '$10,000+',
      description: 'Dynamic slug brief',
      status: 'QUALIFIED',
      createdAt: date,
    });

    const lead = await service.getLeadById('lead-slug-abc');
    expect(lead).not.toBeNull();
    expect(lead?.id).toBe('lead-123');
    expect(lead?.status).toBe('QUALIFIED');
    expect(mockPrisma.lead.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [{ id: 'lead-slug-abc' }, { idempotencyKey: 'lead-slug-abc' }],
      },
    });
  });

  it('returns null if lead is not found by slug', async () => {
    mockPrisma.lead.findFirst.mockResolvedValue(null);
    const lead = await service.getLeadById('non-existent');
    expect(lead).toBeNull();
  });

  describe('Anti-Fragility: Zero Lead Loss on Outbound Glitches', () => {
    it('preserves high-ticket lead in DB and L1 cache even when Telegram throws a network exception', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(null);
      mockTelegram.sendLeadNotification.mockRejectedValueOnce(
        new Error('504 Gateway Timeout: telegram api unreachable'),
      );

      const createdAt = new Date('2026-10-25T14:00:00Z');
      const leadId = 'enterprise-lead-50k';
      const idempKey = 'lead-f8e9d0c1b2a3';

      mockPrisma.lead.create.mockResolvedValue({
        id: leadId,
        name: 'Enterprise VP',
        contact: 'vp@fortune500.com',
        budget: '$50,000+',
        description: 'Global design system overhaul',
        serviceType: 'FULL_CYCLE_ENGINEERING',
        referrer: 'direct',
        status: 'NEW',
        createdAt,
      });

      // Submit lead — must NOT throw or fail despite Telegram rejection
      const result = await service.submitLead({
        name: 'Enterprise VP',
        contact: 'vp@fortune500.com',
        budget: '$50,000+',
        description: 'Global design system overhaul',
        idempotencyKey: idempKey,
      });

      expect(result.id).toBe(leadId);
      expect(result.status).toBe(GqlLeadStatus.NEW);
      expect(mockPrisma.lead.create).toHaveBeenCalledTimes(1);

      // Verify L1 cache was written by calling submitLead again
      const cachedResult = await service.submitLead({
        name: 'Enterprise VP',
        contact: 'vp@fortune500.com',
        budget: '$50,000+',
        description: 'Global design system overhaul',
        idempotencyKey: idempKey,
      });
      expect(cachedResult.id).toBe(leadId);
      // No extra DB call for lead creation
      expect(mockPrisma.lead.create).toHaveBeenCalledTimes(1);

      // Wait for microtask to finish exception handling
      await new Promise((res) => setTimeout(res, 50));

      // Must record failure audit in NotificationLog
      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            channel: 'TELEGRAM_LEAD_DISPATCH',
            delivered: false,
            errorMessage: expect.stringContaining('504 Gateway Timeout'),
          }),
        }),
      );
    });

    it('records failed delivery in NotificationLog when Telegram delivery returns false (retries exhausted)', async () => {
      mockPrisma.lead.findUnique.mockResolvedValue(null);
      mockTelegram.sendLeadNotification.mockResolvedValueOnce(false);

      const createdAt = new Date('2026-10-25T15:00:00Z');
      mockPrisma.lead.create.mockResolvedValue({
        id: 'lead-drop-1',
        name: 'Startup Founder',
        contact: 'founder@stealth.io',
        budget: '$25,000+',
        description: 'Core application MVP',
        serviceType: 'FULL_CYCLE_ENGINEERING',
        status: 'NEW',
        createdAt,
      });

      const idempKey = 'lead-a9b8c7d6e5f4';
      const result = await service.submitLead({
        name: 'Startup Founder',
        contact: 'founder@stealth.io',
        budget: '$25,000+',
        description: 'Core application MVP',
        idempotencyKey: idempKey,
      });

      expect(result.id).toBe('lead-drop-1');

      // Wait for async dispatch
      await new Promise((res) => setTimeout(res, 50));

      expect(mockPrisma.notificationLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            channel: 'TELEGRAM_LEAD_DISPATCH',
            delivered: false,
            errorMessage: 'TELEGRAM_DELIVERY_FAILED_RETRIES_EXHAUSTED',
          }),
        }),
      );
    });
  });
});
