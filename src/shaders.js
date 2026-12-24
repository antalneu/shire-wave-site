// WGSL for everything you see. World axes: x towards the beach, y up, z along the shore. Units are metres.
const frame = /* wgsl */`
struct Fr { vp:mat4x4f, ivp:mat4x4f, sh:mat4x4f, cam:vec4f, sun:vec4f, sunW:vec4f, sunE:vec4f, kd:vec4f, rinf:vec4f, size:vec4f, misc:vec4f }
const PI=3.14159265; const LX=128.0; const LY=96.0; const DX=0.25; const NX=512; const NY=384;
const RS=vec3f(37.0,7.3,1.7);  // ripple tile sizes
fn hash2(p:vec2f)->vec2f { let q=vec3f(p.xyx)*vec3f(.1031,.1030,.0973); let a=fract(q); let b=a+dot(a,a.yzx+33.33); return fract((b.xx+b.yz)*b.zy); }
fn vnoise(p:vec2f)->f32 { let i=floor(p); let f=fract(p); let u=f*f*(3.0-2.0*f); return mix(mix(hash2(i).x,hash2(i+vec2f(1.0,0.0)).x,u.x),mix(hash2(i+vec2f(0.0,1.0)).x,hash2(i+1.0).x,u.x),u.y); }
fn fbm(p:vec2f)->f32 { var s=0.0; var a=0.5; var q=p; for(var i=0;i<5;i++){ s+=a*vnoise(q); q=mat2x2f(1.6,1.2,-1.2,1.6)*q; a*=0.5; } return s; }
fn bed(x:f32,z:f32)->f32 { var b=0.0; if(x<20.0){b=-3.6;}else if(x<80.0){b=-3.6+0.05*(x-20.0);}else{b=min(2.4,-0.6+(x-80.0)/12.0);}
  b+=0.10*smoothstep(60.0,84.0,x)*(1.0-smoothstep(100.0,114.0,x))*(sin(2.0*PI*z*3.0/LY)+0.6*sin(2.0*PI*z*5.0/LY+1.3));
  if(x<0.0){ b-=9.0*smoothstep(0.0,260.0,-x); } return b; }
fn skyUV(d:vec3f)->vec2f { return vec2f(atan2(d.z,d.x)/(2.0*PI)+0.5, 1.0-sqrt(clamp(d.y,0.0,1.0))); }
`;
const globals = /* wgsl */`
@group(0) @binding(0) var<uniform> F:Fr;
@group(0) @binding(1) var sm:sampler;      // linear, clamp in x, repeat along the shore
@group(0) @binding(2) var sr:sampler;      // linear, repeat, anisotropic
@group(0) @binding(3) var simA:texture_2d_array<f32>;  // surface level, slope x, slope z, depth
@group(0) @binding(4) var simB:texture_2d_array<f32>;  // velocity x, z, foam, wetness
@group(0) @binding(5) var off:texture_2d<f32>;         // incoming waves on their own periodic tile: level, slope x, slope z
@group(0) @binding(6) var rip:texture_2d_array<f32>;   // wind ripples: slope x, slope z, squared slope, level
@group(0) @binding(7) var sky:texture_2d<f32>;
@group(0) @binding(8) var cau:texture_2d_array<f32>;
@group(0) @binding(9) var shd:texture_depth_2d;
@group(0) @binding(10) var sc:sampler_comparison;
@group(0) @binding(11) var aoT:texture_3d<f32>;
@group(0) @binding(12) var foamT:texture_2d<f32>;
@group(0) @binding(13) var<storage,read> skyE:array<vec4f>;
@group(0) @binding(14) var nzT:texture_2d<f32>;        // random numbers on a 256 x 256 tile
@group(0) @binding(15) var sandT:texture_2d<f32>;      // dry sand, 2.4 m tile: slope x, slope z, grain brightness, height 0..1
// The same smooth noise as vnoise and fbm, from a texture: one lookup instead of four hashes
fn noise(p:vec2f)->f32 { let i=floor(p); let f=p-i; return textureSampleLevel(nzT,sr,(i+f*f*(3.0-2.0*f)+0.5)/256.0,0.0).x; }
fn cloud(p:vec2f)->f32 { var s=0.0; var a=0.5; var q=p; for(var i=0;i<5;i++){ s+=a*noise(q); q=mat2x2f(1.6,1.2,-1.2,1.6)*q; a*=0.5; } return s; }
@group(0) @binding(16) var skyH:texture_2d<f32>;       // the visible sky, sharp
// Exact smooth noise for heights: the sampler's own mixing has only 256 steps, which would show as terraces
fn hn(p:vec2f)->f32 { let i=floor(p); let f=p-i; let u=f*f*f*(f*(f*6.0-15.0)+10.0); let a=vec2i(i)&vec2i(255); let b=(a+1)&vec2i(255); return mix(mix(textureLoad(nzT,a,0).x,textureLoad(nzT,vec2i(b.x,a.y),0).x,u.x),mix(textureLoad(nzT,vec2i(a.x,b.y),0).x,textureLoad(nzT,b,0).x,u.x),u.y); }
fn toe(z:f32)->f32 { return 126.0+10.0*hn(vec2f(z*0.031,3.5)); }   // where the first dune starts
// Dunes: a front ridge with hummocks, a hollow, a lower ridge, then hills; higher ground closes the view far along the coast
fn dune(x:f32,z:f32)->f32 { if(x<=124.0){ return 0.0; } let t=x-toe(z); let b=hn(vec2f(z*0.019+40.0,9.5)); let f=smoothstep(-1.0,9.0+6.0*b,t); var h=f*(1.5+2.6*b);
  h+=f*(2.3*(hn(vec2f(x*0.115,z*0.085)+7.0)-0.42)+0.9*(hn(vec2f(x*0.31,z*0.27)+21.0)-0.5)+0.30*(hn(vec2f(x*0.9,z*0.8)+33.0)-0.5)); h-=f*1.5*smoothstep(12.0,22.0,t)*(1.0-smoothstep(26.0,44.0,t));
  if(t>24.0){ let g=smoothstep(24.0,58.0,t); h+=g*(0.8+3.4*hn(vec2f(x*0.045,z*0.028)+51.0)); let k=smoothstep(50.0,230.0,t); h+=k*(3.0+17.0*hn(vec2f(x*0.0085,z*0.0062)+63.0)+5.0*hn(vec2f(x*0.027,z*0.021)+71.0)); }
  let e=smoothstep(230.0,640.0,abs(z)); if(e>0.0){ h+=e*smoothstep(0.0,70.0,t)*(10.0+24.0*hn(vec2f(x*0.011,z*0.0052)+80.0)); } return max(h,-0.2)*smoothstep(124.0,130.0,x); }
fn ground(x:f32,z:f32)->f32 { return bed(x,z)+dune(x,z); }
// How much of the ground the dune grass covers: sparse at the toe, thick on the ridge, bare where the wind has blown a hollow
fn grassy(p:vec2f)->f32 { let t=p.x-toe(p.y)+7.0*(noise(p*0.16)-0.5)+3.0*(noise(p*0.6+9.0)-0.5); return smoothstep(-1.5,9.0,t)*(1.0-0.92*smoothstep(0.60,0.76,noise(p*vec2f(0.055,0.045)+90.0))*(1.0-smoothstep(22.0,40.0,t))); }
fn skyS(d:vec3f,l:f32)->vec4f { let u=skyUV(d); let m=0.5*exp2(l)/512.0; return textureSampleLevel(sky,sr,vec2f(u.x,clamp(u.y,m,1.0-m)),l); }
fn suv(p:vec2f)->vec2f { return vec2f((p.x/DX+0.5)/f32(NX),((p.y+48.0)/DX+0.5)/f32(NY)); }
// Reefs exist only in the middle stretch of coast; beyond it the no-reef simulation continues the shoreline
fn lay(z:f32)->f32 { return 1.0-smoothstep(47.0,60.0,abs(z)); }
fn smpA(p:vec2f)->vec4f { let u=suv(p); return mix(textureSampleLevel(simA,sm,u,1,0.0),textureSampleLevel(simA,sm,u,0,0.0),lay(p.y)); }
fn smpB(p:vec2f)->vec4f { let u=suv(p); return mix(textureSampleLevel(simB,sm,u,1,0.0),textureSampleLevel(simB,sm,u,0,0.0),lay(p.y)); }
fn offUV(p:vec2f)->vec2f { return vec2f(p.x/LX,(p.y+48.0)/LY)+0.5/vec2f(256.0,192.0); }
fn level(p:vec2f)->f32 { if(p.x<0.0){ return F.sunW.w+textureSampleLevel(off,sr,offUV(p),0.0).x; } return smpA(p).x; }
fn ripple(p:vec2f,fw:f32)->vec3f { var o=vec3f(0.0); let rot=mat2x2f(0.8,0.6,-0.6,0.8);
  var q=p; for(var i=0;i<3;i++){ let s=RS[i]; let l=log2(max(fw/s*256.0,1.0)); let t=textureSampleLevel(rip,sr,q/s,i,l).xyz; var sl=t.xy; if(i==1){ sl=transpose(rot)*sl; } o+=vec3f(sl,max(t.z-dot(t.xy,t.xy),0.0)); q=select(p,rot*p,i==0); } return o; }
fn shadow(p:vec3f,n:vec3f)->f32 { let q=F.sh*vec4f(p+n*0.012,1.0); let u=q.xy*vec2f(0.5,-0.5)+0.5; if(any(u<vec2f(0.002))||any(u>vec2f(0.998))){return 1.0;} var s=0.0; let turn=hash2(p.xz*917.0+p.y*311.0).x*6.28; for(var i=0;i<12;i++){ let a=f32(i)*2.399963+turn; let r=sqrt((f32((i*5+7)%12)+0.5)/12.0)*2.2/2048.0;   // widest circles first: if the first four agree, so will the rest
    s+=textureSampleCompareLevel(shd,sc,u+r*vec2f(cos(a),sin(a)),q.z+0.0012); if(i==3&&(s<0.001||s>3.999)){ return s*0.25; } } return s/12.0; }
fn lit(p:vec3f,n:vec3f,alb:vec3f,ao:f32,wet:f32,V:vec3f)->vec3f {
  let ws=level(p.xz); let dep=ws-p.y; let und=dep>0.005&&p.x<122.0; var L=F.sun.xyz; var E=F.sunE.rgb; var A=skyE[0].rgb; 
  if(und){ L=F.sunW.xyz; let q=p.xz+L.xz/L.y*dep; let fw=clamp(length(F.cam.xyz-p)*0.0012,0.0,9.0); let l=max(log2(max(fw/7.3*512.0,1.0)),0.9);
    let c0=textureSampleLevel(cau,sr,q/7.3,0,l).x; let c1=textureSampleLevel(cau,sr,q/7.3,1,l).x; let c=mix(1.0,mix(c0,c1,clamp((dep-0.4)/1.1,0.0,1.0)),smoothstep(0.0,0.35,dep)*exp(-dep*0.10));
    E*=0.97*exp(-F.kd.rgb*dep/L.y)*c; A*=0.93*exp(-F.kd.rgb*dep*1.25); }
  let s=shadow(p,n); let nl=max(dot(n,L),0.0); var c=alb/PI*(E*nl*s+A*ao*(0.55+0.45*n.y)+(E*L.y+A)*vec3f(0.44,0.40,0.33)*(0.35+0.65*ao)*(0.5-0.5*n.y));
  if(wet>0.0){ let h=normalize(L+V); let a=0.09; let d=dot(n,h)*dot(n,h)*(a-1.0)+1.0; let fr=0.02+0.98*pow(1.0-max(dot(n,V),0.0),5.0); let r=reflect(-V,n); c=mix(c,skyS(vec3f(r.x,max(r.y,0.02),r.z),3.0).rgb*vec3f(0.98,0.94,0.86),fr*wet*0.72)+E*s*nl*wet*0.02*a/(PI*d*d)*0.25/max(dot(n,V),0.2); }
  return c; }
fn below(c:vec3f,p:vec3f)->vec3f { // light lost between the point and an underwater camera
  if(F.sun.w<0.5){return c;} let d=distance(p,F.cam.xyz); let t=exp(-(F.kd.rgb*1.15+F.kd.w)*d); let dir=(p-F.cam.xyz)/max(d,1e-4); let up=0.55+0.75*clamp(dir.y+0.25,0.0,1.0); return c*t+F.rinf.rgb*F.rinf.w*up*(1.0-t); }
`;
const grid = /* wgsl */`
struct Pt { o:vec2f, s:vec2f, k:vec4f }
@group(1) @binding(0) var<storage,read> P:array<Pt>;
fn gp(vi:u32,ii:u32)->vec2f { let q=P[ii]; let u=vec2f(f32(vi%129u),f32(vi/129u))/128.0; let w=q.o+q.s*u; 
  if(q.k.x<0.5){return w;} let z=F.cam.z+sinh(w.y*7.6)*1.6; if(q.k.x<1.5){ return vec2f(-(exp(w.x*6.2)-1.0)*8.0,z); } if(q.k.x<2.5){ return vec2f(w.x,z); } return vec2f(126.0+(exp(w.x*3.6)-1.0)*8.0,z); }
`;
export const terrainWGSL = frame + globals + grid + /* wgsl */`
struct V { @builtin(position) c:vec4f, @location(0) p:vec3f }
@vertex fn vs(@builtin(vertex_index) vi:u32,@builtin(instance_index) ii:u32)->V { let g=gp(vi,ii); let p=vec3f(g.x,ground(g.x,g.y),g.y); return V(F.vp*vec4f(p,1.0),p); }
// slope of the sand ripples (0.24 m apart, 12 mm high)
fn sandS(p:vec2f)->vec2f { let w=p.x+0.35*sin(p.y*0.9)+0.8*(noise(p*0.7)-0.5); let k=2.0*PI/0.24; return cos(w*k)*k*0.006*smoothstep(0.35,0.65,noise(p*0.23+7.0))*vec2f(1.0,0.315*cos(p.y*0.9)); }
// The tile twice, at two sizes and angles, mixed in patches so that it never repeats
fn sandAt(p:vec2f,ga:vec2f,gb:vec2f)->vec4f { let r=mat2x2f(0.8,0.6,-0.6,0.8); let a=textureSampleGrad(sandT,sr,p/2.4,ga/2.4,gb/2.4); var b=textureSampleGrad(sandT,sr,r*p/3.3,r*ga/3.3,r*gb/3.3); let q=transpose(r)*b.xy; b=vec4f(q,b.zw); return mix(a,b,smoothstep(0.38,0.62,noise(p*0.43+3.0))); }
@fragment fn fs(v:V)->@location(0) vec4f {
  let ga=dpdx(v.p.xz); let gb=dpdy(v.p.xz); let fw=max(length(ga),length(gb));
  var p=v.p; if(p.x>0.0&&p.x<124.0){ p.y=bed(p.x,p.z); }   // the exact height, so a coarse mesh never shows
  let d=distance(p,F.cam.xyz); var n=vec3f(0.0,1.0,0.0);
  if(p.x<124.0){ let e=0.25; n=normalize(vec3f(bed(p.x-e,p.z)-bed(p.x+e,p.z),2.0*e,bed(p.x,p.z-e)-bed(p.x,p.z+e))); } else { let e=max(0.35,fw*0.7); let h0=ground(p.x,p.z); n=normalize(vec3f(h0-ground(p.x+e,p.z),e,h0-ground(p.x,p.z+e))); }
  let ws=level(p.xz); let und=ws>p.y+0.005&&p.x<122.0; let near=1.0-smoothstep(12.0,60.0,d);
  if(und&&near>0.0&&p.x<76.0){ let s=-sandS(p.xz); n=normalize(n+vec3f(s.x,0.0,s.y)*near*smoothstep(0.3,0.7,ws-p.y)); }
  let sd=sandAt(p.xz,ga,gb); let big=cloud(p.xz*0.35)-0.5; let mid=cloud(p.xz*2.3)-0.5;
  // below the last high tide the sand is packed, smooth and still damp; above it it is loose, pale and trodden
  let up=smoothstep(0.62,1.12,p.y+0.34*(noise(p.xz*vec2f(0.5,0.16))-0.5)+0.16*(noise(p.xz*1.3+5.0)-0.5)); let lump=cloud(p.xz*1.15+40.0)-0.5; let band=noise(vec2f(p.x*1.4+2.0*noise(p.xz*0.12),p.z*0.07))-0.5;
  var alb=mix(vec3f(0.415,0.338,0.246),vec3f(0.625,0.525,0.392),up)*(1.0+0.24*big+0.14*mid+(0.12+0.55*up)*lump+0.13*band*(1.0-0.5*up))*mix(1.0,sd.z,0.85);
  var wet=0.0; if(p.x>0.0&&p.x<126.0&&!und){ let o=(vec2f(noise(p.xz*1.7),noise(p.xz*1.7+31.0))-0.5)*0.55; for(var i=0;i<5;i++){ let a=f32(i)*1.2566; wet+=0.2*smpB(p.xz+o+0.26*vec2f(cos(a),sin(a))).w; } wet=smoothstep(0.05,0.95,wet); } var veg=0.0;
  if(p.x>124.0){ veg=grassy(p.xz); let t=p.x-toe(p.z); let far=smoothstep(26.0,60.0,t); let q=cloud(p.xz*0.9); let litter=mix(vec3f(0.27,0.225,0.135),vec3f(0.125,0.125,0.062),smoothstep(0.35,0.62,q)); alb=mix(alb,litter,veg*(0.62+0.30*smoothstep(0.3,0.6,cloud(p.xz*2.7))));
    if(far>0.0){ let m1=cloud(p.xz*0.045+17.0); let m2=cloud(p.xz*0.19+29.0); let m3=cloud(p.xz*0.8+3.0); var hill=mix(vec3f(0.235,0.205,0.130),vec3f(0.118,0.125,0.068),smoothstep(0.30,0.58,m1*0.55+m2*0.30+m3*0.15)); let m4=cloud(p.xz*2.1+51.0); let bush=smoothstep(0.47,0.56,m2*0.42+m1*0.22+m3*0.22+m4*0.14); hill=mix(hill,mix(vec3f(0.030,0.038,0.021),vec3f(0.085,0.094,0.050),smoothstep(0.30,0.62,m4)),bush*0.88)*(0.60+0.80*m3); alb=mix(alb,hill,far); let bu=1.5*bush*far; n=normalize(n+vec3f((m3-0.5)*bu,0.0,(m2-0.5)*bu)); } }
  let w=select(wet,1.0,und); let dry=(1.0-w)*(1.0-0.75*veg)*(0.22+0.78*up);
  // seaweed and bits left by the last high tide
  if(!und&&p.x>84.0&&p.x<118.0){ let y0=1.02+0.30*(noise(vec2f(p.z*0.13,4.0))-0.5)+0.10*(noise(vec2f(p.z*0.7,9.0))-0.5); let t=(p.y-y0)/0.05; let k=exp(-t*t)*smoothstep(0.25,0.6,noise(vec2f(p.z*0.31,21.0)))+0.10*exp(-t*t*0.06); let b=noise(p.xz*vec2f(3.1,2.3))*0.40+noise(p.xz*vec2f(13.0,9.0)+17.0)*0.35+noise(p.xz*37.0+5.0)*0.25; alb=mix(alb,vec3f(0.115,0.088,0.055),clamp(k*1.2,0.0,1.0)*smoothstep(0.55,0.70,b)*0.8);
    let sc=floor(p.xz*4.0); let sh=hash2(sc); let so=fract(p.xz*4.0)-0.2-0.6*hash2(sc+31.0); let near2=exp(-abs(p.y-y0)*3.5); let sr2=0.05+0.12*hash2(sc+57.0).x; let hit=(1.0-smoothstep(sr2*0.7,sr2,length(so)))*step(1.0-0.20*near2,sh.x)*(1.0-smoothstep(0.03,0.12,fw)); alb=mix(alb,mix(vec3f(0.12,0.11,0.10),vec3f(0.78,0.73,0.66),step(0.45,sh.y)),hit*0.85); }
  if(!und&&p.x>80.0&&p.x<120.0){ let fr=smpB(p.xz).z; if(fr>0.02){ let k=fr*(0.5+0.9*cloud(p.xz*0.9+8.0)); let v=textureSampleGrad(foamT,sr,p.xz/3.1,ga/3.1,gb/3.1).x*0.72+cloud(p.xz*2.1+11.0)*0.34+k*0.2; alb=mix(alb,vec3f(0.93),0.8*smoothstep(1.0-k,1.18-k,v)*smoothstep(0.02,0.12,fr)); } }
  // two people have walked along the beach
  var step2=vec2f(0.0); if(!und&&p.x>96.0&&p.x<123.0&&fw<0.25){ for(var i=0;i<2;i++){ let k=f32(i); let xc=104.5+7.5*k+2.6*(noise(vec2f(p.z*0.045+k*9.0,33.0))-0.5)*2.0; let c=floor(p.z/0.74+0.3*k); let side=(abs(c%2.0)*2.0-1.0); let j=hash2(vec2f(c,k*7.0+3.0))-0.5; let o=vec2f(p.x-xc-side*0.13-0.06*j.x,(p.z/0.74+0.3*k-c-0.5)*0.74-0.10*j.y); let q=vec2f(o.x/0.085,o.y/0.175); let l=dot(q,q); let g=exp(-l*1.1); step2+=q*g*vec2f(1.1,0.55); alb*=1.0-0.52*g*(0.45+0.55*up); } }
  // wet sand is darker; it only looks paler again once there is some depth of water to scatter light
  alb*=mix(vec3f(1.0),mix(vec3f(0.55,0.515,0.47),vec3f(0.70,0.69,0.68),smoothstep(0.04,0.55,ws-p.y)),w)*mix(1.0,0.66+0.68*sd.w,dry); let sheen=0.9*select(smoothstep(0.55,1.0,wet),1.0-smoothstep(0.004,0.03,ws-p.y),und);
  if(!und){ let kb=1.0-smoothstep(0.02,0.12,fw); let a=p.x*0.6+p.z*0.15+0.9*(noise(p.xz*0.45)-0.5)+0.16*(noise(p.xz*1.9)-0.5); let k0=2.0*PI/0.085;   // wind ripples about 9 cm apart, in patches
    let rp=cos(a*k0)*0.13*dry*(1.0-smoothstep(0.008,0.035,fw))*smoothstep(0.50,0.72,noise(p.xz*0.17+13.0)); let c0=noise(p.xz*0.55); let sw=vec2f(noise(p.xz*0.55+vec2f(0.2,0.0))-c0,noise(p.xz*0.55+vec2f(0.0,0.2))-c0)*0.30;
    let l0=noise(p.xz*1.7+60.0); let lp=vec2f(noise(p.xz*1.7+vec2f(60.3,60.0))-l0,noise(p.xz*1.7+vec2f(60.0,60.3))-l0)*0.85; let sl=sd.xy*mix(0.10,1.9,dry)+vec2f(rp,rp*0.25)+sw*(0.25+0.75*dry)+lp*dry-step2*0.55*(1.0-0.6*w); n=normalize(n-vec3f(sl.x,0.0,sl.y)); }
  var c=lit(p,n,alb,1.0,sheen,normalize(F.cam.xyz-p)); let hz=1.0-exp(-d/9000.0); let vd=normalize(p-F.cam.xyz); c=mix(c,skyS(vec3f(vd.x,0.015,vd.z),2.0).rgb,hz);
  return vec4f(below(c,p),1.0); }
`;
// ---- dune grass: clumps planted once by grassMakeWGSL in strips along the coast, each drawn as a handful of bent blades
export const SLABS = 16, SLAB_CAP = 6144, BLADES = 9;
const clump = `struct Cl { p:vec4f, k:vec4f }   // place and length of the blades; k: colour, spread, share of dry blades, own number\n`;
export const grassMakeWGSL = frame + globals + clump + /* wgsl */`
@group(1) @binding(0) var<storage,read_write> C:array<Cl>; @group(1) @binding(1) var<storage,read_write> N:array<atomic<u32>,16>; @group(1) @binding(2) var<uniform> k:vec4f;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) G:vec3u){ let near=G.x<u32(k.x); let s=select(k.w,k.z,near); let gx=select(G.x-u32(k.x),G.x,near); let r=hash2(vec2f(G.xy)+0.5); let r2=hash2(vec2f(G.yx)+77.5);
  var z=(f32(G.y)+r.y)*s; let zn=k.y; if(near){ z-=zn; if(z>zn){return;} } else { z-=560.0; if(abs(z)<zn||z>560.0){return;} } let p=vec2f(124.5+(f32(gx)+r.x)*s,z); if(p.x-toe(z)>58.0){return;}
  let g=grassy(p); let thick=0.45+0.55*smoothstep(0.35,0.55,noise(p*0.33+3.0)); if(r2.x>g*thick*1.05){return;}
  let l=min(u32((z+560.0)/70.0),15u); let n=atomicAdd(&N[l],1u); if(n>=6144u){return;} let big=select(1.45,1.0,near);
  C[l*6144u+n]=Cl(vec4f(p.x,ground(p.x,p.y)-0.03,p.y,big*(0.50+0.58*r2.y)*(0.6+0.4*g)*(0.75+0.5*noise(p*0.2+44.0))),vec4f(noise(p*0.12+14.0)*0.7+r.x*0.3,s*0.55,0.22+0.5*noise(p*0.4+66.0),r.y*97.0)); }
`;
export const grassWGSL = frame + globals + clump + /* wgsl */`
@group(1) @binding(0) var<storage,read> C:array<Cl>;
struct V { @builtin(position) c:vec4f, @location(0) p:vec3f, @location(1) q:vec4f, @location(2) n:vec3f }
@vertex fn vs(@builtin(vertex_index) vi:u32,@builtin(instance_index) ii:u32)->V { let g=C[ii]; let b=vi/5u; let k=vi%5u; let r=hash2(vec2f(f32(b)*3.7+g.k.w,g.k.w*1.3+f32(b))); let r2=hash2(vec2f(g.k.w+f32(b)*1.9,f32(b)*5.1)); let a=r.x*6.2832; let o=vec2f(cos(a),sin(a));
  var t=0.0; if(k>1u){t=0.55;} if(k==4u){t=1.0;} var e=f32(k&1u)*2.0-1.0; if(k==4u){e=0.0;}
  let len=g.p.w*(0.55+0.60*r.y); let gust=noise(g.p.xz*0.09-vec2f(F.cam.w*0.55,F.cam.w*0.2)); let sway=(0.16+0.42*gust)+0.05*sin(F.cam.w*4.1+r2.x*6.28+g.p.x*2.0); let root=vec3f(g.p.x,g.p.y,g.p.z)+vec3f(o.x,0.0,o.y)*g.k.y*r2.y; let out=(0.30+0.45*r2.x)*t*t*len;
  var p=root+vec3f(o.x*out+sway*t*t*len*0.75,len*t*(1.0-0.30*t),o.y*out+sway*t*t*len*0.22); let to=F.cam.xyz-p; let d=length(to); let px=d*F.misc.x; let w=clamp(px*0.50,0.006,0.085)*(1.0-0.35*t); let sd=normalize(vec3f(to.z,0.0,-to.x)); p+=sd*e*w;
  return V(F.vp*vec4f(p,1.0),p,vec4f(t,g.k.x,select(0.0,1.0,r2.y<g.k.z),r.y),normalize(vec3f(o.x*0.7,0.8,o.y*0.7))); }
@fragment fn fs(v:V)->@location(0) vec4f { let t=v.q.x; let L=F.sun.xyz; let Vw=normalize(F.cam.xyz-v.p); let green=mix(vec3f(0.110,0.138,0.062),vec3f(0.185,0.198,0.112),v.q.y); let straw=vec3f(0.40,0.335,0.205); var alb=mix(green,straw,max(v.q.z*0.85,0.35*smoothstep(0.6,1.0,t)))*(0.75+0.5*v.q.w);
  let wrap=clamp(dot(v.n,L)*0.6+0.4,0.0,1.0); let thru=pow(max(dot(-Vw,L),0.0),3.0)*0.55; let deep=mix(0.30,1.0,smoothstep(0.0,0.7,t)); let c0=alb/PI*(F.sunE.rgb*(wrap*0.95+thru)*mix(0.35,1.0,smoothstep(0.05,0.6,t))+skyE[0].rgb*deep)*1.05;
  let d=distance(v.p,F.cam.xyz); let vd=-Vw; let c=mix(c0,skyS(vec3f(vd.x,0.015,vd.z),2.0).rgb,1.0-exp(-d/9000.0)); return vec4f(below(c,v.p),1.0); }
`;
const reefVS = /* wgsl */`
struct RI { p:vec4f, k:vec4f }   // place and angle; k: height at which to read the shade table, own number
@group(1) @binding(0) var<storage,read> R:array<RI>;
struct V { @builtin(position) c:vec4f, @location(0) p:vec3f, @location(1) n:vec3f, @location(2) l:vec3f, @location(3) @interpolate(flat) s:f32 }
fn place(p:vec3f,a:f32)->vec3f { let c=cos(a); let s=sin(a); return vec3f(p.x*c-p.z*s,p.y,p.x*s+p.z*c); }
`;
export const reefWGSL = frame + globals + reefVS + /* wgsl */`
@vertex fn vs(@location(0) p:vec3f,@location(1) n:vec4f,@builtin(instance_index) ii:u32)->V { let r=R[ii].p; let w=place(p,r.w)+r.xyz; return V(F.vp*vec4f(w,1.0),w,place(n.xyz,r.w),p+vec3f(0.0,R[ii].k.x,0.0),R[ii].k.y); }
@fragment fn fs(v:V)->@location(0) vec4f {
  var n=normalize(v.n); let V_=normalize(F.cam.xyz-v.p); let q=v.l+n*0.022; let ao=textureSampleLevel(aoT,sm,vec3f(q.x/1.30+0.5,q.z/1.30+0.5,q.y/1.50),0.0).x;
  let t=noise(v.l.xz*9.0+v.l.y*7.0+v.s*3.1)-0.5; let g=noise(v.l.xy*140.0+v.l.z*90.0)-0.5; let near=1.0-smoothstep(1.5,6.0,distance(v.p,F.cam.xyz));
  let alb=vec3f(0.46,0.445,0.41)*(1.0+0.12*t+0.14*g*near); let ws=level(v.p.xz); let wet=select(0.75,0.0,ws>v.p.y);
  return vec4f(below(lit(v.p,n,alb*mix(1.0,0.72,wet),ao*0.92+0.08,wet*0.5,V_),v.p),1.0); }
`;
export const shadowWGSL = frame + `@group(0) @binding(0) var<uniform> F:Fr;` + reefVS + /* wgsl */`@vertex fn vs(@location(0) p:vec3f,@builtin(instance_index) ii:u32)->@builtin(position) vec4f { let r=R[ii].p; return F.sh*vec4f(place(p,r.w)+r.xyz,1.0); }`;
// Side view: the same model, straight-on, with one scale for both directions
export const sectionWGSL = reefVS + /* wgsl */`
@group(0) @binding(0) var<uniform> M:mat4x4f; @group(0) @binding(1) var aoT:texture_3d<f32>; @group(0) @binding(2) var sm:sampler;
@vertex fn vs(@location(0) p:vec3f,@location(1) n:vec4f,@builtin(instance_index) ii:u32)->V { let r=R[ii].p; let w=place(p,r.w)+r.xyz; return V(M*vec4f(w,1.0),w,place(n.xyz,r.w),p+vec3f(0.0,R[ii].k.x,0.0),0.0); }
@fragment fn fs(v:V)->@location(0) vec4f { let n=normalize(v.n); let q=v.l+n*0.022; let ao=textureSampleLevel(aoT,sm,vec3f(q.x/1.30+0.5,q.z/1.30+0.5,q.y/1.50),0.0).x; let k=max(dot(n,normalize(vec3f(-0.5,0.75,0.6))),0.0); return vec4f(pow(vec3f(0.66,0.645,0.61)*(0.95*k*(0.35+0.65*ao)+0.50*ao*(0.6+0.4*n.y)+0.07),vec3f(1.0/2.2)),1.0); }
`;
export const waterWGSL = frame + globals + grid + /* wgsl */`
@group(2) @binding(0) var scn:texture_2d<f32>;
@group(2) @binding(1) var dps:texture_depth_multisampled_2d;
struct V { @builtin(position) c:vec4f, @location(0) p:vec3f }
@vertex fn vs(@builtin(vertex_index) vi:u32,@builtin(instance_index) ii:u32)->V { let g=gp(vi,ii); let k=P[ii].k.x; var h=0.0;
  if(k>0.5){ let sp=max(length(g-F.cam.xz)*0.03,0.5); h=F.sunW.w+textureSampleLevel(off,sr,offUV(g),log2(max(sp*2.0,1.0))).x; } else { h=smpA(g).x; }
  let p=vec3f(g.x,h,g.y); return V(F.vp*vec4f(p,1.0),p); }
fn wpos(uv:vec2f,z:f32)->vec3f { let q=F.ivp*vec4f(uv.x*2.0-1.0,1.0-uv.y*2.0,max(z,1e-7),1.0); return q.xyz/q.w; }
fn scnAt(uv:vec2f,t:vec3f)->vec3f { return textureSampleLevel(scn,sm,uv,0.0).rgb; }
@fragment fn fs(v:V)->@location(0) vec4f {
  let px=vec2i(v.c.xy); var cov=0.0; var zf=1.0; for(var i=0;i<4;i++){ let z=textureLoad(dps,px,i); if(z<v.c.z){cov+=0.25; zf=min(zf,z);} } if(cov==0.0){discard;} 
  let p=v.p; let dist=distance(p,F.cam.xyz); let Vw=(F.cam.xyz-p)/dist; let fw=dist*F.misc.x/max(abs(Vw.y),0.06);
  var sl=vec2f(0.0); var h=12.0; var foam=0.0; var vel=vec2f(0.0); var va=0.0;
  if(p.x<0.0){ let l=log2(max(fw*2.0,1.0)); let o=textureSampleLevel(off,sr,offUV(p.xz),l); sl=o.yz; va=max(o.w-dot(sl,sl),0.0); } else { let a=smpA(p.xz); let b=smpB(p.xz+(vec2f(noise(p.xz*1.9+3.0),noise(p.xz*1.9+27.0))-0.5)*0.8+(vec2f(noise(p.xz*5.3+61.0),noise(p.xz*5.3+83.0))-0.5)*0.3); sl=a.yz; h=a.w; foam=b.z; vel=b.xy; if(fw>0.15){ let dr=normalize(Vw.xz+vec2f(1e-5,0.0))*min(fw,6.0); var m=vec2f(0.0); var m2=0.0; var fo=0.0; for(var i=0;i<6;i++){ let o=dr*((f32(i)+0.5)/6.0-0.5); let t=smpA(p.xz+o).yz; m+=t/6.0; m2+=dot(t,t)/6.0; fo+=smpB(p.xz+o).z/6.0; } sl=m; va=max(m2-dot(m,m),0.0); foam=fo; } }
  if(h<0.004){discard;}
  let r=ripple(p.xz-F.misc.zw,fw); let calm=smoothstep(0.02,0.45,h); sl+=r.xy*calm; let var2=r.z*calm+va+0.0006;
  var N=normalize(vec3f(-sl.x,1.0,-sl.y)); let under=F.sun.w>0.5; let uv=v.c.xy/F.size.xy;
  let ph=F.cam.w*1.25+2.0*noise(p.xz*0.21+71.0); let f1=fract(ph); let f2=fract(ph+0.5); let w1=abs(2.0*f1-1.0);
  // foam: two cell textures of different size and angle, bent by slow noise and torn into patches, so no pattern repeats
  let fq=p.xz+(vec2f(noise(p.xz*1.3),noise(p.xz*1.3+19.0))-0.5)*0.16+(vec2f(noise(p.xz*0.37+5.0),noise(p.xz*0.37+43.0))-0.5)*0.55; let lf=log2(max(fw/3.1*640.0,1.0)); let rt=mat2x2f(0.79864,0.60182,-0.60182,0.79864);
  let vc=vel*0.62/(1.0+0.35*length(vel)); let d1=vc*(f1-0.5); let d2=vc*(f2-0.5); let fs1=mix(textureSampleLevel(foamT,sr,(fq-d1)/3.1,lf),textureSampleLevel(foamT,sr,(fq-d2)/3.1+0.37,lf),w1); var fs2=mix(textureSampleLevel(foamT,sr,rt*(fq-d1)/5.3,max(lf-0.8,0.0)),textureSampleLevel(foamT,sr,rt*(fq-d2)/5.3+0.61,max(lf-0.8,0.0)),w1); let bz=transpose(rt)*fs2.zw; fs2=vec4f(fs2.xy,bz);
  let fm0=textureSampleLevel(foamT,sr,vec2f(0.5),9.0); let fl=fm0+(0.55*fs1+0.45*fs2-fm0)/sqrt(w1*w1+(1.0-w1)*(1.0-w1))*0.86; let torn=cloud(p.xz*vec2f(0.55,0.33)-vel*0.15); let fb=cloud(p.xz*2.1+11.0);
  let rim=select(0.0,(1.0-smoothstep(0.010,0.045,h))*(0.25+0.75*noise(p.xz*1.7+51.0)),p.x>70.0); let fd=clamp(max(foam*1.15,rim*0.62),0.0,1.0); let fk=clamp(fd*mix(0.38+1.10*torn,1.0,smoothstep(0.84,1.0,fd)),0.0,1.0);
  // crisp walls between the bubbles close up, softer where they are smaller than a pixel; a thin milky film stays between them
  let fv=fl.x*0.98+fb*0.13+fk*0.17; let ew=mix(0.24,0.44,smoothstep(0.010,0.10,fw)); let lace=smoothstep(1.0-fk,1.0-fk+ew,fv)*smoothstep(0.02,0.14,fd); let fa=clamp(max(lace*(0.66+0.32*fk),0.20*smoothstep(0.12,0.75,fk)),0.0,0.97);
  if(under){ N=-N; let nv=max(dot(N,Vw),0.02); let I=-Vw; let R=refract(I,N,1.33333); var c:vec3f; let rf=reflect(I,N); let refl=F.rinf.rgb*F.rinf.w*(0.55+0.35*clamp(-rf.y,0.0,1.0));
    if(dot(R,R)<0.5){ c=refl; } else { let ct=abs(dot(R,N)); let rs=(1.3333*nv-ct)/(1.3333*nv+ct); let rp=(1.3333*ct-nv)/(1.3333*ct+nv); let fr=0.5*(rs*rs+rp*rp); let s=pow(max(dot(R,F.sun.xyz),0.0),900.0)*F.sunE.rgb*14.0; c=mix(skyS(vec3f(R.x,max(R.y,0.01),R.z),1.0).rgb*1.3+s,refl,fr); }
    c=mix(c,F.sunE.rgb*0.10+skyE[0].rgb*0.10,fa*0.8); return vec4f(below(c,p),cov); }
  let nv=max(dot(N,Vw),0.0); if(nv<0.02){ N=normalize(N+Vw*(0.02-nv+0.02)); } let mu=max(dot(N,Vw),0.02);
  // Fresnel, unpolarised, n = 1.333, softened by unresolved slope
  let st=sqrt(1.0-mu*mu)/1.3333; let ct=sqrt(1.0-st*st); let rs=(mu-1.3333*ct)/(mu+1.3333*ct); let rp=(ct-1.3333*mu)/(ct+1.3333*mu); let fr=0.5*(rs*rs+rp*rp)/(1.0+6.0*var2*pow(1.0-mu,3.0)*8.0);
  // refracted view of the bed and the reefs, with rejection of anything in front of the water
  let wp=wpos(uv,zf); let I=-Vw; let T=refract(I,N,0.75); let T0=refract(I,vec3f(0.0,1.0,0.0),0.75); let straight=distance(wp,p); let vd=max(p.y-wp.y,0.0); let tl=min(min(vd/max(-T.y,0.15),straight*1.4),30.0);
  let q=F.vp*vec4f(p+T*tl,1.0); let q0=F.vp*vec4f(p+T0*tl,1.0); var u2=uv; if(q.w>0.0&&q0.w>0.0){ u2=q.xy/q.w*vec2f(0.5,-0.5)+0.5; let e=abs(u2-0.5)*2.0; let k=1.0-smoothstep(0.45,1.0,max(e.x,e.y)); u2=mix(uv,u2,k*smoothstep(0.0,0.25,vd)); }
  let z2=textureLoad(dps,vec2i(clamp(u2,vec2f(0.0),vec2f(0.9999))*F.size.xy),0); var wq=wpos(u2,z2); if(z2>v.c.z||wq.y>p.y+0.02){ u2=uv; wq=wp; }
  let depth=max(p.y-wq.y,0.0); let path=depth/max(-T.y,0.2); let att=exp(-F.kd.rgb*path); let mu0=F.sun.y; 
  let inW=F.rinf.rgb*(1.0-exp(-F.kd.rgb*(path+depth/max(F.sunW.y,0.3)))); let crest=clamp((p.y-F.sunW.w)*0.9,0.0,0.8)*pow(max(dot(normalize(vec3f(I.x,0.0,I.z)),normalize(vec3f(F.sun.x,0.0,F.sun.z))),0.0),3.0);
  // the foam's shadow on the sand below
  var fsh=1.0; if(fd>0.03&&depth>0.01&&depth<1.5){ let o3=F.sunW.xz/F.sunW.y*depth; let l3=lf+0.6; let a3=mix(textureSampleLevel(foamT,sr,(fq-d1+o3)/3.1,l3).x,textureSampleLevel(foamT,sr,(fq-d2+o3)/3.1+0.37,l3).x,w1); let b3=mix(textureSampleLevel(foamT,sr,rt*(fq-d1+o3)/5.3,l3).x,textureSampleLevel(foamT,sr,rt*(fq-d2+o3)/5.3+0.61,l3).x,w1);
    let v3=(fm0.x+(0.55*a3+0.45*b3-fm0.x)/sqrt(w1*w1+(1.0-w1)*(1.0-w1))*0.86)*0.98+fb*0.13+fk*0.17; fsh=1.0-0.46*smoothstep(1.0-fk,1.36-fk,v3)*smoothstep(0.02,0.14,fd)*(1.0-smoothstep(0.5,1.5,depth)); }
  var c=scnAt(u2,p)*fsh*att*mix(1.0,0.5625,smoothstep(0.0,0.15,depth))+inW*(0.5625+1.3*crest); c*=1.0-fr;
  let Rf=reflect(I,normalize(mix(N,vec3f(0.0,1.0,0.0),0.0))); let rough=sqrt(var2); let sk=skyS(vec3f(Rf.x,max(abs(Rf.y),0.004),Rf.z),clamp(log2(1.0+rough*60.0),0.0,6.0)).rgb;
  let L=F.sun.xyz; let H=normalize(L+Vw); let nh=max(dot(N,H),1e-3); let a2=max(2.0*var2,2.5e-5); let t2=(1.0-nh*nh)/(nh*nh); let D=exp(-t2/a2)/(PI*a2*nh*nh*nh*nh); let vh=max(dot(Vw,H),0.0); let F5=0.02+0.98*pow(1.0-vh,5.0);
  let glint=min(D*F5/(4.0*max(mu,0.08)),900.0)*step(0.0,dot(N,L)); let sh=1.0; c+=sk*fr+F.sunE.rgb*glint*sh;
  let thick=clamp(fk*0.7+lace*0.5,0.0,1.0); let bq=(fq-d1)*vec2f(2.3,1.5); let b0=noise(bq); let bs=vec2f(noise(bq+vec2f(0.25,0.0))-b0,noise(bq+vec2f(0.0,0.25))-b0); let cq=(fq-d1)*6.1+9.0; let c0=noise(cq); let cs=vec2f(noise(cq+vec2f(0.25,0.0))-c0,noise(cq+vec2f(0.0,0.25))-c0);
  // froth stands up in soft heaps; between the bubbles light is lost
  let fN=normalize(N-vec3f(fl.z,0.0,fl.w)*(0.20+0.16*thick)-vec3f(bs.x,0.0,bs.y)*1.5*thick-vec3f(cs.x,0.0,cs.y)*0.75*thick); let hol=mix(0.60,1.0,smoothstep(0.12,0.60,fl.x*0.62+fl.y*0.38)); let heap=0.80+0.20*smoothstep(0.15,0.65,b0*0.6+c0*0.4);
  let fc=vec3f(0.965,0.972,0.975)*mix(1.0,hol,1.0-0.45*thick)*mix(1.0,heap,thick)*1.10/PI*(F.sunE.rgb*(max(dot(fN,L),0.0)*0.92+0.07)+skyE[0].rgb*1.05); c=mix(c,fc,fa);
  let hz=1.0-exp(-dist/7000.0); c=mix(c,skyS(vec3f(I.x,0.012,I.z),2.0).rgb,hz);
  let edge=smoothstep(0.004,0.03,h); return vec4f(c,cov*edge); }
`;
export const skyWGSL = frame + globals + /* wgsl */`
struct V { @builtin(position) c:vec4f, @location(0) u:vec2f }
@vertex fn vs(@builtin(vertex_index) i:u32)->V { let u=vec2f(f32((i<<1u)&2u),f32(i&2u)); return V(vec4f(u*2.0-1.0,0.0,1.0),u*2.0-1.0); }
@fragment fn fs(v:V)->@location(0) vec4f { let q=F.ivp*vec4f(v.u,1e-6,1.0); let d=normalize(q.xyz/q.w-F.cam.xyz); if(F.sun.w>0.5){ return vec4f(F.rinf.rgb*F.rinf.w*(0.55+0.75*clamp(d.y+0.25,0.0,1.0)),1.0); }
  let u=skyUV(vec3f(d.x,max(d.y,0.0),d.z)); let hv=0.5/f32(textureDimensions(skyH).y); var c=textureSampleLevel(skyH,sr,vec2f(u.x,clamp(u.y,hv,1.0-hv)),0.0).rgb; let m=dot(d,F.sun.xyz); c+=F.sunE.rgb*smoothstep(0.99996,0.99999,m)*1500.0; return vec4f(c,1.0); }
`;
export const toneWGSL = /* wgsl */`
@group(0) @binding(0) var t:texture_2d<f32>; @group(0) @binding(1) var s:sampler; @group(0) @binding(2) var<uniform> e:vec4f;
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f { return vec4f(vec2f(f32((i<<1u)&2u),f32(i&2u))*2.0-1.0,0.0,1.0); }
fn agx(x:vec3f)->vec3f { let m=mat3x3f(0.842479062253094,0.0423282422610123,0.0423756549057051,0.0784335999999992,0.878468636469772,0.0784336,0.0792237451477643,0.0791661274605434,0.879142973793104);
  let v=clamp((log2(max(m*x,vec3f(1e-10)))+12.47393)/(4.026069+12.47393),vec3f(0.0),vec3f(1.0)); let a=v*v; let b=a*a; var c=15.5*b*a-40.14*b*v+31.96*b-6.868*a*v+0.4298*a+0.1191*v-0.00232;
  let l=dot(c,vec3f(0.2126,0.7152,0.0722)); c=l+(pow(max(c,vec3f(0.0)),vec3f(1.22))-l)*1.38;
  let i=mat3x3f(1.19687900512017,-0.0528968517574562,-0.0529716355144438,-0.0980208811401368,1.15190312990417,-0.0980434501171241,-0.0990297440797205,-0.0989611768448433,1.15107367264116); return clamp(i*c,vec3f(0.0),vec3f(1.0)); }
fn at(u:vec2f)->vec3f { return min(textureSampleLevel(t,s,u,0.0).rgb,vec3f(60.0))*e.z; }
fn lu(c:vec3f)->f32 { let y=dot(c,vec3f(0.25,0.65,0.10)); return sqrt(y/(1.0+y)); }
fn smoothed(u:vec2f)->vec3f { let q=1.0/e.xy; let c=at(u); let m=lu(c); let a=lu(at(u+q*vec2f(-0.5,-0.5))); let b=lu(at(u+q*vec2f(0.5,-0.5))); let d=lu(at(u+q*vec2f(-0.5,0.5))); let f=lu(at(u+q*vec2f(0.5,0.5)));
  let lo=min(m,min(min(a,b),min(d,f))); let hi=max(m,max(max(a,b),max(d,f))); if(hi-lo<max(0.025,hi*0.08)){ return c; }
  var g=vec2f(-((a+b)-(d+f)),(a+d)-(b+f)); g=clamp(g/(min(abs(g.x),abs(g.y))+max((a+b+d+f)*0.03,0.004)),vec2f(-8.0),vec2f(8.0))*q;
  let n=0.5*(at(u-g/6.0)+at(u+g/6.0)); let w=0.5*n+0.25*(at(u-g*0.5)+at(u+g*0.5)); let l=lu(w); return select(w,n,l<lo||l>hi); }
@fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f { let c=smoothed(p.xy/e.xy); let n=fract(52.9829189*fract(dot(p.xy,vec2f(0.06711056,0.00583715))))-0.5; return vec4f(agx(c)+n/255.0,1.0); }
`;
// ---- compute ----
export const packWGSL = frame + /* wgsl */`
struct K { tide:f32, dt:f32, a:f32, b:f32 }
@group(0) @binding(0) var<uniform> k:K; @group(0) @binding(1) var<storage,read> S:array<vec4f>; @group(0) @binding(2) var<storage,read> Z:array<vec2f>;
@group(0) @binding(3) var<storage,read> f0:array<vec2f>; @group(0) @binding(4) var<storage,read_write> f1:array<vec2f>; @group(0) @binding(5) var oA:texture_storage_2d_array<rgba16float,write>; @group(0) @binding(6) var oB:texture_storage_2d_array<rgba16float,write>;
fn ix(i:i32,j:i32,l:u32)->u32 { var y=j; if(y<0){y+=NY;} if(y>=NY){y-=NY;} return l*u32(NX*NY)+u32(y*NX+clamp(i,0,NX-1)); }
fn w(i:i32,j:i32,l:u32,me:f32)->f32 { let q=ix(i,j,l); let s=S[q].x; return select(me,s,s-Z[q-l*u32(NX*NY)].x>0.004); }
// 3x3 binomial filter over wet neighbours, for the picture only (under 1 % on the shortest simulated wave)
fn ws(i:i32,j:i32,l:u32,me:f32)->f32 { let c=w(i,j,l,me); return 0.25*c+0.125*(w(i-1,j,l,c)+w(i+1,j,l,c)+w(i,j-1,l,c)+w(i,j+1,l,c))+0.0625*(w(i-1,j-1,l,c)+w(i+1,j-1,l,c)+w(i-1,j+1,l,c)+w(i+1,j+1,l,c)); }
@group(0) @binding(7) var<storage,read_write> sf:array<vec2f>;   // smoothed level, 1 where wet
@compute @workgroup_size(16,8) fn smooth_(@builtin(global_invocation_id) G:vec3u){ let q=ix(i32(G.x),i32(G.y),G.z); let s=S[q].x; let wet=s-Z[q-G.z*u32(NX*NY)].x>0.004; sf[q]=vec2f(select(s,ws(i32(G.x),i32(G.y),G.z,s),wet),select(0.0,1.0,wet)); }
fn sm(i:i32,j:i32,l:u32,me:f32)->f32 { let v=sf[ix(i,j,l)]; return select(me,v.x,v.y>0.5); }
fn bk(i:i32,j:i32,l:u32)->f32 { return select(0.0,1.0,S[ix(i,j,l)].w>1.0); }
fn brk(i:i32,j:i32,l:u32)->f32 { return 0.25*bk(i,j,l)+0.125*(bk(i-1,j,l)+bk(i+1,j,l)+bk(i,j-1,l)+bk(i,j+1,l))+0.0625*(bk(i-1,j-1,l)+bk(i+1,j-1,l)+bk(i-1,j+1,l)+bk(i+1,j+1,l)); }
fn fo(p:vec2f,l:u32)->f32 { let i=vec2i(floor(p)); let f=fract(p); return mix(mix(f0[ix(i.x,i.y,l)].x,f0[ix(i.x+1,i.y,l)].x,f.x),mix(f0[ix(i.x,i.y+1,l)].x,f0[ix(i.x+1,i.y+1,l)].x,f.x),f.y); }
@compute @workgroup_size(16,8) fn main(@builtin(global_invocation_id) G:vec3u){ let i=i32(G.x); let j=i32(G.y); let l=G.z; let q=ix(i,j,l); let s=S[q]; let z=Z[q-l*u32(NX*NY)].x; let h=s.x-z;
  let lv=sf[q].x; let sx=(sm(i+1,j,l,lv)-sm(i-1,j,l,lv))*0.5/DX; let sz=(sm(i,j+1,l,lv)-sm(i,j-1,l,lv))*0.5/DX; let wet=h>0.004; let v=select(vec2f(0.0),s.yz/max(h,0.05),wet);
  // surface water in a bore moves at about the wave speed; elsewhere foam drifts with the flow
  var fm=fo(vec2f(f32(i),f32(j))-v*k.dt/DX,l); let br=select(0.0,brk(i,j,l),h>0.03); let life=mix(9.0,3.6,clamp(h/0.5,0.0,1.0)); fm*=exp(-k.dt/life); fm+=(1.0-fm)*(1.0-exp(-k.dt*6.0*br)); if(!wet){ fm*=exp(-k.dt*0.8); }
  var we=f0[q].y*exp(-k.dt/45.0); if(h>0.006){ we=1.0; } f1[q]=vec2f(fm,we);
  textureStore(oA,vec2i(G.xy),l,vec4f(select(s.x,lv,h>0.05),clamp(sx,-1.5,1.5),clamp(sz,-1.5,1.5),h)); textureStore(oB,vec2i(G.xy),l,vec4f(v,fm,we)); }
`;
export const wavesWGSL = frame + /* wgsl */`
struct C { k:vec2f, a:f32, w:f32, ph:f32, p0:f32, p1:f32, p2:f32 }
@group(0) @binding(0) var<uniform> k:vec4f; @group(0) @binding(1) var<storage,read> Q:array<C>; @group(0) @binding(2) var<storage,read> R:array<vec4f>; @group(0) @binding(3) var oO:texture_storage_2d<rgba16float,write>; @group(0) @binding(4) var oR:texture_storage_2d_array<rgba16float,write>;
@compute @workgroup_size(16,8) fn offs(@builtin(global_invocation_id) G:vec3u){ let p=vec2f(G.xy)*0.5; var o=vec3f(0.0); for(var i=0u;i<u32(k.y);i++){ let q=Q[i]; let t=dot(q.k,p)-q.ph; let s=sin(t); o+=vec3f(q.a*cos(t),-q.a*q.k*s); } textureStore(oO,vec2i(G.xy),vec4f(o,dot(o.yz,o.yz))); }
@compute @workgroup_size(16,16) fn rips(@builtin(global_invocation_id) G:vec3u){ let u=vec2f(G.xy)/256.0*2.0*PI; var o=vec3f(0.0); for(var i=0u;i<48u;i++){ let q=R[G.z*48u+i]; let kk=2.0*PI*length(q.xy)/RS[G.z]; let t=dot(q.xy,u)-q.z; o+=vec3f(q.xy/length(q.xy)*q.w*-sin(t),q.w/kk*cos(t)); } textureStore(oR,vec2i(G.xy),G.z,vec4f(o.xy,dot(o.xy,o.xy),o.z)); }
`;
export const noiseWGSL = frame + /* wgsl */`
@group(0) @binding(0) var o:texture_storage_2d_array<rgba16float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) G:vec3u){ textureStore(o,vec2i(G.xy),0,vec4f(hash2(vec2f(G.xy)+0.0).x,0.0,0.0,1.0)); }
`;
export const mipWGSL = /* wgsl */`
@group(0) @binding(0) var i:texture_2d_array<f32>; @group(0) @binding(1) var o:texture_storage_2d_array<rgba16float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) G:vec3u){ let d=textureDimensions(o); if(any(G.xy>=d.xy)){return;} let p=vec2i(G.xy)*2; let l=G.z; textureStore(o,vec2i(G.xy),l,0.25*(textureLoad(i,p,l,0)+textureLoad(i,p+vec2i(1,0),l,0)+textureLoad(i,p+vec2i(0,1),l,0)+textureLoad(i,p+vec2i(1,1),l,0))); }
`;
export const causticWGSL = frame + /* wgsl */`
@group(0) @binding(0) var rip:texture_2d_array<f32>; @group(0) @binding(1) var sr:sampler;
const CN=300u;   // squares of light along each side
struct V { @builtin(position) c:vec4f, @location(0) a:vec2f, @location(1) b:vec2f }
@vertex fn vs(@builtin(vertex_index) i:u32,@builtin(instance_index) n:u32)->V { let q=i/6u; let o=array<vec2f,6>(vec2f(0.0,0.0),vec2f(1.0,0.0),vec2f(0.0,1.0),vec2f(0.0,1.0),vec2f(1.0,0.0),vec2f(1.0,1.0))[i%6u]; let u=(vec2f(f32(q%CN),f32(q/CN))+o)*(300.0/256.0)/f32(CN)-22.0/256.0;
  let s=textureSampleLevel(rip,sr,u,1,0.0).xy*0.9; let d=select(0.55,1.6,n==1u); let b=u-s*0.25*d/7.3; return V(vec4f(b.x*2.0-1.0,1.0-b.y*2.0,0.0,1.0),u,b); }
@fragment fn fs(v:V)->@location(0) vec4f { let a=abs(determinant(mat2x2f(dpdx(v.a),dpdy(v.a)))); let b=abs(determinant(mat2x2f(dpdx(v.b),dpdy(v.b)))); return vec4f(min(a/max(b,1e-12),12.0),0.0,0.0,1.0); }
`;
export const foamWGSL = frame + /* wgsl */`
@group(0) @binding(0) var o:texture_storage_2d_array<rgba16float,write>;
fn cell(p:vec2f,n:f32)->f32 { let i=floor(p*n); let f=fract(p*n); var a=9.0; var b=9.0; for(var y=-1;y<=1;y++){ for(var x=-1;x<=1;x++){ let g=vec2f(f32(x),f32(y)); let c=(i+g+n)%n; let d=length(g+hash2(c+n*7.0)*0.9-f); if(d<a){b=a;a=d;}else if(d<b){b=d;} } } return b-a; }
fn lace(p:vec2f)->vec2f { let q=p+0.012*vec2f(sin(p.y*2.0*PI*3.0),sin(p.x*2.0*PI*4.0))+0.004*vec2f(sin(p.y*2.0*PI*11.0),sin(p.x*2.0*PI*13.0)); let a=1.0-smoothstep(0.0,0.42,cell(q,7.0)); let b=1.0-smoothstep(0.0,0.45,cell(q+0.31,17.0)); let c=1.0-smoothstep(0.0,0.5,cell(q+0.73,43.0)); let d=1.0-smoothstep(0.0,0.6,cell(q+0.19,97.0)); return vec2f(0.42*a+0.30*b+0.18*c+0.10*d,0.4*c+0.6*d); }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) G:vec3u){ let e=1.0/1024.0; let p=vec2f(G.xy)*e; let a=lace(p); let b=lace(p+vec2f(e,0.0)).x; let c=lace(p+vec2f(0.0,e)).x; textureStore(o,vec2i(G.xy),0,vec4f(a,vec2f(b-a.x,c-a.x)*0.18)/vec4f(1.0,1.0,8.0*e,8.0*e)); }
`;
export const sandWGSL = frame + /* wgsl */`
@group(0) @binding(0) var o:texture_storage_2d_array<rgba16float,write>;
fn pn(p:vec2f,n:f32)->f32 { let q=p*n; let i=floor(q); let f=q-i; let u=f*f*(3.0-2.0*f); let k=n*3.0+1.0; let a=(i+n)%n; let b=(i+1.0+n)%n; return mix(mix(hash2(a+k).x,hash2(vec2f(b.x,a.y)+k).x,u.x),mix(hash2(vec2f(a.x,b.y)+k).x,hash2(b+k).x,u.x),u.y); }
// old footprints and wind hollows: soft pits of different depth with a low rim
fn pits(p:vec2f,n:f32)->f32 { let i=floor(p*n); let f=fract(p*n); var h=0.0; for(var y=-1;y<=1;y++){ for(var x=-1;x<=1;x++){ let g=vec2f(f32(x),f32(y)); let c=(i+g+n)%n; let r=hash2(c+n*5.0); let e=hash2(c+n*11.0); var d=g+0.15+0.7*r-f; let a=e.x*6.283; d=vec2f(d.x*cos(a)-d.y*sin(a),(d.x*sin(a)+d.y*cos(a))*1.5); let l=dot(d,d)/(0.10+0.10*e.y); h+=(e.y*0.8+0.2)*(0.35*l-1.0)*exp(-l); } } return h; }
fn height(p:vec2f)->f32 { let q=p+0.02*vec2f(pn(p,9.0),pn(p+0.37,9.0)); return 0.016*pits(q,6.0)+0.007*pits(q+0.41,13.0)+0.012*(pn(p,5.0)-0.5)+0.007*(pn(p,12.0)-0.5)+0.0045*(pn(p,27.0)-0.5)+0.0026*(pn(p,61.0)-0.5)+0.0013*(pn(p,139.0)-0.5)+0.0006*(pn(p,300.0)-0.5); }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) G:vec3u){ let e=1.0/1024.0; let p=(vec2f(G.xy)+0.5)*e; let h=height(p); let s=vec2f(height(p+vec2f(e,0.0))-h,height(p+vec2f(0.0,e))-h)/(2.4*e);
  let r=hash2(vec2f(G.xy)+0.5); let r2=hash2(vec2f(G.xy/2u)+77.0); var g=0.80+0.40*r.x; if(r2.x>0.965){ g*=0.50; } if(r2.x<0.012){ g*=1.55; }   // dark mineral grains, bits of shell
  textureStore(o,vec2i(G.xy),0,vec4f(s,g*(0.94+0.12*pn(p,17.0)),clamp(0.5+h/0.044,0.0,1.0))); }
`;
const air = /* wgsl */`
const RG=6360000.0; const RT=6460000.0; const bR=vec3f(5.802e-6,13.558e-6,33.1e-6); const bM=6.0e-6; const bO=vec3f(0.65e-6,1.881e-6,0.085e-6);
fn hit(p:vec3f,d:vec3f,r:f32)->f32 { let b=dot(p,d); return -b+sqrt(max(b*b-dot(p,p)+r*r,0.0)); }
fn den(h:f32)->vec3f { return vec3f(exp(-h/8000.0),exp(-h/1200.0),max(0.0,1.0-abs(h-25000.0)/15000.0)); }
fn ext(d:vec3f)->vec3f { return bR*d.x+vec3f(bM*1.11)*d.y+bO*d.z; }
fn od(p:vec3f,d:vec3f)->vec3f { let L=hit(p,d,RT); var a=vec3f(0.0); for(var i=0;i<12;i++){ let t=(f32(i)+0.5)/12.0; a+=den(length(p+d*L*t*t)-RG)*2.0*t; } return exp(-ext(a*L/12.0)); }
fn air(d:vec3f)->vec3f { let p=vec3f(0.0,RG+3.0,0.0); let L=hit(p,d,RT); let m=dot(d,s.xyz); let pR=0.0596831*(1.0+m*m); let g=0.78; let pM=0.0795775*(1.0-g*g)/pow(1.0+g*g-2.0*g*m,1.5); var T=vec3f(1.0); var c=vec3f(0.0); var t0=0.0;
  for(var i=1;i<=32;i++){ let t1=L*pow(f32(i)/32.0,2.2); let q=p+d*(t0+t1)*0.5; let ds=t1-t0; let n=den(length(q)-RG); let e=ext(n); let st=od(q,s.xyz); let sc=bR*n.x*(pR*st+0.030*(0.4+st))+bM*n.y*(pM*st+0.045*(0.4+st)); c+=T*sc*(1.0-exp(-e*ds))/max(e,vec3f(1e-12)); T*=exp(-e*ds); t0=t1; } return c*s.w; }
fn dir(u:vec2f)->vec3f { let y=(1.0-u.y)*(1.0-u.y); let a=(u.x-0.5)*2.0*PI; let r=sqrt(max(1.0-y*y,0.0)); return vec3f(r*cos(a),y,r*sin(a)); }
`;
// The clear sky, 256 x 256; it is smooth, so this is enough
export const atmosWGSL = frame + /* wgsl */`
@group(0) @binding(0) var<uniform> K:array<vec4f,2>; @group(0) @binding(1) var o:texture_storage_2d_array<rgba16float,write>;
var<private> s:vec4f;
` + air + /* wgsl */`
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) G:vec3u){ s=K[0]; textureStore(o,vec2i(G.xy),0,vec4f(air(dir((vec2f(G.xy)+0.5)/256.0)),1.0)); }
`;
// Clouds: fair-weather cumulus between 900 and 1900 m, marched through a 3D density and lit by the sun, under thin high cirrus.
// hi: the sharp picture you see, a strip at a time. lo: the small one that the water mirrors. irr: light from the whole sky.
export const cloudsWGSL = frame + /* wgsl */`
@group(0) @binding(0) var<uniform> K:array<vec4f,2>; @group(0) @binding(1) var o:texture_storage_2d_array<rgba16float,write>; @group(0) @binding(2) var<storage,read_write> E:array<vec4f>; @group(0) @binding(3) var src:texture_2d<f32>; @group(0) @binding(4) var nz:texture_2d<f32>; @group(0) @binding(5) var sr:sampler;
var<private> s:vec4f;
` + air + /* wgsl */`
fn n2(p:vec2f)->f32 { let i=floor(p); let f=p-i; return textureSampleLevel(nz,sr,(i+f*f*(3.0-2.0*f)+0.5)/256.0,0.0).x; }
fn n3(p:vec3f)->f32 { let i=floor(p); let f=p-i; let u=f*f*(3.0-2.0*f); let q=i.xy+vec2f(37.0,17.0)*i.z+u.xy+0.5; return mix(textureSampleLevel(nz,sr,q/256.0,0.0).x,textureSampleLevel(nz,sr,(q+vec2f(37.0,17.0))/256.0,0.0).x,u.z); }
fn f2(p:vec2f)->f32 { return 0.5*n2(p)+0.25*n2(p*2.03+7.0)+0.125*n2(p*4.1+13.0)+0.0625*n2(p*8.3+23.0)+0.03*n2(p*16.9+3.0); }
const B0=900.0; const B1=1750.0;
fn cover(p:vec2f)->f32 { return smoothstep(0.50,0.80,0.50*n2(p/4300.0+vec2f(11.3,4.7))+0.50*n2(p/1500.0+vec2f(3.1,8.2)))*smoothstep(4200.0,9000.0,length(p)); }
fn dens(p:vec3f,c:f32,fine:bool)->f32 { let y=(p.y-B0)/(B1-B0); if(y<0.0||y>1.0||c<0.01){return 0.0;} let q=vec3f(p.x,p.y*1.15,p.z).xzy/360.0; var n=0.56*n3(q)+0.27*n3(q*2.07+5.0); if(fine){ n+=0.13*n3(q*4.4+9.0)+0.075*n3(q*9.3+2.0)+0.04*n3(q*19.0+4.0); } else { n+=0.12; }
  let top=0.22+0.78*c; let shape=c*smoothstep(0.0,0.07,y)*(1.0-smoothstep(top*0.45,top,y)); return clamp((n-1.0+0.86*shape)*3.0,0.0,1.0); }
fn sky(d:vec3f,px:vec2f)->vec3f { let u=skyUV(d); let c0=textureSampleLevel(src,sr,vec2f(u.x,clamp(u.y,0.002,0.998)),0.0).rgb; if(d.y<0.012){return c0;} let sun=od(vec3f(0.0,RG+2000.0,0.0),s.xyz)*s.w; let m=dot(d,s.xyz); var c=c0;
  { let q=d.xz/(d.y+0.05); let big=f2(q*0.55+vec2f(3.1,8.2)); let f=f2(q*vec2f(1.1,2.3)+big*2.2); let a=smoothstep(0.52,0.92,f*0.62+big*0.50); c=mix(c,sun*(0.060+0.10*pow(max(m,0.0),14.0))+c*0.75,a*0.55*smoothstep(0.03,0.22,d.y)); }   // cirrus
  let t0=B0/d.y; let t1=min(B1/d.y,t0+15000.0); let nn=clamp(i32((t1-t0)/85.0),16,110); let dt=(t1-t0)/f32(nn); var T=1.0; var L=vec3f(0.0); var tm=0.0; var wt=0.0; let zen=textureSampleLevel(src,sr,vec2f(u.x,0.35),0.0).rgb; let ph=0.75+1.5*pow(max(m,0.0),6.0);
  for(var i=0;i<nn;i++){ let t=t0+dt*(f32(i)+0.25+0.5*hash2(px).x); let p=d*t; let cv=cover(p.xz); if(cv<0.01){continue;} let e=dens(p,cv,true); if(e<=0.002){continue;}
    var od1=0.0; for(var j=1;j<=4;j++){ let q=p+s.xyz*70.0*f32(j*j)*0.6; od1+=dens(q,cv,false)*70.0*(f32(j)*1.2-0.6); } let tau=od1*0.011; let li=0.62*exp(-tau)+0.30*exp(-tau*0.30)+0.08; let y=(p.y-B0)/(B1-B0); let col=sun*0.27*ph*li+zen*(0.62+0.80*y)+sun*0.030;
    let a=1.0-exp(-e*0.016*dt); L+=T*a*col; tm+=T*a*t; wt+=T*a; T*=1.0-a; if(T<0.02){break;} }
  if(wt>0.0){ let hz=exp(-(tm/wt)/26000.0); c=mix(c,L/wt,wt*hz*smoothstep(0.012,0.05,d.y)); } return c; }
@compute @workgroup_size(8,8) fn hi(@builtin(global_invocation_id) G:vec3u){ s=K[0]; let g=vec2u(G.x,G.y+u32(K[1].x)); let D=vec2f(textureDimensions(o).xy); textureStore(o,vec2i(g),0,vec4f(sky(dir((vec2f(g)+0.5)/D),vec2f(g)),1.0)); }
@compute @workgroup_size(8,8) fn lo(@builtin(global_invocation_id) G:vec3u){ let w=i32(textureDimensions(src).x)/1024; var c=vec3f(0.0); for(var i=0;i<w;i++){ c+=textureLoad(src,vec2i(i32(G.x)*w+i,i32(G.y)),0).rgb; } let u=(vec2f(G.xy)+0.5)/vec2f(1024.0,512.0); c=mix(textureSampleLevel(nz,sr,vec2f(u.x,clamp(u.y,0.002,0.998)),0.0).rgb,c/f32(w),0.35); textureStore(o,vec2i(G.xy),0,vec4f(c,1.0)); }   // clouds are mirrored faintly: at full strength they speckle the water
@compute @workgroup_size(1) fn irr(){ s=K[0]; var e=vec3f(0.0); for(var i=0;i<256;i++){ let r=sqrt((f32(i)+0.5)/256.0); let a=f32(i)*2.399963; let u=skyUV(vec3f(r*cos(a),sqrt(1.0-r*r),r*sin(a))); e+=textureSampleLevel(src,sr,vec2f(u.x,clamp(u.y,0.02,0.98)),3.0).rgb; } E[0]=vec4f(e*PI/256.0,0.0); E[1]=vec4f(od(vec3f(0.0,RG+3.0,0.0),s.xyz)*s.w,0.0); }
`;
