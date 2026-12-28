import { Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { InboundEmailReceipt } from '@nexlegtiq/shared-contracts';
import type { Request } from 'express';

import { InboundEmailReceiver } from './inbound-email.receiver';
import { Public } from '../../common/auth/public.decorator';

/**
 * Mailgun EU Routes post every message for `*@<INBOUND_EMAIL_DOMAIN>` here (MVP-198, D-300). Public: the signature in
 * the post is the credential. Rate-limited on its own (the provider posts from a few addresses). 404 while intake is off.
 */
@ApiTags('inbound-email')
@Public()
@Controller('inbound-email')
export class InboundEmailController {
  constructor(private readonly receiver: InboundEmailReceiver) {}

  @Post('mailgun')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data', 'application/x-www-form-urlencoded')
  @ApiOperation({
    summary:
      'Mailgun forward(): signed (bad → 401 AUTH-003), no file address → 406 EXT-003, 202 with the emails recorded',
  })
  receive(@Req() req: Request): Promise<InboundEmailReceipt> {
    return this.receiver.receive(req);
  }
}
