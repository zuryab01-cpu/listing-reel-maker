import { lens } from './steady.js?v=14';
// WebGL2 renderer: moves a real camera path through the 3D set made from each photo, and draws AI clips.
const VS = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv = p*.5+.5; gl_Position = vec4(p,0.,1.); }`;

// Edge-aware enlargement and ringing-free sharpening, after AMD FidelityFX Super Resolution 1.0 (MIT licence).
const FSR = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D src;
vec3 tx(ivec2 p){ return texelFetch(src,clamp(p,ivec2(0),textureSize(src,0)-1),0).rgb; }
float lu(vec3 c){ return .5*c.r+c.g+.5*c.b; }
void edge(inout vec2 d,inout float l,float w,float a,float b,float c,float r,float e){
  float x=r-b, m=max(abs(r-c),abs(c-b)); d.x+=x*w; m=m>0.?min(abs(x)/m,1.):0.; l+=m*m*w;
  float y=e-a; m=max(abs(e-c),abs(c-a)); d.y+=y*w; m=m>0.?min(abs(y)/m,1.):0.; l+=m*m*w; }
void tap(inout vec4 s,vec2 q,vec2 d,vec2 l,float lob,vec3 c){
  vec2 v=vec2(dot(q,d),dot(q,vec2(-d.y,d.x)))*l; float r=min(dot(v,v),1./lob), wb=.4*r-1., wa=lob*r-1.;
  wb=1.5625*wb*wb-.5625; float w=wb*wa*wa; s+=vec4(c*w,w); }
vec3 easu(vec2 pp){
  ivec2 p=ivec2(floor(pp)); vec2 f=pp-floor(pp);
  vec3 b=tx(p+ivec2(0,-1)),c=tx(p+ivec2(1,-1)),e=tx(p+ivec2(-1,0)),F=tx(p),g=tx(p+ivec2(1,0)),h=tx(p+ivec2(2,0));
  vec3 i=tx(p+ivec2(-1,1)),j=tx(p+ivec2(0,1)),k=tx(p+ivec2(1,1)),L=tx(p+ivec2(2,1)),n=tx(p+ivec2(0,2)),O=tx(p+ivec2(1,2));
  float lb=lu(b),lc=lu(c),le=lu(e),lf=lu(F),lg=lu(g),lh=lu(h),li=lu(i),lj=lu(j),lk=lu(k),ll=lu(L),ln=lu(n),lo=lu(O);
  vec2 d=vec2(0); float l=0.;
  edge(d,l,(1.-f.x)*(1.-f.y),lb,le,lf,lg,lj); edge(d,l,f.x*(1.-f.y),lc,lf,lg,lh,lk);
  edge(d,l,(1.-f.x)*f.y,lf,li,lj,lk,ln); edge(d,l,f.x*f.y,lg,lj,lk,ll,lo);
  float r=dot(d,d); d=r<3e-5?vec2(1,0):d*inversesqrt(r); l*=.5; l*=l;
  float st=1./max(abs(d.x),abs(d.y)), lob=.5-.29*l; vec2 z=vec2(1.+(st-1.)*l,1.-.5*l); vec4 s=vec4(0);
  tap(s,vec2(0,-1)-f,d,z,lob,b); tap(s,vec2(1,-1)-f,d,z,lob,c); tap(s,vec2(-1,0)-f,d,z,lob,e); tap(s,-f,d,z,lob,F);
  tap(s,vec2(1,0)-f,d,z,lob,g); tap(s,vec2(2,0)-f,d,z,lob,h); tap(s,vec2(-1,1)-f,d,z,lob,i); tap(s,vec2(0,1)-f,d,z,lob,j);
  tap(s,vec2(1,1)-f,d,z,lob,k); tap(s,vec2(2,1)-f,d,z,lob,L); tap(s,vec2(0,2)-f,d,z,lob,n); tap(s,vec2(1,2)-f,d,z,lob,O);
  return clamp(s.rgb/s.w,min(min(F,g),min(j,k)),max(max(F,g),max(j,k))); }`;

