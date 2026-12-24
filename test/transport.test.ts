import { describe, expect, it } from 'vitest';
import { BleTransport } from '../src/ble/transport';
import { fakeAmp } from './fake-amp';

const connected = async () => {
  const amp = fakeAmp({ silent: true });
  const t = new BleTransport(amp.device, { onRx() {}, onTx() {}, onInfo() {}, onDisconnect() {} });
  await t.connect();
  return { t, writes: amp.writes };
};

describe('BleTransport.write', () => {
  it('sends nothing the guard refuses', async () => {
    const { t, writes } = await connected();
    t.guard = (b) => {
      if (b[0] === 1) throw new Error('blocked');
    };
    expect(() => t.write(Uint8Array.of(1))).toThrow('blocked');
    await t.write(Uint8Array.of(2)); // would go out after anything queued before it
    expect(writes).toEqual([Uint8Array.of(2)]);
  });
  it('splits a message into 20-byte pieces and finishes it before the next one', async () => {
    const { t, writes } = await connected();
    await Promise.all([t.write(new Uint8Array(22).fill(1)), t.write(new Uint8Array(22).fill(2))]);
    expect(writes.map((w) => [w[0], w.length])).toEqual([
      [1, 20],
      [1, 2],
      [2, 20],
      [2, 2],
    ]);
  });
});
