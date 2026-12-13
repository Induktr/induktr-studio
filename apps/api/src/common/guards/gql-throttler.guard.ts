import { type ExecutionContext, Injectable } from '@nestjs/common';
import { GqlExecutionContext } from '@nestjs/graphql';
import { ThrottlerGuard } from '@nestjs/throttler';

@Injectable()
export class GqlThrottlerGuard extends ThrottlerGuard {
  protected override getRequestResponse(context: ExecutionContext): {
    req: Record<string, unknown>;
    res: Record<string, unknown>;
  } {
    const gqlCtx = GqlExecutionContext.create(context);
    const ctx = gqlCtx.getContext<{
      req?: Record<string, unknown>;
      res?: Record<string, unknown>;
    }>();

    if (ctx && ctx.req) {
      const safeRes: Record<string, unknown> = { ...(ctx.res ?? {}) };
      if (typeof safeRes.header !== 'function') {
        safeRes.header = () => safeRes;
      }
      if (typeof safeRes.setHeader !== 'function') {
        safeRes.setHeader = () => safeRes;
      }
      return { req: ctx.req, res: safeRes };
    }

    return super.getRequestResponse(context);
  }
}
