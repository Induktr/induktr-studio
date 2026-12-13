import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../src/generated/prisma';

async function main() {
  const connectionString =
    process.env.DATABASE_URL ||
    'postgresql://neondb_owner:dummy@localhost:5432/neondb?sslmode=disable';

  const pool = new Pool({ connectionString });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  console.log('[Seed] Ensuring schema structures in PostgreSQL...');

  // Create tables and enums safely if not present (Zero data loss guarantee)
  await pool.query(`
    DO $$ BEGIN
      CREATE TYPE "UserRole" AS ENUM ('CLIENT', 'STUDIO_LEAD', 'ADMIN');
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    DO $$ BEGIN
      CREATE TYPE "ProductType" AS ENUM (
        'UI_KIT',
        'APP_TEMPLATE',
        'DICTIONARY',
        'CHEATSHEET_HIGH_LEVEL',
        'CHEATSHEET_LOW_LEVEL',
        'CONSULTATION_AUDIT'
      );
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    DO $$ BEGIN
      CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'PAID', 'DELIVERED', 'CANCELLED');
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    DO $$ BEGIN
      CREATE TYPE "MilestoneStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED');
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    DO $$ BEGIN
      CREATE TYPE "WalletTxType" AS ENUM ('DEPOSIT', 'PURCHASE', 'REFUND');
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    DO $$ BEGIN
      CREATE TYPE "WalletTxStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED', 'CANCELLED');
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    CREATE TABLE IF NOT EXISTS "User" (
      "id" TEXT PRIMARY KEY,
      "telegramId" TEXT UNIQUE,
      "username" TEXT,
      "firstName" TEXT,
      "email" TEXT UNIQUE,
      "role" "UserRole" NOT NULL DEFAULT 'CLIENT',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "Product" (
      "id" TEXT PRIMARY KEY,
      "slug" TEXT UNIQUE NOT NULL,
      "title" TEXT NOT NULL,
      "type" "ProductType" NOT NULL,
      "priceUsd" DOUBLE PRECISION NOT NULL,
      "description" TEXT NOT NULL,
      "tier" TEXT NOT NULL DEFAULT 'CORE',
      "badge" TEXT NOT NULL DEFAULT 'STANDARD',
      "version" TEXT NOT NULL DEFAULT '1.0.0',
      "fileSize" TEXT,
      "componentCount" INTEGER,
      "features" JSONB NOT NULL DEFAULT '[]',
      "artifactKey" TEXT NOT NULL DEFAULT '',
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "stripeProductId" TEXT,
      "stripePriceId" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "stripeProductId" TEXT;
    ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "stripePriceId" TEXT;

    CREATE TABLE IF NOT EXISTS "Purchase" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "productId" TEXT NOT NULL REFERENCES "Product"("id"),
      "amountUsd" DOUBLE PRECISION NOT NULL,
      "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
      "downloadUrl" TEXT,
      "stripeSessionId" TEXT,
      "stripePaymentIntentId" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "stripeSessionId" TEXT;
    ALTER TABLE "Purchase" ADD COLUMN IF NOT EXISTS "stripePaymentIntentId" TEXT;

    CREATE TABLE IF NOT EXISTS "CustomOrder" (
      "id" TEXT PRIMARY KEY,
      "orderNumber" TEXT UNIQUE NOT NULL,
      "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "title" TEXT NOT NULL,
      "budgetUsd" DOUBLE PRECISION NOT NULL,
      "status" "OrderStatus" NOT NULL DEFAULT 'PENDING',
      "sprint" TEXT,
      "deliveryDate" TIMESTAMP(3),
      "nextReviewDate" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "Milestone" (
      "id" TEXT PRIMARY KEY,
      "orderId" TEXT NOT NULL REFERENCES "CustomOrder"("id") ON DELETE CASCADE,
      "step" INTEGER NOT NULL,
      "title" TEXT NOT NULL,
      "description" TEXT NOT NULL,
      "status" "MilestoneStatus" NOT NULL DEFAULT 'PENDING',
      "completedAt" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "Milestone_orderId_step_key" UNIQUE ("orderId", "step")
    );

    CREATE TABLE IF NOT EXISTS "SystemShowcase" (
      "id" TEXT PRIMARY KEY,
      "slug" TEXT UNIQUE NOT NULL,
      "number" TEXT NOT NULL,
      "category" TEXT NOT NULL,
      "title" TEXT NOT NULL,
      "tagline" TEXT NOT NULL,
      "description" TEXT NOT NULL,
      "topology" JSONB NOT NULL,
      "metrics" JSONB NOT NULL,
      "recentLog" TEXT NOT NULL,
      "sortOrder" INTEGER NOT NULL DEFAULT 0,
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "NotificationLog" (
      "id" TEXT PRIMARY KEY,
      "channel" TEXT NOT NULL,
      "recipient" TEXT NOT NULL,
      "payload" JSONB NOT NULL,
      "delivered" BOOLEAN NOT NULL DEFAULT false,
      "attempts" INTEGER NOT NULL DEFAULT 0,
      "errorMessage" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "Session" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "tokenHash" TEXT UNIQUE NOT NULL,
      "ipAddress" TEXT,
      "userAgent" TEXT,
      "expiresAt" TIMESTAMP(3) NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "Wallet" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT UNIQUE NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
      "balanceCents" INTEGER NOT NULL DEFAULT 0,
      "lifetimeDepositedCents" INTEGER NOT NULL DEFAULT 0,
      "lifetimeSpentCents" INTEGER NOT NULL DEFAULT 0,
      "currency" TEXT NOT NULL DEFAULT 'USD',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS "WalletTransaction" (
      "id" TEXT PRIMARY KEY,
      "walletId" TEXT NOT NULL REFERENCES "Wallet"("id") ON DELETE CASCADE,
      "type" "WalletTxType" NOT NULL,
      "status" "WalletTxStatus" NOT NULL DEFAULT 'PENDING',
      "amountCents" INTEGER NOT NULL,
      "balanceAfterCents" INTEGER,
      "provider" TEXT NOT NULL DEFAULT 'WALLET',
      "stripeSessionId" TEXT UNIQUE,
      "stripePaymentIntentId" TEXT UNIQUE,
      "idempotencyKey" TEXT UNIQUE,
      "purchaseId" TEXT,
      "description" TEXT NOT NULL,
      "metadata" JSONB NOT NULL DEFAULT '{}',
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS "WalletTransaction_walletId_createdAt_idx"
      ON "WalletTransaction" ("walletId", "createdAt");
  `);

  // Ensure new enum values exist on pre-existing PostgreSQL databases in autocommit mode
  await pool.query(`ALTER TYPE "ProductType" ADD VALUE IF NOT EXISTS 'APP_TEMPLATE';`);
  await pool.query(`ALTER TYPE "ProductType" ADD VALUE IF NOT EXISTS 'DICTIONARY';`);

  console.log('[Seed] 1. Seeding studio Products (Static SSG Catalog)...');
  const isLiveStripe = Boolean(process.env.STRIPE_SECRET_KEY?.trim().startsWith('sk_live_'));
  const STRIPE_CATALOG_MAP = {
    'sovereign-saas-platform': {
      productId: 'prod_VmQw0XsF2FV2dQ',
      livePriceId: 'price_1UksxNAO0QOuUrzTTmb94Twc',
      sandboxPriceId: 'price_1Uks56AR44Rp25io0VbEcxBY',
    },
    'high-performance-storefront': {
      productId: 'prod_VmQxymUSlLB2oD',
      livePriceId: 'price_1UksxMAO0QOuUrzTvlw3cK1f',
      sandboxPriceId: 'price_1Uks5FAR44Rp25iop0HmNOh0',
    },
    'modular-ui-kit': {
      productId: 'prod_VmQxFwefZ9K7n9',
      livePriceId: 'price_1UksxMAO0QOuUrzTDjax4zUG',
      sandboxPriceId: 'price_1Uks5GAR44Rp25ioM2AnLEJV',
    },
    'architectural-dictionary': {
      productId: 'prod_VmQxDgqvy9DNUo',
      livePriceId: 'price_1UksxMAO0QOuUrzTUIeViJZj',
      sandboxPriceId: 'price_1Uks5HAR44Rp25ione5ogA7T',
    },
    'architecture-cheatsheets': {
      productId: 'prod_VmQxQTNfKkVg02',
      livePriceId: 'price_1UksxMAO0QOuUrzT24TZBoJv',
      sandboxPriceId: 'price_1Uks5IAR44Rp25iomvndpo0q',
    },
    'architecture-audit-consultation': {
      productId: 'prod_VmQxTheBL1bd2L',
      livePriceId: 'price_1UksxMAO0QOuUrzTzrKyul8u',
      sandboxPriceId: 'price_1Uks5JAR44Rp25ioVYOOOnGq',
    },
  } as const;

  const getStripeRefs = (slug: keyof typeof STRIPE_CATALOG_MAP) => {
    const entry = STRIPE_CATALOG_MAP[slug];
    return {
      stripeProductId: entry.productId,
      stripePriceId: isLiveStripe ? entry.livePriceId : entry.sandboxPriceId,
    };
  };

  await prisma.product.upsert({
    where: { slug: 'modular-ui-kit' },
    update: {
      title: 'Modular UI Kit',
      type: 'UI_KIT',
      priceUsd: 29.0,
      description: 'OKLCH · Radix · FSD 2.1. 48 editable components. One coherent engineering language.',
      tier: 'TIER 01 / INTERFACE ENGINEERING',
      badge: 'FIG + TSX',
      version: 'v2.0',
      fileSize: '24.8 MB',
      componentCount: 48,
      features: [
        '48 editable components',
        'OKLCH tokens with gamut mapping',
        'Radix primitives with keyboard navigation',
        'FSD 2.1 architectural slices',
        'Commercial license included',
        'Instant zip download access',
      ],
      artifactKey: 'modular-ui-kit.zip',
      isActive: true,
      ...getStripeRefs('modular-ui-kit'),
    },
    create: {
      id: '4a9b2c3d-1111-4aaa-bbbb-000000000001',
      slug: 'modular-ui-kit',
      title: 'Modular UI Kit',
      type: 'UI_KIT',
      priceUsd: 29.0,
      description: 'OKLCH · Radix · FSD 2.1. 48 editable components. One coherent engineering language.',
      tier: 'TIER 01 / INTERFACE ENGINEERING',
      badge: 'FIG + TSX',
      version: 'v2.0',
      fileSize: '24.8 MB',
      componentCount: 48,
      features: [
        '48 editable components',
        'OKLCH tokens with gamut mapping',
        'Radix primitives with keyboard navigation',
        'FSD 2.1 architectural slices',
        'Commercial license included',
        'Instant zip download access',
      ],
      artifactKey: 'modular-ui-kit.zip',
      isActive: true,
      ...getStripeRefs('modular-ui-kit'),
    },
  });

  await prisma.product.upsert({
    where: { slug: 'architecture-cheatsheets' },
    update: {
      title: 'Architecture Cheatsheets',
      type: 'CHEATSHEET_HIGH_LEVEL',
      priceUsd: 69.0,
      description: 'V8 Internals · Scheduler API · Event loop maps. 24 concise sheets for decisions that scale.',
      tier: 'TIER 02 / SYSTEM ARCHITECTURE',
      badge: 'PDF + MD',
      version: 'v1.4',
      fileSize: '8.2 MB',
      componentCount: 24,
      features: [
        '24 concise architecture sheets',
        'V8 runtime maps & heap memory layout',
        'Scheduler microtask pipelines',
        'Event loop execution diagrams',
        'Commercial license included',
        'Markdown & PDF bundle',
      ],
      artifactKey: 'architecture-cheatsheets.zip',
      isActive: true,
      ...getStripeRefs('architecture-cheatsheets'),
    },
    create: {
      id: '4a9b2c3d-2222-4aaa-bbbb-000000000002',
      slug: 'architecture-cheatsheets',
      title: 'Architecture Cheatsheets',
      type: 'CHEATSHEET_HIGH_LEVEL',
      priceUsd: 69.0,
      description: 'V8 Internals · Scheduler API · Event loop maps. 24 concise sheets for decisions that scale.',
      tier: 'TIER 02 / SYSTEM ARCHITECTURE',
      badge: 'PDF + MD',
      version: 'v1.4',
      fileSize: '8.2 MB',
      componentCount: 24,
      features: [
        '24 concise architecture sheets',
        'V8 runtime maps & heap memory layout',
        'Scheduler microtask pipelines',
        'Event loop execution diagrams',
        'Commercial license included',
        'Markdown & PDF bundle',
      ],
      artifactKey: 'architecture-cheatsheets.zip',
      isActive: true,
      ...getStripeRefs('architecture-cheatsheets'),
    },
  });

  await prisma.product.upsert({
    where: { slug: 'consultation-audit' },
    update: {
      title: 'Consultation & System Audit',
      type: 'CONSULTATION_AUDIT',
      priceUsd: 490.0,
      description: '1-on-1 Deep Dive · V8 Internals · Architecture Review & Scalability Roadmap.',
      tier: 'TIER 03 / DIRECT ADVISORY',
      badge: '1:1 LAB',
      version: 'v1.0',
      fileSize: 'Advisory Session',
      componentCount: 1,
      features: [
        '60-minute synchronous deep-dive audit session',
        'Full codebase architecture review',
        'Bottleneck identification & V8 optimization memo',
        'Actionable execution roadmap with code snippets',
        'Direct async Q&A follow-up access',
      ],
      artifactKey: 'consultation-audit.pdf',
      isActive: true,
    },
    create: {
      id: '4a9b2c3d-3333-4aaa-bbbb-000000000003',
      slug: 'consultation-audit',
      title: 'Consultation & System Audit',
      type: 'CONSULTATION_AUDIT',
      priceUsd: 490.0,
      description: '1-on-1 Deep Dive · V8 Internals · Architecture Review & Scalability Roadmap.',
      tier: 'TIER 03 / DIRECT ADVISORY',
      badge: '1:1 LAB',
      version: 'v1.0',
      fileSize: 'Advisory Session',
      componentCount: 1,
      features: [
        '60-minute synchronous deep-dive audit session',
        'Full codebase architecture review',
        'Bottleneck identification & V8 optimization memo',
        'Actionable execution roadmap with code snippets',
        'Direct async Q&A follow-up access',
      ],
      artifactKey: 'consultation-audit.pdf',
      isActive: true,
    },
  });

  await prisma.product.upsert({
    where: { slug: 'architecture-audit-consultation' },
    update: {
      title: 'Full-Cycle Architecture Audit & Consultation',
      type: 'CONSULTATION_AUDIT',
      priceUsd: 299.0,
      description:
        '3-hour private technical session with Induktr principal systems engineers. Deep profiling of query plans, state bottlenecks, edge caches, and step-by-step remediation roadmap.',
      tier: 'TIER 04 / ENGINEERING CONSULTATION',
      badge: '1-ON-1 / 3H',
      version: 'Live Session',
      fileSize: 'Full Audit Report',
      componentCount: 1,
      features: [
        'Query Plan Profiling',
        'Bottleneck Elimination',
        'Zero-Mock Transition',
        'Executive Roadmap',
      ],
      artifactKey: 'architecture-audit-consultation.pdf',
      isActive: true,
      ...getStripeRefs('architecture-audit-consultation'),
    },
    create: {
      id: '4a9b2c3d-5555-4aaa-bbbb-000000000005',
      slug: 'architecture-audit-consultation',
      title: 'Full-Cycle Architecture Audit & Consultation',
      type: 'CONSULTATION_AUDIT',
      priceUsd: 299.0,
      description:
        '3-hour private technical session with Induktr principal systems engineers. Deep profiling of query plans, state bottlenecks, edge caches, and step-by-step remediation roadmap.',
      tier: 'TIER 04 / ENGINEERING CONSULTATION',
      badge: '1-ON-1 / 3H',
      version: 'Live Session',
      fileSize: 'Full Audit Report',
      componentCount: 1,
      features: [
        'Query Plan Profiling',
        'Bottleneck Elimination',
        'Zero-Mock Transition',
        'Executive Roadmap',
      ],
      artifactKey: 'architecture-audit-consultation.pdf',
      isActive: true,
      ...getStripeRefs('architecture-audit-consultation'),
    },
  });

  await prisma.product.upsert({
    where: { slug: 'sovereign-saas-platform' },
    update: {
      title: 'Sovereign SaaS Starter Platform',
      type: 'APP_TEMPLATE',
      priceUsd: 249.0,
      description:
        'Production-ready turnkey SaaS platform with multi-tenant RBAC, Neon PostgreSQL, Bun Elysia edge runtime, and Tailwind v4. Deploy within 5 minutes with zero cloud vendor lock-in.',
      tier: 'TIER 01 / TURNKEY FULL-STACK APP',
      badge: 'REPO + DEPLOY',
      version: 'v2.4',
      fileSize: '48.2 MB',
      componentCount: 52,
      features: [
        'Next.js 15 & Bun edge runtime',
        'Neon PostgreSQL & Prisma schema',
        'Multi-tenant RBAC & session guards',
        'Tailwind v4 OKLCH token pipeline',
        'HMAC Auth & Stripe Wallet billing',
        'Commercial license included',
      ],
      artifactKey: 'sovereign-saas-platform.zip',
      isActive: true,
      ...getStripeRefs('sovereign-saas-platform'),
    },
    create: {
      id: '4a9b2c3d-6666-4aaa-bbbb-000000000006',
      slug: 'sovereign-saas-platform',
      title: 'Sovereign SaaS Starter Platform',
      type: 'APP_TEMPLATE',
      priceUsd: 249.0,
      description:
        'Production-ready turnkey SaaS platform with multi-tenant RBAC, Neon PostgreSQL, Bun Elysia edge runtime, and Tailwind v4. Deploy within 5 minutes with zero cloud vendor lock-in.',
      tier: 'TIER 01 / TURNKEY FULL-STACK APP',
      badge: 'REPO + DEPLOY',
      version: 'v2.4',
      fileSize: '48.2 MB',
      componentCount: 52,
      features: [
        'Next.js 15 & Bun edge runtime',
        'Neon PostgreSQL & Prisma schema',
        'Multi-tenant RBAC & session guards',
        'Tailwind v4 OKLCH token pipeline',
        'HMAC Auth & Stripe Wallet billing',
        'Commercial license included',
      ],
      artifactKey: 'sovereign-saas-platform.zip',
      isActive: true,
      ...getStripeRefs('sovereign-saas-platform'),
    },
  });

  await prisma.product.upsert({
    where: { slug: 'high-performance-storefront' },
    update: {
      title: 'High-Performance Headless Storefront',
      type: 'APP_TEMPLATE',
      priceUsd: 199.0,
      description:
        'Sub-15ms edge commerce engine with sub-second LCP, optimistic local cart, and Stripe/Wallet/Telegram checkout. Engineered for high conversion rates and zero hydration overhead.',
      tier: 'TIER 01 / E-COMMERCE ENGINE',
      badge: 'REACT + COMMERCE',
      version: 'v3.1',
      fileSize: '36.4 MB',
      componentCount: 38,
      features: [
        'Sub-second LCP edge rendering',
        'Optimistic local cart & state sync',
        'Stripe Wallet & Telegram Stars checkout',
        'Zero hydration drift architecture',
        'Commercial license included',
      ],
      artifactKey: 'high-performance-storefront.zip',
      isActive: true,
      ...getStripeRefs('high-performance-storefront'),
    },
    create: {
      id: '4a9b2c3d-4444-4aaa-bbbb-000000000004',
      slug: 'high-performance-storefront',
      title: 'High-Performance Headless Storefront',
      type: 'APP_TEMPLATE',
      priceUsd: 199.0,
      description:
        'Sub-15ms edge commerce engine with sub-second LCP, optimistic local cart, and Stripe/Wallet/Telegram checkout. Engineered for high conversion rates and zero hydration overhead.',
      tier: 'TIER 01 / E-COMMERCE ENGINE',
      badge: 'REACT + COMMERCE',
      version: 'v3.1',
      fileSize: '36.4 MB',
      componentCount: 38,
      features: [
        'Sub-second LCP edge rendering',
        'Optimistic local cart & state sync',
        'Stripe Wallet & Telegram Stars checkout',
        'Zero hydration drift architecture',
        'Commercial license included',
      ],
      artifactKey: 'high-performance-storefront.zip',
      isActive: true,
      ...getStripeRefs('high-performance-storefront'),
    },
  });

  await prisma.product.upsert({
    where: { slug: 'architectural-dictionary' },
    update: {
      title: 'Induktr Architectural Dictionary',
      type: 'DICTIONARY',
      priceUsd: 39.0,
      description:
        'Induktr Studio engineering terminology & patterns dictionary. Canonical definitions across distributed consensus, V8 memory semantics, FSD 2.1, and cryptographic boundaries.',
      tier: 'TIER 02 / ENGINEERING LEXICON',
      badge: 'MDX + JSON',
      version: 'v1.2',
      fileSize: '6.4 MB',
      componentCount: 140,
      features: [
        '140+ canonical engineering terms & patterns',
        'Distributed consensus & idempotency lexicon',
        'V8 memory & runtime semantics glossary',
        'FSD 2.1 & clean boundary definitions',
        'Searchable MDX & JSON knowledge bundle',
      ],
      artifactKey: 'architectural-dictionary.zip',
      isActive: true,
      ...getStripeRefs('architectural-dictionary'),
    },
    create: {
      id: '4a9b2c3d-7777-4aaa-bbbb-000000000007',
      slug: 'architectural-dictionary',
      title: 'Induktr Architectural Dictionary',
      type: 'DICTIONARY',
      priceUsd: 39.0,
      description:
        'Induktr Studio engineering terminology & patterns dictionary. Canonical definitions across distributed consensus, V8 memory semantics, FSD 2.1, and cryptographic boundaries.',
      tier: 'TIER 02 / ENGINEERING LEXICON',
      badge: 'MDX + JSON',
      version: 'v1.2',
      fileSize: '6.4 MB',
      componentCount: 140,
      features: [
        '140+ canonical engineering terms & patterns',
        'Distributed consensus & idempotency lexicon',
        'V8 memory & runtime semantics glossary',
        'FSD 2.1 & clean boundary definitions',
        'Searchable MDX & JSON knowledge bundle',
      ],
      artifactKey: 'architectural-dictionary.zip',
      isActive: true,
      ...getStripeRefs('architectural-dictionary'),
    },
  });

  console.log('[Seed] 2. Seeding SystemShowcase records...');
  await prisma.systemShowcase.upsert({
    where: { slug: 'autonomous-ai-swarm' },
    update: {
      number: '001',
      category: 'AGENTIC INFRASTRUCTURE',
      title: 'Autonomous AI Swarm',
      tagline: 'Complexity. Orchestrated.',
      description: 'A coordinated agent network that researches, reasons, and executes. One supervisor. Parallel intelligence. Traceable decisions.',
      topology: {
        supervisor: { role: 'SUPERVISOR', context: '128k', status: 'ACTIVE' },
        workers: [
          { id: 'agent-01', name: 'RESEARCH', task: 'gathering', status: 'ONLINE' },
          { id: 'agent-02', name: 'REASONING', task: 'planning', status: 'ONLINE' },
          { id: 'agent-03', name: 'EXECUTION', task: 'running', status: 'ONLINE' },
          { id: 'agent-04', name: 'VALIDATION', task: 'passing', status: 'ONLINE' },
        ],
        legend: ['EVENT BUS', 'SHARED CONTEXT'],
      },
      metrics: { fps: 60, latency: '18ms', activeAgents: 8 },
      recentLog: '[14:32:08] task.complete → deliverable.ready',
      sortOrder: 1,
      isActive: true,
    },
    create: {
      slug: 'autonomous-ai-swarm',
      number: '001',
      category: 'AGENTIC INFRASTRUCTURE',
      title: 'Autonomous AI Swarm',
      tagline: 'Complexity. Orchestrated.',
      description: 'A coordinated agent network that researches, reasons, and executes. One supervisor. Parallel intelligence. Traceable decisions.',
      topology: {
        supervisor: { role: 'SUPERVISOR', context: '128k', status: 'ACTIVE' },
        workers: [
          { id: 'agent-01', name: 'RESEARCH', task: 'gathering', status: 'ONLINE' },
          { id: 'agent-02', name: 'REASONING', task: 'planning', status: 'ONLINE' },
          { id: 'agent-03', name: 'EXECUTION', task: 'running', status: 'ONLINE' },
          { id: 'agent-04', name: 'VALIDATION', task: 'passing', status: 'ONLINE' },
        ],
        legend: ['EVENT BUS', 'SHARED CONTEXT'],
      },
      metrics: { fps: 60, latency: '18ms', activeAgents: 8 },
      recentLog: '[14:32:08] task.complete → deliverable.ready',
      sortOrder: 1,
      isActive: true,
    },
  });

  await prisma.systemShowcase.upsert({
    where: { slug: 'high-throughput-graphql' },
    update: {
      number: '002',
      category: 'DATA PLANE',
      title: 'High-Throughput GraphQL',
      tagline: 'Persisted queries. Batched resolvers. A data layer built to stay ahead of demand.',
      description: 'Persisted queries. Batched resolvers. A data layer built to stay ahead of demand.',
      topology: {
        layers: ['QUERY', 'RESOLVER', 'CACHE'],
        pipeline: ['persisted_document', 'dataloader_batch', 'l1_l2_cache'],
      },
      metrics: { fps: 60, p95Latency: '12ms P95', throughputRps: 45000 },
      recentLog: '[14:32:10] batch.resolved 128 keys in 1.4ms',
      sortOrder: 2,
      isActive: true,
    },
    create: {
      slug: 'high-throughput-graphql',
      number: '002',
      category: 'DATA PLANE',
      title: 'High-Throughput GraphQL',
      tagline: 'Persisted queries. Batched resolvers. A data layer built to stay ahead of demand.',
      description: 'Persisted queries. Batched resolvers. A data layer built to stay ahead of demand.',
      topology: {
        layers: ['QUERY', 'RESOLVER', 'CACHE'],
        pipeline: ['persisted_document', 'dataloader_batch', 'l1_l2_cache'],
      },
      metrics: { fps: 60, p95Latency: '12ms P95', throughputRps: 45000 },
      recentLog: '[14:32:10] batch.resolved 128 keys in 1.4ms',
      sortOrder: 2,
      isActive: true,
    },
  });

  await prisma.systemShowcase.upsert({
    where: { slug: 'omnichannel-sync' },
    update: {
      number: '003',
      category: 'EVENT DELIVERY',
      title: 'Omnichannel Sync',
      tagline: 'One event stream. Every touchpoint aligned. Idempotent delivery without duplicate actions.',
      description: 'One event stream. Every touchpoint aligned. Idempotent delivery without duplicate actions.',
      topology: {
        eventSource: 'order.paid',
        targets: [
          { channel: 'TELEGRAM', status: 'SYNCED', latency: '14ms' },
          { channel: 'WEB + CRM', status: 'SYNCED', latency: '21ms' },
        ],
      },
      metrics: { fps: 60, syncLatency: '21ms SYNC', deliveryRate: '99.99%' },
      recentLog: '[14:32:11] event.dispatched order.paid → 2 targets',
      sortOrder: 3,
      isActive: true,
    },
    create: {
      slug: 'omnichannel-sync',
      number: '003',
      category: 'EVENT DELIVERY',
      title: 'Omnichannel Sync',
      tagline: 'One event stream. Every touchpoint aligned. Idempotent delivery without duplicate actions.',
      description: 'One event stream. Every touchpoint aligned. Idempotent delivery without duplicate actions.',
      topology: {
        eventSource: 'order.paid',
        targets: [
          { channel: 'TELEGRAM', status: 'SYNCED', latency: '14ms' },
          { channel: 'WEB + CRM', status: 'SYNCED', latency: '21ms' },
        ],
      },
      metrics: { fps: 60, syncLatency: '21ms SYNC', deliveryRate: '99.99%' },
      recentLog: '[14:32:11] event.dispatched order.paid → 2 targets',
      sortOrder: 3,
      isActive: true,
    },
  });

  console.log('[Seed] 3. Seeding founder User and zero-balance Wallet...');
  const founderUserId = 'c3d79e60-9ff1-4a7b-a367-27b596dbcf41';
  let founderUser = await prisma.user.findFirst({
    where: {
      OR: [
        { id: founderUserId },
        { telegramId: '123456789' },
        { email: 'alex@orbit.build' },
      ],
    },
  });

  if (!founderUser) {
    founderUser = await prisma.user.upsert({
      where: { id: founderUserId },
      update: {},
      create: {
        id: founderUserId,
        telegramId: '123456789',
        username: 'alexmorgan',
        firstName: 'Alex Morgan',
        email: 'alex@orbit.build',
        role: 'CLIENT',
      },
    });
  }

  await prisma.wallet.upsert({
    where: { userId: founderUser.id },
    update: {},
    create: {
      userId: founderUser.id,
      balanceCents: 0,
      lifetimeDepositedCents: 0,
      lifetimeSpentCents: 0,
      currency: 'USD',
    },
  });

  console.log('[Seed] Database seeding completed successfully.');
  await prisma.$disconnect();
  await pool.end();
}

main().catch((e) => {
  console.error('[Seed Error]', e);
  process.exit(1);
});
