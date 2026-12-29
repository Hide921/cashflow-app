const colors=require('tailwindcss/colors');
// 画面全体は theme-line で、indigo・emerald を緑の1色に、gray を緑がかった灰色に差し替える。投資の完全管理（public/investment-full.html）は別ページなので影響しない。
const GREEN={50:'#e9f4ef',100:'#d3e9df',200:'#b0d7c6',300:'#7cc3a6',400:'#45a884',500:'#1b8a66',600:'#0b6b50',700:'#095642',800:'#0a4536',900:'#0a382c',950:'#062219'};
const THEME={indigo:GREEN,emerald:GREEN,
  gray:{50:'#f1f5f3',100:'#e8eeeb',200:'#d8e1dc',300:'#bccac3',400:'#94a69e',500:'#5a6c64',600:'#46574f',700:'#2c3a33',800:'#17231e',900:'#101a16',950:'#0a120f'}};
const channels=hex=>hex.slice(1).match(/../g).map(part=>parseInt(part,16)).join(' ');
const variables=source=>Object.fromEntries(Object.keys(THEME).flatMap(name=>Object.keys(THEME[name]).map(shade=>[`--${name}-${shade}`,channels(source[name][shade])])));
module.exports={darkMode:'class',content:['./index.html'],
  theme:{extend:{colors:Object.fromEntries(Object.keys(THEME).map(name=>[name,Object.fromEntries(Object.keys(THEME[name]).map(shade=>[shade,`rgb(var(--${name}-${shade}) / <alpha-value>)`]))]))}},
  plugins:[({addBase})=>addBase({':root':variables(colors),'.theme-line':variables(THEME)})]};
