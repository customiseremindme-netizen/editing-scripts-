/**
 * Colour themes. The store, admin, emails, invoice, browser icon and payment window all read from here.
 * bg to two are for dark areas, paper to paperTwo for light ones. "hot" is the button colour and hotInk the text on it.
 */
export const THEMES = {
  marigold: {
    name: 'Wine and marigold', bg: '#3a0a1f', bg2: '#4b112b', card: '#5c1a37', line: '#fff0ec2e', text: '#fff3ee', mute: '#e6bcc8', hot: '#ffb52e', hotInk: '#33071a', two: '#ffc65a', chip: '#33071a', chipInk: '#ffffff',
    paper: '#ffe9e4', paperCard: '#ffffff', ink: '#33071a', inkMute: '#7a4557', inkLine: '#33071a29', paperTwo: '#a8123f',
  },
  coral: {
    name: 'Plum and coral', bg: '#270b3c', bg2: '#361350', card: '#451c64', line: '#fff1ec2b', text: '#fff4ef', mute: '#cfb6dd', hot: '#ff7f5c', hotInk: '#270b3c', two: '#ff9c80', chip: '#270b3c', chipInk: '#ffffff',
    paper: '#f6eafc', paperCard: '#ffffff', ink: '#270b3c', inkMute: '#674a7a', inkLine: '#270b3c29', paperTwo: '#bd3413',
  },
  mango: {
    name: 'Bottle green and mango', bg: '#06302a', bg2: '#0b4038', card: '#125047', line: '#eefff22b', text: '#f1fff5', mute: '#a9d3c6', hot: '#ff9f2e', hotInk: '#04241f', two: '#ffb95c', chip: '#04241f', chipInk: '#ffffff',
    paper: '#e4f6ec', paperCard: '#ffffff', ink: '#04241f', inkMute: '#3f665c', inkLine: '#04241f29', paperTwo: '#a84300',
  },
  peach: {
    name: 'Peach and plum', bg: '#ffe4d6', bg2: '#ffd6c3', card: '#fff4ee', line: '#2c0b3b2e', text: '#2c0b3b', mute: '#6d4a72', hot: '#d4351b', hotInk: '#ffffff', two: '#b3270f', chip: '#2c0b3b', chipInk: '#ffffff',
    paper: '#fff6f1', paperCard: '#ffffff', ink: '#2c0b3b', inkMute: '#6d4a72', inkLine: '#2c0b3b29', paperTwo: '#b3270f',
  },
};
export const DEFAULT_THEME = 'marigold';

/** Box colours, one for each category in turn. The first is for tools without a category. Same values as .c0 to .c6 in the stylesheets. */
export const BOXES = ['#dcd3cb', '#ff9a3d', '#5fb9ff', '#4bd084', '#ffd84d', '#cba6ff', '#ff94b8'];
export const themeOf = (id) => THEMES[id] || THEMES[DEFAULT_THEME];

/** The theme as CSS variables, for a style attribute: --bg:#2b0714;--hot-ink:… */
export const themeCss = (id) =>
  Object.entries(themeOf(id)).filter(([k]) => k !== 'name').map(([k, v]) => `--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${v}`).join(';');

/** The logo: three boxes held together by a strap. */
export const markSvg = ({ boxes, strap, bg }) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${bg ? `<rect width="32" height="32" rx="7" fill="${bg}"/>` : ''}<g${bg ? ' transform="translate(4 4) scale(.75)"' : ''}><g fill="${boxes}"><rect x="1" y="2" width="27" height="8" rx="1.5"/><rect x="4" y="12" width="27" height="8" rx="1.5"/><rect x="1" y="22" width="27" height="8" rx="1.5"/></g><rect x="17" y="0" width="6" height="32" rx="1" fill="${strap}"/></g></svg>`;
