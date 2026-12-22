// WebGL2 renderer: moves a virtual camera through each photo using its depth map.
const VS = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv = p*.5+.5; gl_Position = vec4(p,0.,1.); }`;

// One-time clean-up of each photo: smooth 2x enlargement, sharpening, levels, white balance.
const PREP = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D src; uniform vec2 px; uniform vec3 gain; uniform vec4 lv; uniform float sharp;
vec3 cub(vec2 u){
  vec2 t=u/px-.5, f=fract(t), b=floor(t)+.5;
  vec2 w0=f*(-.5+f*(1.-.5*f)), w1=1.+f*f*(-2.5+1.5*f), w2=f*(.5+f*(2.-1.5*f)), w3=f*f*(-.5+.5*f);
  vec2 w12=w1+w2, a=(b-1.)*px, m=(b+w2/w12)*px, c=(b+2.)*px;
  vec3 r=texture(src,vec2(m.x,a.y)).rgb*w12.x*w0.y + texture(src,vec2(a.x,m.y)).rgb*w0.x*w12.y
    + texture(src,m).rgb*w12.x*w12.y + texture(src,vec2(c.x,m.y)).rgb*w3.x*w12.y + texture(src,vec2(m.x,c.y)).rgb*w12.x*w3.y;
  return r/(w12.x*w0.y+w0.x*w12.y+w12.x*w12.y+w3.x*w12.y+w12.x*w3.y);
}
void main(){
  vec2 u=vec2(uv.x,1.-uv.y); vec3 c=cub(u);
  vec3 n=(texture(src,u+vec2(px.x,0)).rgb+texture(src,u-vec2(px.x,0)).rgb+texture(src,u+vec2(0,px.y)).rgb+texture(src,u-vec2(0,px.y)).rgb)*.25;
  c+=clamp((c-n)*sharp,-.09,.09);
  c=clamp((c*gain-lv.x)/(lv.y-lv.x),0.,1.); c=pow(c,vec3(lv.z));
  float l=dot(c,vec3(.2126,.7152,.0722)), s=max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b));
  c=mix(vec3(l),c,1.+lv.w*(1.-s)); o=vec4(clamp(c,0.,1.),1.);
}`;

