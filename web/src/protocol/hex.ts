export const hexByte = (b: number): string => b.toString(16).padStart(2, '0');

export function toHex(bytes: Uint8Array, sep = ' '): string {
  return Array.from(bytes, hexByte).join(sep);
}

/** Accepts spaces, colons, commas and dashes as separators. */
export function fromHex(text: string): Uint8Array {
  const clean = text.replace(/[\s:,-]/g, '').replace(/^0x/i, '');
  if (clean.length % 2 !== 0 || /[^0-9a-f]/i.test(clean)) {
    throw new SyntaxError(`invalid hex: "${text}"`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** ASCII text, with non-printable bytes as '.'. */
export const toAscii = (bytes: Uint8Array): string => String.fromCharCode(...bytes).replace(/[^ -~]/g, '.');
