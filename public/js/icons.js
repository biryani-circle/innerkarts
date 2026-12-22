// Badge pictures, rendered from the weapon models by npm run icons.
import { WEAPON_LIST } from '/shared/weapons.js';

export const icons = Object.fromEntries(WEAPON_LIST.map((kind) => {
  const img = new Image();
  img.src = `/icons/${kind}.png`;
  img.alt = '';
  return [kind, img];
}));