const SHOT = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
uniform sampler2D col,dep; uniform float ar,asp,h,cz,lod,dim; uniform vec2 v,c;
vec2 st(vec2 q){ return vec2(q.x/ar+.5,q.y+.5); }
float D(vec2 q){ return textureLod(dep,vec2(st(q).x,1.-st(q).y),0.).r; }
void main(){
  vec2 n=uv*2.-1.; vec2 p=v+n*vec2(h*asp,h); float a=1.,b=1.; vec2 q=p;
  for(int i=0;i<=44;i++){ b=1.-float(i)/44.; q=p*(1.-cz*b)+c*b; if(D(q)>=b) break; a=b; }
  for(int i=0;i<5;i++){ float m=(a+b)*.5; q=p*(1.-cz*m)+c*m; if(D(q)>=m) b=m; else a=m; }
  q=p*(1.-cz*b)+c*b;
  o=vec4(textureLod(col,st(q),lod).rgb*dim,1.);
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

/** Camera position for a move at u (0..1). Units: 1 = photo height. */
export function camera(move, u, a, asp, focus, strength) {
  const H = Math.min(.5, a / 2 / asp);
  const e = lerp(u, u * u * (3 - 2 * u), .35), k = strength;
  const slack = h => Math.max(0, a / 2 - h * asp);
  if (move === 'left' || move === 'right') {
    const h = H * .94, s = move === 'right' ? 1 : -1, c = .042 * k;
    const S = clamp(slack(h) - c, 0, .40);
    const x = lerp(-S, S, e) * s;
    return { v: [x, 0], h: lerp(h, h * .97, e), c: [lerp(-c, c, e) * s, 0], cz: lerp(.02, .10, e) * k };
  }
  if (move === 'rise') {
    const h = H * .90, r = slack(h) * .35, c = Math.min(.035, .5 - h) * k;
    return { v: [lerp(-r, r, e), 0], h, c: [0, lerp(-c, c, e)], cz: lerp(0, .22, e) * k };
  }
  if (move === 'pull') {
    const h = lerp(H * .84, H * .97, e), f = clamp(focus, -slack(H), slack(H));
    return { v: [f * .8, 0], h, c: [0, 0], cz: lerp(.26, .02, e) * k };
  }
  const f = clamp(focus, -slack(H * .97), slack(H * .97)); // push: walk forward toward the deepest part of the room
  return { v: [lerp(f * .55, f * .9, e), 0], h: lerp(H * .98, H * .90, e), c: [0, 0], cz: lerp(0, .30, e) * k };
}

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('This browser can’t run the video renderer. Please use Chrome, Edge or Safari on a recent computer or phone.');
    this.maxTex = Math.min(3072, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const prog = fs => {
      const p = gl.createProgram();
      for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
        const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        gl.attachShader(p, sh);
      }
      gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
      const u = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
      return { p, u };
    };
    this.prep = prog(PREP); this.shot = prog(SHOT); this.mix = prog(MIX);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.cache = new Map(); this.text = this.tex(gl.LINEAR); this.textKey = null;
    this.flat = this.depthTex(new Float32Array([.25]), 1, 1);
  }
  tex(min, wrap) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap || gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap || gl.CLAMP_TO_EDGE);
    return t;
  }
  depthTex(d, w, h) {
    const gl = this.gl, t = this.tex(gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, w, h, 0, gl.RED, gl.FLOAT, d); return t;
  }
  resize(w, h) {
    const gl = this.gl; if (this.w === w && this.h === h) return;
    this.w = this.canvas.width = w; this.h = this.canvas.height = h;
    for (const b of this.fb || []) { gl.deleteFramebuffer(b.f); gl.deleteTexture(b.t); }
    this.fb = [0, 1].map(() => {
      const t = this.tex(gl.LINEAR, gl.MIRRORED_REPEAT); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      return { t, f };
    });
  }
  use(P, target, w, h) { const gl = this.gl; gl.useProgram(P.p); gl.bindFramebuffer(gl.FRAMEBUFFER, target); gl.viewport(0, 0, w, h); }
  bind(P, name, unit, t) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(P.u[name], unit); }

  /** Upload + clean up a photo once; keep only a few on the GPU. */
  async photo(p, look) {
    const key = p.id + '|' + look, hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); }
    else {
      const bmp = await createImageBitmap(p.blob);
      if (this.cache.has(key)) { bmp.close(); return this.cache.get(key); }
      const s = this.tex(this.gl.LINEAR);
      this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, this.gl.RGBA, this.gl.UNSIGNED_BYTE, bmp);
      const e = this.clean(s, bmp.width, bmp.height, p.grade, look); bmp.close();
      this.cache.set(key, e);
      while (this.cache.size > 5) { const [k, o] = this.cache.entries().next().value; this.gl.deleteTexture(o.col); if (o.dep) this.gl.deleteTexture(o.dep); this.cache.delete(k); }
    }
    const e = this.cache.get(key);
    if (p.depth && !e.dep) e.dep = this.depthTex(p.depth.depth, p.depth.w, p.depth.h);
    return e;
  }
  clean(srcTex, sw, sh, g, look) {
    const gl = this.gl, P = this.prep, k = Math.min(2, this.maxTex / Math.max(sw, sh)), w = Math.round(sw * k), h = Math.round(sh * k);
    const col = this.tex(gl.LINEAR_MIPMAP_LINEAR); gl.texStorage2D(gl.TEXTURE_2D, 1 + Math.floor(Math.log2(Math.max(w, h))), gl.RGBA8, w, h);
    const f = gl.createFramebuffer(); this.use(P, f, w, h);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, col, 0);
    this.bind(P, 'src', 0, srcTex); gl.uniform2f(P.u.px, 1 / sw, 1 / sh);
    const on = look !== 'off' && g, lift = look === 'bright' ? .88 : 1;
    gl.uniform3fv(P.u.gain, on ? g.gain : [1, 1, 1]);
    gl.uniform4fv(P.u.lv, on ? [g.lo, g.hi, g.gamma * lift, look === 'bright' ? .20 : .13] : [0, 1, 1, 0]);
    gl.uniform1f(P.u.sharp, on ? .42 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.deleteFramebuffer(f); gl.deleteTexture(srcTex);
    gl.bindTexture(gl.TEXTURE_2D, col); gl.generateMipmap(gl.TEXTURE_2D);
    return { col, ar: w / h, h };
  }
  async drawShot(s, u, i, opt) {
    const gl = this.gl, P = this.shot, asp = this.w / this.h;
    let e, cam;
    if (s.photo.clip && !s.end) {
      const c = await s.photo.clip.frame(Math.max(0, u) * s.span);
      this.clipTex ??= this.tex(gl.LINEAR);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.clipTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      if (c) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      const a = s.photo.clip.ar; e = { col: this.clipTex, ar: a, h: 0 };
      cam = { v: [0, 0], h: Math.min(.5, a / 2 / asp), c: [0, 0], cz: 0 };
    } else {
      e = await this.photo(s.photo, opt.look);
      cam = camera(s.move, u, e.ar, asp, s.photo.focus || 0, e.dep ? opt.motion : opt.motion * .5);
    }
    this.use(P, this.fb[i].f, this.w, this.h);
    this.bind(P, 'col', 0, e.col); this.bind(P, 'dep', 1, e.dep || this.flat);
    gl.uniform1f(P.u.ar, e.ar); gl.uniform1f(P.u.asp, asp); gl.uniform1f(P.u.h, cam.h); gl.uniform1f(P.u.cz, cam.cz);
    gl.uniform2fv(P.u.v, cam.v); gl.uniform2fv(P.u.c, cam.c); gl.uniform1f(P.u.dim, s.end ? .42 : 1);
    gl.uniform1f(P.u.lod, e.h ? Math.max(0, Math.log2(2 * cam.h * e.h / this.h)) : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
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