// Enlarge, then levels, white balance and a little colour.
const UP = FSR + `
uniform vec3 gain; uniform vec4 lv; uniform vec2 part,at;
void main(){
  vec2 u=(vec2(uv.x,1.-uv.y)-.5)*part+at;
  vec3 c=easu(u*vec2(textureSize(src,0))-.5);
  c=clamp((c*gain-lv.x)/(lv.y-lv.x),0.,1.); c=pow(c,vec3(lv.z));
  float l=dot(c,vec3(.2126,.7152,.0722)), s=max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b));
  c=mix(vec3(l),c,1.+lv.w*(1.-s)); o=vec4(clamp(c,0.,1.),1.);
}`;
const CRISP = FSR + `
uniform float sharp;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy); vec3 b=tx(p+ivec2(0,-1)),d=tx(p+ivec2(-1,0)),e=tx(p),f=tx(p+ivec2(1,0)),h=tx(p+ivec2(0,1));
  vec3 mn=min(min(b,d),min(f,h)), mx=max(max(b,d),max(f,h)), r=max(-min(mn,e)/(4.*mx+1e-4),(1.-max(mx,e))/(4.*mn-4.0001));
  float w=max(-.1875,min(max(r.r,max(r.g,r.b)),0.))*sharp; o=vec4(clamp((w*(b+d+f+h)+e)/(4.*w+1.),0.,1.),1.);
}`;

// A photo point at nearness w lands on (p - shift*w) / (1 - forward*w): that is all a moving camera does.
const SET_VS = `#version 300 es
precision highp float; uniform sampler2D geo; uniform highp int gw,layer; uniform vec2 size,c,v,s; uniform float cell,fwd,h,asp; out vec2 uv; out float solid;
void main(){
  ivec2 g=ivec2(gl_VertexID%gw,gl_VertexID/gw); vec2 n=texelFetch(geo,g,0).rg, p=min(vec2(g)*cell,size); uv=p/size; solid=n.g;
  float k=1.-fwd*n.r; vec2 e=(p-.5*size)/size.y-c-s*n.r+(c-v)*k;
  gl_Position=vec4(e.x/(h*asp),-e.y/h,(.9-1.2*n.r)*k-float(layer)*.0012*k,k);
}`;
const SET_FS = `#version 300 es
precision highp float; in vec2 uv; in float solid; out vec4 o; uniform sampler2D col,fil,cut; uniform highp int layer; uniform float dim;
void main(){
  vec3 c=texture(col,vec2(uv.x,1.-uv.y),-.35).rgb; float a=solid;
  if(layer==2) a=texture(cut,uv).r; else { vec4 f=texture(fil,uv); c=c*(1.-f.a)+f.rgb; }
  if(a<.015) discard; o=vec4(c*dim,a);
}`;
// Give painted-in and sharpened parts the same colour clean-up as the photo.
const GRADE = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D src; uniform vec3 gain,edge; uniform vec4 lv; uniform float flip;
void main(){
  vec4 t=texture(src,vec2(uv.x,mix(uv.y,1.-uv.y,flip))); if(t.a<=0.){ o=vec4(0); return; } vec3 c=t.rgb/t.a;
  c=clamp((c*gain-lv.x)/(lv.y-lv.x),0.,1.); c=pow(c,vec3(lv.z)); float l=dot(c,vec3(.2126,.7152,.0722)), s=max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b));
  c=mix(vec3(l),c,1.+lv.w*(1.-s)); float a=t.a*edge.z*(edge.x>0.?smoothstep(0.,edge.x,uv.x):1.)*(edge.y>0.?smoothstep(0.,edge.y,1.-uv.x):1.); o=vec4(clamp(c,0.,1.)*a,a);
}`;

const MIX = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D A,B,T; uniform float m,mode,dir,text;
float rnd(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
vec3 zb(sampler2D s,vec2 u,float z,float b){ vec3 r=vec3(0); float j=rnd(gl_FragCoord.xy); for(int i=0;i<20;i++){ float k=z+b*(float(i)+j)/20.; r+=texture(s,(u-.5)/k+.5).rgb; } return r/20.; }
vec3 sb(sampler2D s,vec2 u,float x,float b){ vec3 r=vec3(0); float j=rnd(gl_FragCoord.xy); for(int i=0;i<24;i++) r+=texture(s,u+vec2(x+b*((float(i)+j)/24.-.5),0)).rgb; return r/24.; }
void main(){
  vec3 c;
  if(m<=0.) c=texture(A,uv).rgb;
  else { float e=m*m*(3.-2.*m), k=4.*m*(1.-m);
    if(mode<.5) c=mix(zb(A,uv,1.+.42*e*e,.10*k),zb(B,uv,1.+.10*(1.-e)*(1.-e),.05*k),smoothstep(.25,.75,m));
    else if(mode<1.5) c=mix(sb(A,uv,dir*.30*e,.16*k),sb(B,uv,-dir*.30*(1.-e),.16*k),smoothstep(.3,.7,m));
    else c=mix(texture(A,uv).rgb,texture(B,uv).rgb,e); }
  if(text>0.){ vec4 t=texture(T,vec2(uv.x,1.-uv.y)); c=c*(1.-t.a)+t.rgb; }
  o=vec4(c,1.);
}`;

