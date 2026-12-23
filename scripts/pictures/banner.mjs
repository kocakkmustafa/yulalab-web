/** The Yula Lab banner: the wordmark of the site above a thin arc of light, on the site's black with its plus marks (none behind the letters). */
export const width = 1713;
export const height = 624;

export function html(fontUrl) {
  const marks = [];
  for (let x = width / 2 - 720; x <= width; x += 180) for (let y = 42; y <= height; y += 180) if (y !== 222 || Math.abs(x - width / 2) > 420) marks.push(`M${x - 5} ${y}h10M${x} ${y - 5}v10`);
  const cx = width / 2;
  const r = 2300;
  const top = 474;
  const arc = `<circle cx="${cx}" cy="${top + r}" r="${r}"`;
  return `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:"Hanken Grotesk";src:url(${fontUrl}) format("woff2");font-weight:100 900}
html,body{margin:0;background:#000}svg{display:block}
text{font-family:"Hanken Grotesk";font-weight:600;font-size:216px;letter-spacing:-.035em;fill:#fff;text-anchor:middle}
</style><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<defs>
<linearGradient id="hue" gradientUnits="userSpaceOnUse" x1="${cx - 760}" x2="${cx + 760}" y1="0" y2="0">
<stop offset="0" stop-color="#38d6ff" stop-opacity="0"/><stop offset=".2" stop-color="#38d6ff"/><stop offset=".42" stop-color="#7a5cff"/><stop offset=".62" stop-color="#ff5cc6"/><stop offset=".82" stop-color="#ffb45c"/><stop offset="1" stop-color="#ffb45c" stop-opacity="0"/></linearGradient>
<linearGradient id="core" gradientUnits="userSpaceOnUse" x1="${cx - 560}" x2="${cx + 560}" y1="0" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<filter id="wide" filterUnits="userSpaceOnUse" x="0" y="150" width="${width}" height="${height}"><feGaussianBlur stdDeviation="46"/></filter>
<filter id="near" filterUnits="userSpaceOnUse" x="0" y="150" width="${width}" height="${height}"><feGaussianBlur stdDeviation="9"/></filter>
<radialGradient id="ground" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${top + r}" r="${r}"><stop offset=".94" stop-color="#000"/><stop offset="1" stop-color="#07070b"/></radialGradient>
</defs>
<rect width="${width}" height="${height}" fill="#000"/>
<path d="${marks.join("")}" stroke="#fff" stroke-opacity=".3" fill="none"/>
${arc} fill="none" stroke="url(#hue)" stroke-width="70" opacity=".5" filter="url(#wide)"/>
${arc} fill="none" stroke="url(#hue)" stroke-width="12" opacity=".85" filter="url(#near)"/>
${arc} fill="url(#ground)"/>
${arc} fill="none" stroke="url(#hue)" stroke-width="3"/>
${arc} fill="none" stroke="url(#core)" stroke-width="1.5"/>
<text x="${cx - 4}" y="352">Yula Lab</text>
</svg>`;
}
