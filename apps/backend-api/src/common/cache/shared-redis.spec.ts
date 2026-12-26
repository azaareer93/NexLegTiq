import { EventEmitter } from 'node:events';

import { SharedRedis } from './shared-redis';

/** A SharedRedis around a stand-in client, without opening a connection. */
function withClient(client: object): SharedRedis {
  return Object.assign(Object.create(SharedRedis.prototype) as SharedRedis, { client });
}

describe('SharedRedis boot wait (D-269)', () => {
  it('should not wait when the connection is already up', async () => {
    await expect(withClient({ status: 'ready' }).onModuleInit()).resolves.toBeUndefined();
  });

  it('should wait for the connection, and boot anyway as soon as Redis refuses it', async () => {
    const connecting = Object.assign(new EventEmitter(), { status: 'connecting' });
    const ready = withClient(connecting).onModuleInit();
    connecting.emit('ready');
    await expect(ready).resolves.toBeUndefined();

    const refused = Object.assign(new EventEmitter(), { status: 'connecting' });
    const down = withClient(refused).onModuleInit();
    refused.emit('error', new Error('ECONNREFUSED'));
    await expect(down).resolves.toBeUndefined();
  });
});