export const TRANSITION = 0.45;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;

/** Sideways framing: the deepest part of the room, or wherever the person slid it (-1..1). */
function aim(focus, nudge, slack) {
  const f = clamp(focus, -slack, slack) * .7;
  return nudge ? lerp(f, Math.sign(nudge) * slack, Math.abs(nudge)) : f;
}
/** How near the far, middle and close parts of the visible area are (0..1, 1 = closest). */
function near(set, x, half) {
  const { gw, gh, z } = set, g = z[1], a = set.W / set.H, bins = new Uint32Array(128); let n = 0;
  for (let y = 0; y < gh; y += 2) for (let i = Math.max(0, Math.floor(((x - half) / a + .5) * (gw - 1))), e = Math.min(gw - 1, Math.ceil(((x + half) / a + .5) * (gw - 1))); i <= e; i += 2) { bins[Math.min(127, Math.floor(g[(y * gw + i) * 2] * 127))]++; n++; }
  const at = q => { let k = 0, s = 0; while (k < 127 && (s += bins[k]) < q * n) k++; return (k + .5) / 127; };
  return [at(.03), at(.5), at(.97)];
}
/** Camera for a move at u (0..1), t seconds in. Units: 1 = photo height. Bigger k = bolder. */
export function camera(move, u, t, a, asp, focus, k, nudge = 0, w = [.25, .4, .8], seed = 0) {
  const H = Math.min(.5, a / 2 / asp), e = lerp(u, u * u * (3 - 2 * u), .4), side = seed % 2 ? 1 : -1, sway = Math.min(1, k);
  const drift = [.0034 * Math.sin(t * 2.1 + seed * 1.7) + .0018 * Math.sin(t * 3.7 + seed), .0026 * Math.sin(t * 2.6 + seed * 2.3) + .0014 * Math.sin(t * 4.3 + seed)].map(x => x * sway);
  const room = h => Math.max(0, a / 2 - h * asp), out = (x, h, sx, sy, fwd) => ({ v: [x - sx * w[1], -sy * w[1]], c: [x, 0], s: [sx + drift[0], sy + drift[1]], h, fwd });
  if (move === 'left' || move === 'right') { // step sideways, keeping the middle of the room in place
    let S = Math.min(.2, .1 / (w[2] - w[0] + .05)) * k, h = H * .97; const want = Math.max(w[2] - w[1], w[1] - w[0]);
    for (; h > H * .86 && a / 2 - h * asp < S / 2 * want + .01; h -= H * .01); S = Math.min(S, Math.max(0, (a / 2 - h * asp - .01) * 2 / want));
    return out(aim(focus, nudge, Math.max(0, room(h) - S / 2 * want)), h, lerp(-S / 2, S / 2, e) * (move === 'right' ? 1 : -1), 0, .07 * e * k);
  }
  if (move === 'rise') { const S = Math.min(.12, .07 / (w[2] - w[0] + .05)) * k, h = Math.max(H * .86, Math.min(H * .985, .5 - S / 2 * Math.max(w[2] - w[1], w[1] - w[0]) - .006)); return out(aim(focus, nudge, room(h)), h, 0, lerp(S / 2, -S / 2, e), .09 * e * k); }
  const far = Math.min(.15 / w[1], .46 / w[2], .5) * k, h = H * .985, f = move === 'pull' ? 1 - e : e; // walk in, or step back out
  return out(aim(focus, nudge, room(h)), h, .022 * side * f * k, 0, Math.min(.55 / w[2], far * f));
}

