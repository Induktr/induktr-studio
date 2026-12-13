import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { GqlExecutionContext } from '@nestjs/graphql';
import { AuthService } from './auth.service';

@Injectable()
export class OptionalSessionGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const gqlCtx = GqlExecutionContext.create(context);
    const req = gqlCtx.getContext()?.req || context.switchToHttp()?.getRequest?.();

    if (req && !req.user) {
      const authHeader = req.headers?.authorization;
      if (typeof authHeader === 'string') {
        const user = await this.authService.resolveSessionUser(authHeader);
        if (user) {
          req.user = user;
        }
      }
    }

    return true;
  }
}
