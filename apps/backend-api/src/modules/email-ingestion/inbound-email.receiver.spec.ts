import { Readable } from 'node:stream';

import type { Request } from 'express';
import type { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';

import { InboundEmailReceiver } from './inbound-email.receiver';
import type { ReplayGuard } from './replay-guard';
import type { RequestContext } from '../../common/context/request-context';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import type { QueueProducer } from '../../common/queue/queue-producer';
import type { StorageService } from '../../common/storage/storage.service';
import type { TenantRunner } from '../../common/tenancy/tenant-runner';
import type { AppConfig } from '../../config/app-config';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';

describe('InboundEmailReceiver', () => {
  it('should answer 404 without reading the message while intake is switched off', async () => {
    const prisma = { unscoped: jest.fn() };
    const receiver = new InboundEmailReceiver(
      {} as ClsService<RequestContext>,
      { inboundEmail: null } as unknown as AppConfig,
      prisma as unknown as PrismaService,
      {} as TenantRunner,
      {} as UnitOfWork,
      {} as StorageService,
      {} as QueueProducer,
      {} as ReplayGuard,
      { setContext: () => undefined } as unknown as PinoLogger,
    );
    const req = Object.assign(Readable.from([Buffer.from('signature=x')]), {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    }) as unknown as Request;
    await expect(receiver.receive(req)).rejects.toBeInstanceOf(ResourceNotFoundException);
    expect(prisma.unscoped).not.toHaveBeenCalled();
  });
});