/** Which part of the photo (0..1 across) the camera can see during a move. */
export function seen(p, asp) { const a = p.w / p.h, h = Math.min(.5, a / 2 / asp) * asp, x = aim(p.focus || 0, p.nudge || 0, Math.max(0, a / 2 - h)); return [Math.max(0, (x - h - .09) / a + .5), Math.min(1, (x + h + .09) / a + .5)]; }

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('This browser can’t run the video renderer. Please use Chrome, Edge or Safari on a recent computer or phone.');
    this.maxTex = Math.min(3072, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const prog = (fs, vs = VS) => {
      const p = gl.createProgram();
      for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        gl.attachShader(p, sh);
      }
      gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
      const u = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
      return { p, u };
    };
    this.up = prog(UP); this.crisp = prog(CRISP); this.set = prog(SET_FS, SET_VS); this.tint = prog(GRADE); this.mix = prog(MIX);
    this.quad = gl.createVertexArray(); this.none = gl.createVertexArray(); gl.bindVertexArray(this.quad); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); this.sheets = new Map();
    this.cache = new Map(); this.text = this.tex(gl.LINEAR); this.textKey = null;
    this.clear = this.target(1, 1).t;
  }
  tex(min, wrap) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap || gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap || gl.CLAMP_TO_EDGE);
    return t;
  }
  data(fmt, kind, type, d, w, h) {
    const gl = this.gl, t = this.tex(kind === gl.RG ? gl.NEAREST : gl.LINEAR); if (kind === gl.RG) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, fmt, w, h, 0, kind, type, d); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); return t;
  }
  target(w, h, { mips, wrap } = {}) {
    const gl = this.gl, t = this.tex(mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR, wrap);
    gl.texStorage2D(gl.TEXTURE_2D, mips ? 1 + Math.floor(Math.log2(Math.max(w, h))) : 1, gl.RGBA8, w, h);
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f };
  }
  drop(b, keep) { this.gl.deleteFramebuffer(b.f); if (!keep) this.gl.deleteTexture(b.t); }
  upload(img) { const gl = this.gl, t = this.tex(gl.LINEAR); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); return t; }
  resize(w, h) {
    const gl = this.gl; if (this.w === w && this.h === h) return;
    this.w = this.canvas.width = w; this.h = this.canvas.height = h;
    for (const b of this.fb || []) { this.drop(b); gl.deleteRenderbuffer(b.z); }
    this.fb = [0, 1, 2].map(() => { const b = this.target(w, h, { wrap: gl.MIRRORED_REPEAT }); b.z = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, b.z); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, b.z); return b; });
  }
  use(P, target, w, h) { const gl = this.gl; gl.useProgram(P.p); gl.bindFramebuffer(gl.FRAMEBUFFER, target); gl.viewport(0, 0, w, h); }
  bind(P, name, unit, t) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(P.u[name], unit); }
  /** Enlarge `src` into `out`. part/at pick the visible area; g is the colour clean-up. */
  enlarge(src, out, w, h, { part = [1, 1], at = [.5, .5], g, look } = {}) {
    const gl = this.gl, P = this.up, on = g && look !== 'off', lift = look === 'bright' ? .88 : 1;
    this.use(P, out, w, h); this.bind(P, 'src', 0, src);
    gl.uniform2fv(P.u.part, part); gl.uniform2fv(P.u.at, at);
    gl.uniform3fv(P.u.gain, on ? g.gain : [1, 1, 1]);
    gl.uniform4fv(P.u.lv, on ? [g.lo, g.hi, g.gamma * lift, look === 'bright' ? .16 : .08] : [0, 1, 1, 0]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  sharpen(src, out, w, h, amount) { const gl = this.gl, P = this.crisp; this.use(P, out, w, h); this.bind(P, 'src', 0, src); gl.uniform1f(P.u.sharp, amount); gl.drawArrays(gl.TRIANGLES, 0, 3); }

  /** Upload + clean up a photo once; keep only a few on the GPU. */
  async photo(p, look) {
    const gl = this.gl, key = p.id + '|' + look, hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); }
    else {
      const big = Math.max(p.w, p.h) / this.maxTex, bmp = await createImageBitmap(p.blob, big > 1 ? { resizeWidth: Math.round(p.w / big), resizeHeight: Math.round(p.h / big), resizeQuality: 'high' } : undefined);
      if (this.cache.has(key)) { bmp.close(); return this.cache.get(key); }
      const k = Math.min(2, this.maxTex / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
      const s = this.upload(bmp), a = this.target(w, h), b = this.target(w, h, { mips: 1 }); bmp.close();
      this.enlarge(s, a.f, w, h, { g: p.grade, look }); this.sharpen(a.t, b.f, w, h, look === 'off' ? .25 : .6);
      gl.deleteTexture(s); this.drop(a); this.drop(b, 1); gl.bindTexture(gl.TEXTURE_2D, b.t); gl.generateMipmap(gl.TEXTURE_2D);
      this.cache.set(key, { col: b.t, ar: w / h, w, h });
      while (this.cache.size > (navigator.deviceMemory <= 4 ? 3 : 5)) { const [k, o] = this.cache.entries().next().value; gl.deleteTexture(o.col); this.strike(o.set); o.gone = true; this.cache.delete(k); }
    }
    const e = this.cache.get(key);
    if (p.crisp && look !== 'off' && e.crisp !== p.crisp) await this.refine(e, p, look);
    if (p.scene && !e.set) await (e.wait ??= this.stage(p.scene, p.grade, look).then(s => { e.set = s; }, () => { }));
    return e;
  }
  /** Colour clean-up pass from `src` into whatever is bound. edge = [soft left, soft right, strength]. */
  wash(src, g, look, flip, edge) {
    const gl = this.gl, P = this.tint, on = g && look !== 'off'; this.bind(P, 'src', 0, src); gl.uniform1f(P.u.flip, flip); gl.uniform3fv(P.u.edge, edge);
    gl.uniform3fv(P.u.gain, on ? g.gain : [1, 1, 1]); gl.uniform4fv(P.u.lv, on ? [g.lo, g.hi, g.gamma * (look === 'bright' ? .88 : 1), look === 'bright' ? .16 : .08] : [0, 1, 1, 0]); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  /** Lay the AI-sharpened part over the enlarged photo. */
  async refine(e, p, look) {
    const gl = this.gl, c = p.crisp, bmp = await createImageBitmap(c.blob); if (e.crisp === c || e.gone) { bmp.close(); return; } e.crisp = c;
    const src = this.upload(bmp), f = gl.createFramebuffer(), x = Math.round(c.from * e.w), w = Math.round(c.to * e.w) - x, soft = 24 / bmp.width; bmp.close();
    this.use(this.tint, f, e.w, e.h); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, e.col, 0); gl.viewport(x, 0, w, e.h); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.wash(src, p.grade, look, 1, [c.from > .002 ? soft : 0, c.to < .998 ? soft : 0, .85]); gl.disable(gl.BLEND); gl.deleteFramebuffer(f); gl.deleteTexture(src); gl.bindTexture(gl.TEXTURE_2D, e.col); gl.generateMipmap(gl.TEXTURE_2D);
  }
  strike(s) { if (!s) return; const gl = this.gl; for (const t of [...s.geo, ...s.fil, s.cut]) gl.deleteTexture(t); for (const b of s.idx) if (!b.shared) gl.deleteBuffer(b.b); }
  /** Triangles for a plain gw x gh sheet, shared by every photo of that shape. */
  sheet(gw, gh) {
    const key = gw + 'x' + gh; if (this.sheets.has(key)) return this.sheets.get(key);
    const a = new Uint32Array((gw - 1) * (gh - 1) * 6); let k = 0; for (let y = 0; y < gh - 1; y++) for (let x = 0; x < gw - 1; x++) { const c = y * gw + x; a[k++] = c; a[k++] = c + 1; a[k++] = c + gw; a[k++] = c + gw; a[k++] = c + 1; a[k++] = c + gw + 1; }
    const o = { ...this.list(a), shared: true }; this.sheets.set(key, o); return o;
  }
  list(a) { const gl = this.gl, b = gl.createBuffer(); gl.bindVertexArray(this.none); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, a, gl.STATIC_DRAW); gl.bindVertexArray(this.quad); return { b, n: a.length }; }
  /** Put a photo's 3D set on the graphics card. */
  async stage(s, g, look) {
    const gl = this.gl, pics = await Promise.all([s.fill, s.low].map(b => createImageBitmap(b, { premultiplyAlpha: 'premultiply' })));
    const fil = pics.map(b => {
      const src = this.upload(b), o = this.target(b.width, b.height); this.use(this.tint, o.f, b.width, b.height); this.wash(src, g, look, 0, [0, 0, 1]); b.close();
      gl.deleteTexture(src); this.drop(o, 1); return o.t;
    });
    return { W: s.W, H: s.H, gw: s.gw, gh: s.gh, cell: s.cell, z: s.z, geo: s.z.map(a => this.data(gl.RG32F, gl.RG, gl.FLOAT, a, s.gw, s.gh)), fil, cut: this.data(gl.R8, gl.RED, gl.UNSIGNED_BYTE, s.alpha, s.W, s.H), idx: [this.sheet(s.gw, s.gh), ...s.index.map(a => this.list(a))], near: new Map() };
  }
  /** A photo with no depth yet: one flat sheet. */
  plain(ar) {
    const gl = this.gl; this.flat ??= { gw: 2, gh: 2, geo: [this.data(gl.RG32F, gl.RG, gl.FLOAT, new Float32Array([.4, 1, .4, 1, .4, 1, .4, 1]), 2, 2)], fil: [this.clear], cut: this.clear, idx: [this.sheet(2, 2)] };
    return { ...this.flat, W: ar, H: 1, cell: Math.max(ar, 1) };
  }
  /** The first frame for an AI clip: this photo, colour-corrected and framed, at exactly w x h. Not sharpened. */
  async still(p, w, h, look) {
    const gl = this.gl, a = p.w / p.h, asp = w / h, H = Math.min(.5, a / 2 / asp), x = aim(p.focus || 0, p.nudge || 0, Math.max(0, a / 2 - H * asp));
    const big = 2 * H * p.h / h, bmp = await createImageBitmap(p.blob, big > 1.05 ? { resizeWidth: Math.round(p.w / big), resizeHeight: Math.round(p.h / big), resizeQuality: 'high' } : undefined);
    const s = this.upload(bmp), o = this.target(w, h), px = new Uint8Array(w * h * 4); bmp.close();
    this.enlarge(s, o.f, w, h, { part: [2 * H * asp / a, 2 * H], at: [.5 + x / a, .5], g: p.grade, look });
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.deleteTexture(s); this.drop(o);
    const img = new ImageData(w, h); for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    return createImageBitmap(img);
  }
  async drawShot(s, u, i, opt) {
    const gl = this.gl, P = this.set, asp = this.w / this.h, k = s.photo.clip;
    if (k && !s.end) {
      const at = Math.max(0, u) * Math.min(s.span, k.until ?? k.d), c = await k.frame(at); if (!c) return;
      const t = this.upload(c.canvas), l = lens(k.true, at, c.t);
      this.enlarge(t, this.fb[2].f, this.w, this.h, { part: [Math.min(1, asp / k.ar) * l.r, Math.min(1, k.ar / asp) * l.r], at: [l.x, l.y] });
      this.sharpen(this.fb[2].t, this.fb[i].f, this.w, this.h, .5); gl.deleteTexture(t); return;
    }
    const e = await this.photo(s.photo, opt.look), set = e.set || this.plain(e.ar), focus = s.photo.focus || 0, x = aim(focus, s.photo.nudge || 0, Math.max(0, e.ar / 2 - Math.min(.5, e.ar / 2 / asp) * asp)).toFixed(2) + asp;
    let w; if (e.set && !(w = set.near.get(x))) set.near.set(x, w = near(set, parseFloat(x), Math.min(.5, e.ar / 2 / asp) * asp));
    const cam = camera(s.move, u, u * s.span, e.ar, asp, focus, e.set ? opt.motion : opt.motion * .7, s.photo.nudge || 0, w, s.seed || 0);
    this.use(P, this.fb[i].f, this.w, this.h); gl.bindVertexArray(this.none);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    this.bind(P, 'col', 0, e.col); this.bind(P, 'cut', 2, set.cut);
    gl.uniform1i(P.u.gw, set.gw); gl.uniform2f(P.u.size, set.W, set.H); gl.uniform1f(P.u.cell, set.cell); gl.uniform2fv(P.u.c, cam.c); gl.uniform2fv(P.u.v, cam.v); gl.uniform2fv(P.u.s, cam.s);
    gl.uniform1f(P.u.fwd, cam.fwd); gl.uniform1f(P.u.h, cam.h); gl.uniform1f(P.u.asp, asp); gl.uniform1f(P.u.dim, s.end ? .42 : 1);
    for (const [l, d] of set.idx.entries()) {
      if (!d.n) continue; if (l) gl.enable(gl.BLEND); gl.uniform1i(P.u.layer, l); this.bind(P, 'fil', 1, set.fil[Math.min(l, 1)]); this.bind(P, 'geo', 3, set.geo[l]);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, d.b); gl.drawElements(gl.TRIANGLES, d.n, gl.UNSIGNED_INT, 0);
    }
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.bindVertexArray(this.quad);
  }
  /** Draw the finished frame at time t. */
  async frame(t, tl, opt, overlay) {
    const gl = this.gl, S = tl.shots; if (!S.length) return;
    let i = S.findIndex(s => t < s.start + s.dur); if (i < 0) i = S.length - 1;
    const s = S[i], n = S[i + 1], span = s.span;
    const lead = i ? TRANSITION : 0;
    await this.drawShot(s, clamp((t - s.start + lead) / span, 0, 1), 0, opt);
    const m = n ? clamp((t - (n.start - TRANSITION)) / TRANSITION, 0, 1) : 0;
    if (m > 0) await this.drawShot(n, clamp((t - n.start + TRANSITION) / n.span, 0, 1), 1, opt);
    const key = overlay ? overlay.key(t) : '';
    if (key && key !== this.textKey) {
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.text);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, overlay.draw(t, this.w, this.h));
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    }
    this.textKey = key;
    const P = this.mix; this.use(P, null, this.w, this.h);
    this.bind(P, 'A', 0, this.fb[0].t); this.bind(P, 'B', 1, this.fb[1].t); this.bind(P, 'T', 2, this.text);
    gl.uniform1f(P.u.m, m); gl.uniform1f(P.u.mode, n ? n.mode : 0); gl.uniform1f(P.u.dir, n ? n.dir : 1); gl.uniform1f(P.u.text, key ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
