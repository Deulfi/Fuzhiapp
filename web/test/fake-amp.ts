import { AUTH_PASS, authChallenge, authResponse, isAuthPass } from '../src/protocol/auth';
import { FLAG_EXPECT_RESPONSE, Op, concat, encodeRaw, splitExactFrames } from '../src/protocol/frame';
import { FunctionId } from '../src/protocol/info';

/** Reply payloads just good enough to connect: no target info, no public settings. */
const emptyAnswer = (op: number, _payload: Uint8Array): Uint8Array => (op === Op.GetSysInfo ? Uint8Array.of(FunctionId.Public) : new Uint8Array());

/**
 * An amp as Web Bluetooth shows it: GATT, the login of docs/PROTOCOL.md §4, then a reply to every command
 * that wants one, with the payload from `answer`. A `silent` amp takes everything and never answers.
 */
export function fakeAmp({ name = 'Amp', silent = false, answer = emptyAnswer } = {}) {
  /** Every write as it arrives. */
  const writes: Uint8Array[] = [];
  let connected = false;
  let loggedIn = false;
  let received: Uint8Array = new Uint8Array();

  const notifyChar = Object.assign(new EventTarget(), {
    value: undefined as DataView | undefined,
    properties: { notify: true },
    startNotifications: async () => {},
  });
  /** Notify the app of these bytes. */
  const send = (b: Uint8Array) =>
    setTimeout(() => {
      if (!connected) return;
      notifyChar.value = new DataView(Uint8Array.from(b).buffer);
      notifyChar.dispatchEvent(new Event('characteristicvaluechanged'));
    });

  const receive = async (b: Uint8Array) => {
    if (!connected) throw new Error('GATT Server is disconnected');
    writes.push(b);
    if (silent) return;
    if (!loggedIn) {
      if (isAuthPass(b)) send(authChallenge(new Uint8Array(16)));
      else if (b[0] === 0x00) send(authResponse(b.subarray(1)));
      else {
        loggedIn = true;
        send(AUTH_PASS);
      }
      return;
    }
    received = concat(received, b);
    const frames = splitExactFrames(received);
    if (!frames) return; // the rest follows in the next write
    received = new Uint8Array();
    for (const f of frames) {
      if (f.flags & FLAG_EXPECT_RESPONSE) send(encodeRaw(0x00, f.opcode, concat(Uint8Array.of(0, f.params[0]!), answer(f.opcode, f.params.subarray(1)))));
    }
  };
  const writeChar = { properties: { writeWithoutResponse: true }, writeValueWithoutResponse: receive };

  /** The link drops: out of range, or the amp restarts. */
  const drop = () => {
    if (!connected) return;
    connected = loggedIn = false;
    device.dispatchEvent(new Event('gattserverdisconnected'));
  };
  const service = { getCharacteristic: async (uuid: string) => (uuid.startsWith('0000ae01') ? writeChar : notifyChar) };
  const gatt = {
    get connected() {
      return connected;
    },
    connect: async () => {
      connected = true;
      return { getPrimaryService: async () => service };
    },
    disconnect: drop,
  };
  const device = Object.assign(new EventTarget(), { id: name, name, gatt });
  return { device: device as unknown as BluetoothDevice, writes, send, drop };
}
