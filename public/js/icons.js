// Pickup badges for the HUD: original cartoon drawings with one thick outline style.
const INK = '#1a1c3b';
const at = (x, y, turn, body, scale = 1) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${scale})">${body}</g>`;
const ring = (n, draw) => Array.from({ length: n }, (_, i) => draw((i * 360) / n)).join('');
const shine = (d) => `<path d="${d}" fill="none" stroke="#fff" stroke-width="5" opacity=".75"/>`;

const rocket = `
  <path d="M-9 26Q0 58 9 26Z" fill="#ffc21a"/>
  <path d="M-10 8L-23 28L-10 25ZM10 8L23 28L10 25Z" fill="#e8322b"/>
  <path d="M-11 27V-10Q-10 -30 0 -40Q10 -30 11 -10V27Z" fill="#f4f7ff"/>
  <path d="M-11 -12Q-9 -31 0 -40Q9 -31 11 -12Z" fill="#ff4b3a"/>
  <circle cy="3" r="5" fill="#39b6ff"/>`;
const bullet = `
  <path d="M-10 26V-8Q-8 -26 0 -34Q8 -26 10 -8V26Z" fill="#ffc21a"/>
  <path d="M-10 -8Q-8 -26 0 -34Q8 -26 10 -8Z" fill="#ff8a1f"/>
  <path d="M-12 26H12V34H-12Z" fill="#d98a00"/>`;
const snowball = `
  <path d="M-16 -7Q-12 -19 0 -18Q13 -19 17 -7Q22 4 14 13Q4 21 -7 17Q-20 14 -18 2Z" fill="#f4fdff"/>
  <path d="M14 -4Q17 6 9 12Q0 17 -8 13Q8 11 14 -4Z" fill="#8fdcff" stroke="none"/>`;
const star = '<path d="M0 -20L6 -7L20 -5L10 5L12 19L0 12L-12 19L-10 5L-20 -5L-6 -7Z" fill="#ffd12e"/>';
const ball = `<circle r="17" fill="#2f7a6b"/><path d="M-9 -4Q-7 -10 -1 -11" fill="none" stroke="#fff" stroke-width="5"/>`;
const dynamite = `<rect x="-11" y="-32" width="22" height="64" rx="5" fill="#f23d34"/><path d="M-11 -19H11M-11 19H11" stroke-width="4"/>`;

