// A fixed palette bounds the number of chassis geometries cached by a client.
export const PAINTS = {
  Team: null,
  Mango: 0xff9518,
  Mint: 0x14caaa,
  Lime: 0xb0df22,
  Pink: 0xff459e,
  Pearl: 0xf7f8ff,
  Carbon: 0x353950,
};
export const DESIGNS = ['Classic', 'Rally', 'Turbo'];
export const EMOTES = [
  ['👋', 'Hi!'],
  ['👍', 'Nice!'],
  ['😂', 'Haha!'],
  ['😅', 'Oops!'],
  ['🚩', 'Help!'],
  ['🏆', 'GG!'],
];
export const EMOTE_MS = 2500;
export const DECAL_SIZE = 48;
const pixelLength = (DECAL_SIZE * DECAL_SIZE * 4 * 4) / 3;

// Only a fixed square of RGBA pixels can cross the wire. Clients never fetch
// arbitrary URLs or open other players' source files.
export function cleanLook(input) {
  const image = input?.image;
  return {
    paint: typeof input?.paint === 'string' && Object.hasOwn(PAINTS, input.paint) ? input.paint : 'Team',
    design: DESIGNS.includes(input?.design) ? input.design : 'Classic',
    mode: input?.mode === 'wrap' ? 'wrap' : 'sticker',
    image:
      typeof image === 'string' && image.length === pixelLength && /^[A-Za-z0-9+/]+$/.test(image) ? image : '',
  };
}
