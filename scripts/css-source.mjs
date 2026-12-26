import { createHash } from 'node:crypto';

// app.css を作ったときの index.html を表す値。改行の違いと、読み込み先の版番号は無視する。
export const cssSourceHash=html=>createHash('sha256').update(html.replace(/\r\n/g,'\n').replace(/app\.css\?v=[^"]*/g,'app.css')).digest('hex').slice(0,16);