const art = {
  heavy: at(66, 64, 62, `
    <path d="M-15 40Q-34 48 -24 58Q-12 52 -10 62Q0 72 10 62Q12 52 24 58Q34 48 15 40Z" fill="#ff9d1f"/>
    <path d="M-17 20L-36 40V14L-20 2ZM17 20L36 40V14L20 2Z" fill="#ff4b3a"/>
    <path d="M-23 36V-16Q-20 -42 0 -54Q20 -42 23 -16V36Z" fill="#6cc832"/>
    <path d="M-23 -16Q-22 -24 -18 -32H18Q22 -24 23 -16ZM-23 24H23V36H-23Z" fill="#e8f03c"/>
    <path d="M-10 -46Q-6 -51 0 -54Q6 -51 10 -46Z" fill="#ff4b3a"/>
    <circle cy="4" r="14" fill="${INK}"/>
    ${ring(3, (a) => `<path transform="translate(0 4) rotate(${a})" d="M-6 -10Q0 -13 6 -10L2 -3H-2Z" fill="#ffe93b" stroke="none"/>`)}`, 0.92),
  rocket: at(35, 76, 32, rocket, 0.88) + at(93, 80, 32, rocket, 0.88) + at(66, 48, 32, rocket, 1.02),
  frost: `
    <path d="M10 104Q14 58 38 34L50 46Q28 66 22 108Z" fill="#bfeeff" stroke-width="4"/>
    <path d="M14 108Q34 66 74 52L80 70Q46 78 26 114Z" fill="#bfeeff" stroke-width="4"/>
    <path d="M20 114Q48 88 78 86L78 102Q52 102 30 120Z" fill="#bfeeff" stroke-width="4"/>`
    + at(48, 32, 0, snowball) + at(88, 56, 0, snowball, 1.25) + at(88, 96, 0, snowball, 0.95),
  burst: at(32, 74, 20, bullet) + at(64, 60, 20, bullet, 1.12) + at(98, 74, 20, bullet),
  minigun: at(60, 68, -38, `
    <path d="M-20 14L-12 42H4L2 14Z" fill="#4c5578"/>
    <rect x="-46" y="-21" width="42" height="42" rx="11" fill="#7ed032"/>
    <rect x="-34" y="-21" width="11" height="42" fill="#ffc21a"/>
    <rect x="-4" y="-17" width="54" height="11" rx="2" fill="#aeb8d6"/>
    <rect x="-4" y="-6" width="54" height="12" rx="2" fill="#d7def2"/>
    <rect x="-4" y="6" width="54" height="11" rx="2" fill="#8a94b8"/>
    <rect x="22" y="-21" width="10" height="42" rx="3" fill="#4c5578"/>
    <path d="M56 -14L67 -20M58 0H72M56 14L67 20" fill="none" stroke="#ffc21a" stroke-width="7"/>`),
  mine: `
    <path d="M14 84L30 60H98L114 84L104 100H24Z" fill="#4c5578"/>
    <path d="M24 78L38 56H90L104 78Z" fill="#7ed032"/>
    <path d="M46 56Q48 32 64 32Q80 32 82 56Z" fill="#ff3b30"/>
    ${shine('M56 48Q57 41 63 39')}
    <path d="M64 21V9M38 28L29 19M90 28L99 19" stroke="#ff3b30" stroke-width="7"/>
    <circle cx="42" cy="89" r="4" fill="#ffc21a" stroke="none"/><circle cx="64" cy="89" r="4" fill="#ffc21a" stroke="none"/><circle cx="86" cy="89" r="4" fill="#ffc21a" stroke="none"/>`,
  orbit: ring(8, (a) => `<path transform="translate(64 64) rotate(${a})" d="M-13 -28L0 -59L13 -28Z" fill="#eef2ff"/>`)
    + `<circle cx="64" cy="64" r="34" fill="#5a3fd0"/>
    <path d="M43 52L58 59M85 52L70 59" stroke-width="7"/>
    <circle cx="53" cy="65" r="6" fill="#fff" stroke="none"/><circle cx="75" cy="65" r="6" fill="#fff" stroke="none"/>
    <path d="M50 81Q64 73 78 81" fill="none" stroke="#fff" stroke-width="5"/>`,
  sticky: at(60, 70, 0, at(-24, 4, -8, dynamite) + at(24, 4, 8, dynamite) + at(0, 0, 0, dynamite, 1.08) + `
    <rect x="-40" y="-8" width="80" height="20" rx="6" fill="#ffc21a"/>
    <path d="M0 -35Q2 -52 20 -50" fill="none"/>`)
    + ring(8, (a) => `<path transform="translate(88 19) rotate(${a})" d="M0 -5V-13" stroke="#ff8a1f" stroke-width="5"/>`)
    + '<circle cx="88" cy="19" r="5" fill="#fff" stroke="none"/>',
  cannon: `
    <path d="M57 70Q66 18 92 24Q112 30 112 84" fill="none" stroke="#fff" stroke-width="7"/>
    ${ring(5, (a) => `<path transform="translate(42 84) rotate(${a / 2.4 - 42})" d="M-9 -20L0 -50L9 -20Z" fill="#ffc21a"/>`)}
    ${ring(5, (a) => `<path transform="translate(112 100) rotate(${a / 2.4 - 72})" d="M-6 -4L0 -22L6 -4Z" fill="#ffc21a" stroke-width="4"/>`)}`
    + at(40, 100, 24, '<path d="M-22 40V-20H22V40Z" fill="#4c5578"/><rect x="-27" y="-28" width="54" height="15" rx="5" fill="#6a7499"/>')
    + at(67, 38, 0, ball, 1.05) + at(101, 32, 0, ball, 0.7),
  shield: `
    <defs><linearGradient id="r" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7f8bff"/><stop offset=".25" stop-color="#4fd8f5"/><stop offset=".5" stop-color="#63e08a"/><stop offset=".72" stop-color="#ffe04d"/><stop offset="1" stop-color="#ff6f7d"/></linearGradient></defs>
    <circle cx="64" cy="64" r="47" fill="url(#r)"/>
    ${shine('M30 48Q36 34 49 28')}`
    + at(65, 66, -8, star, 1.45) + at(24, 82, 12, star, 0.62) + at(99, 28, -12, star, 0.72) + at(98, 98, 10, star, 0.55),
  decoy: at(66, 66, 8, `
    <path d="M-46 -34L-34 -46V46L-46 34Z" fill="#a92b31"/>
    <rect x="-36" y="-46" width="84" height="92" rx="9" fill="#ff5b45"/>
    <rect x="-23" y="-32" width="58" height="62" fill="#ffe81f"/>
    <path d="M-13 -24L22 -25L30 -11L27 5L16 11L15 23H-3L-5 12L-16 5L-19 -11Z" fill="#1466e0" stroke-width="4"/>
    <path d="M-11 -9L1 -6L-2 4L-11 2ZM23 -9L11 -6L14 4L23 2Z" fill="#ffe81f" stroke="none"/>
    <path d="M0 17H12" stroke="#ffe81f" stroke-width="3"/>`),
  sentry: `
    <path d="M46 78L52 116H70L66 78Z" fill="#ffc21a"/><path d="M50 90H68M52 102H69" stroke-width="4"/>
    <path d="M64 30V54" stroke-width="10"/>
    <circle cx="72" cy="68" r="27" fill="#4fc433"/>
    ${at(48, 78, -24, `
      <rect x="-34" y="-17" width="42" height="11" rx="2" fill="#d7def2"/><rect x="-34" y="-6" width="42" height="12" rx="2" fill="#aeb8d6"/><rect x="-34" y="6" width="42" height="11" rx="2" fill="#8a94b8"/>
      <rect x="-24" y="-21" width="10" height="42" rx="3" fill="#4c5578"/><rect x="4" y="-21" width="10" height="42" rx="3" fill="#4c5578"/>`)}
    <path d="M62 24L8 12L6 26L62 32ZM66 24L120 10L123 24L66 32Z" fill="#e4e7ee"/>
    <path d="M60 30L38 44L50 50L68 32ZM66 26L82 6L93 13L70 32Z" fill="#c3c8d6"/>
    <circle cx="65" cy="28" r="7" fill="#4c5578"/>
    ${shine('M80 52Q88 56 90 64')}`,
};

function image(body) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 128 128"><g stroke="${INK}" stroke-width="6" stroke-linejoin="round" stroke-linecap="round">${body}</g></svg>`;
  const img = new Image();
  img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
  img.alt = '';
  return img;
}

export const icons = Object.fromEntries(Object.entries(art).map(([kind, body]) => [kind, image(body)]));
