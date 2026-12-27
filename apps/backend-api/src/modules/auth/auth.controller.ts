import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCookieAuth,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AcceptInviteRequestSchema,
  AuthSessionSchema,
  InvitePreviewRequestSchema,
  InvitePreviewSchema,
  LoginRequestSchema,
  RegisterRequestSchema,
  ResendVerificationRequestSchema,
  VerifyEmailRequestSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AcceptInviteRequest,
  AuthSession,
  InvitePreview,
  InvitePreviewRequest,
  LoginRequest,
  RegisterRequest,
  ResendVerificationRequest,
  VerifyEmailRequest,
} from '@nexlegtiq/shared-contracts';
import type { Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';

import { AuthService } from './auth.service';
import type { IssuedSession } from './auth.service';
import { assertCookieRequestOrigin } from './csrf';
import { InvitationAcceptService } from './invitation-accept.service';
import { REFRESH_COOKIE, refreshCookieOptions } from './refresh-token';
import { SignupService } from './signup.service';
import { Public } from '../../common/auth/public.decorator';
import type { ClientInfo } from '../../common/context/client-info';
import { clientFromRequest } from '../../common/context/client-info';
import type { RequestContext } from '../../common/context/request-context';
import { AppException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { AppConfig } from '../../config/app-config';

const MINUTE_MS = 60_000;
/** Refusals that mean the cookie is dead; any other error (CSRF, rate limit, outage) leaves it alone. */
const DEAD_COOKIE_CODES = new Set(['AUTH-004', 'AUTH-005', 'AUTH-006', 'AUTH-010']);

/**
 * `/api/v1/auth` — signup, email verification, invitations, login, refresh, logout (auth-rbac.md, Flows; D-050, D-053,
 * D-055, D-083, D-134).
 */
@ApiTags('auth')
@Public()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly signup: SignupService,
    private readonly invitations: InvitationAcceptService,
    private readonly config: AppConfig,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 5, ttl: MINUTE_MS } })
  @ApiOperation({
    summary:
      'Sign up an office and its manager; logs in like /auth/login (409 RES-002 if the email exists)',
  })
  @ApiZodBody(RegisterRequestSchema)
  @ApiZodResponse(201, AuthSessionSchema)
  async register(
    @Body(new ZodValidationPipe(RegisterRequestSchema)) body: RegisterRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    return this.respond(await this.signup.register(body, this.client(req)), res);
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: MINUTE_MS } })
  @ApiOperation({
    summary:
      'Confirm the signup email with the token from the link (410 RES-004 if invalid, used or expired)',
  })
  @ApiZodBody(VerifyEmailRequestSchema)
  @ApiNoContentResponse({ description: 'Email verified' })
  async verifyEmail(
    @Body(new ZodValidationPipe(VerifyEmailRequestSchema)) body: VerifyEmailRequest,
    @Req() req: Request,
  ): Promise<void> {
    await this.signup.verifyEmail(body, this.client(req));
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 3, ttl: MINUTE_MS } })
  @ApiOperation({
    summary:
      'Send a new email verification link; always 202, whether or not the email has an account',
  })
  @ApiZodBody(ResendVerificationRequestSchema)
  @ApiAcceptedResponse({ description: 'Accepted (an email is sent only to an unverified account)' })
  async resendVerification(
    @Body(new ZodValidationPipe(ResendVerificationRequestSchema)) body: ResendVerificationRequest,
    @Req() req: Request,
  ): Promise<void> {
    await this.signup.resendVerification(body, this.client(req));
  }

  @Post('invites/preview')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: MINUTE_MS } })
  @ApiOperation({
    summary:
      'Preview an invitation from its link (410 RES-004 if invalid, used, revoked or expired)',
  })
  @ApiZodBody(InvitePreviewRequestSchema)
  @ApiZodResponse(200, InvitePreviewSchema)
  invitePreview(
    @Body(new ZodValidationPipe(InvitePreviewRequestSchema)) body: InvitePreviewRequest,
  ): Promise<InvitePreview> {
    return this.invitations.preview(body.token);
  }

  @Post('accept-invite')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 5, ttl: MINUTE_MS } })
  @ApiOperation({
    summary:
      'Accept an invitation: creates the user and logs in like /auth/login (410 RES-004 if the link is invalid)',
  })
  @ApiZodBody(AcceptInviteRequestSchema)
  @ApiZodResponse(201, AuthSessionSchema)
  async acceptInvite(
    @Body(new ZodValidationPipe(AcceptInviteRequestSchema)) body: AcceptInviteRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    return this.respond(await this.invitations.accept(body, this.client(req)), res);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: MINUTE_MS } })
  @ApiOperation({
    summary: 'Sign in; returns an access token and sets the httpOnly refresh cookie',
  })
  @ApiZodBody(LoginRequestSchema)
  @ApiZodResponse(200, AuthSessionSchema)
  async login(
    @Body(new ZodValidationPipe(LoginRequestSchema)) body: LoginRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    return this.respond(await this.auth.login(body, this.client(req)), res);
  }

  @Post('refresh')
  @ApiCookieAuth('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: MINUTE_MS } })
  @ApiOperation({
    summary:
      'Rotate the refresh cookie and get a new access token (needs Origin + X-Requested-With)',
  })
  @ApiZodResponse(200, AuthSessionSchema)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    assertCookieRequestOrigin(req.headers, [this.config.officeOrigin]);
    try {
      return this.respond(await this.auth.refresh(this.cookie(req), this.client(req)), res);
    } catch (error) {
      if (error instanceof AppException && DEAD_COOKIE_CODES.has(error.code)) {
        res.clearCookie(REFRESH_COOKIE, refreshCookieOptions());
      }
      throw error;
    }
  }

  @Post('logout')
  @ApiCookieAuth('refresh')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: MINUTE_MS } })
  @ApiOperation({
    summary:
      'Revoke the session family and clear the refresh cookie (needs Origin + X-Requested-With)',
  })
  @ApiNoContentResponse({ description: 'Signed out (also when there was no live session)' })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    assertCookieRequestOrigin(req.headers, [this.config.officeOrigin]);
    await this.auth.logout(this.cookie(req), this.client(req));
    res.clearCookie(REFRESH_COOKIE, refreshCookieOptions());
  }

  private respond(issued: IssuedSession, res: Response): AuthSession {
    res.cookie(REFRESH_COOKIE, issued.refreshToken, refreshCookieOptions(issued.refreshExpiresAt));
    return issued.session;
  }

  private cookie(req: Request): string | undefined {
    const value: unknown = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
    return typeof value === 'string' ? value : undefined;
  }

  private client(req: Request): ClientInfo {
    return clientFromRequest(req, this.cls.isActive() ? this.cls.getId() : null);
  }
}
