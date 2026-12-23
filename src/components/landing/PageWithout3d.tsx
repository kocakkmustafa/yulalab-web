/**
 * YL-041: a visitor whose browser cannot run the 3D opening gets the full page right after the first paint.
 *
 * The server HTML holds the whole linear document under the opening card. Without this script the card stays until React
 * has loaded and asked for WebGL, and only then the large title is drawn. The script asks the same question as
 * `detectExperienceCapabilities()` (components/experience/quality.ts; kept equal by tests/page-without-3d.test.tsx) one
 * frame after the first paint, so nobody's first paint waits for it. If 3D can run, the page stays as it is. The answer is left in
 * `window.__yulaCan3d` for the scene's own checks, so that no visitor's browser makes a second test context.
 * The page grows above a section named in the address, so that section is brought back to the top (not on Back, where the
 * browser restores the place).
 *
 * The answer is written on the element that already carries `data-first-view` (hydration warnings are off there);
 * React takes the attribute away when it mounts and then shows the same linear document. The card is hidden by a rule in
 * globals.css, because a new inline style element would need its own line in the content security rule.
 * Rendered only on a build with the 3D opening on.
 */
export const PAGE_WITHOUT_3D_SCRIPT = `(function(){try{
if(/[?&]capture=1(&|$)/.test(location.search)||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
requestAnimationFrame(function(){setTimeout(function(){
var root=document.querySelector('[data-first-view="server"]');if(!root)return;
var canvas=document.createElement("canvas"),can=false;
try{var gl=canvas.getContext("webgl2");
if(gl){try{var info=gl.getExtension("WEBGL_debug_renderer_info");
can=!/(swiftshader|llvmpipe|software rasterizer|mesa offscreen)/i.test(String(gl.getParameter(info?info.UNMASKED_RENDERER_WEBGL:gl.RENDERER)))
}finally{var end=gl.getExtension("WEBGL_lose_context");if(end)end.loseContext()}}
}catch(e){can=false}
canvas.width=canvas.height=0;
window.__yulaCan3d=can;
if(can)return;
root.setAttribute("data-first-view","none");
var visit=performance.getEntriesByType("navigation")[0],target=location.hash.length>1&&document.getElementById(location.hash.slice(1));
if(target&&!(visit&&visit.type==="back_forward"))target.scrollIntoView({block:"start",behavior:"instant"})
},0)})
}catch(e){}})()`;

export function PageWithout3d() {
  return <script dangerouslySetInnerHTML={{ __html: PAGE_WITHOUT_3D_SCRIPT }} />;
}
