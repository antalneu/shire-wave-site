// Madsen-Sorensen (1992) Boussinesq equations, B = 1/15, solved for the still-water depth d on a square grid.
//   w_t + P_x + Q_y = 0
//   (1 - (1/3) d d_x D_x - (B+1/3) d^2 D_xx) P_t = F + [cross terms in Q_t]      (Q symmetric)
// Fluxes: HLL with 5th-order upwind reconstruction in smooth water, minmod MUSCL in breaking waves, and
// limited hydrostatic reconstruction (Audusse et al. 2004) at the shoreline. All three keep still water still.
// Breaking: Kennedy et al. (2000) onset and age; dispersion is switched off inside breakers so they become bores (Tonelli & Petti 2009).
// Time: 2nd-order Adams-Bashforth. (3rd order allows only 0.55/4 = 0.14 for the Courant number in 2-D breakers, 2nd order 1/4.)
// State: (w surface level, P, Q fluxes, breaking age).
export const solverWGSL = /* wgsl */`
struct Cfg { nx:u32, ny:u32, ns:u32, ncomp:u32,  dx:f32, dt:f32, x0:f32, y0:f32,  tide:f32, cd:f32, reefH:f32, reefLam:f32,  nrel:u32, manning:f32, disp:f32, reefPhi:f32 }
struct Step { tau:f32, ring:u32, n:u32, dtide:f32,  ramp:f32, tstat:f32, log:u32, nprobe:u32 }
struct Comp { k:vec2f, a:f32, w:f32, ph:f32, p0:f32, p1:f32, p2:f32 }
@group(0) @binding(0) var<uniform> c:Cfg;
@group(0) @binding(1) var<storage,read_write> S:array<vec4f>;
@group(0) @binding(2) var<storage,read> Z:array<vec2f>;         // bed level, reef: whole part = height in mm (0: c.reefH), rest = half the cover fraction
@group(0) @binding(3) var<storage,read_write> E:array<vec4f>;    // 2 time levels of (w_t, Fx, Fy)
@group(0) @binding(4) var<storage,read_write> D:array<vec4f>;    // increments (dw, dP, dQ), new breaking age
@group(0) @binding(5) var<storage,read_write> D0:array<vec4f>;   // previous increments
@group(0) @binding(6) var<storage,read_write> W:array<f32>;      // tridiagonal work space
@group(0) @binding(7) var<storage,read> C:array<Comp>;
@group(0) @binding(8) var<storage,read_write> M:array<vec2f>;    // running mean and mean square of the surface
@group(0) @binding(9) var<storage,read_write> LOG:array<vec4f>;
@group(0) @binding(10) var<storage,read> PR:array<u32>;
@group(1) @binding(0) var<uniform> s:Step;

const g=9.81; const Bm=0.06666667; const kap=0.4; const PAD=64; const HOLD=1.0;
fn n1()->u32 { return c.nx*c.ny; }
// Neighbour indices. Offsets are at most 3 cells, so one wrap is enough: integer division is slow on small graphics chips.
fn at(i:i32,j:i32)->u32 { let ny=i32(c.ny); let nx=i32(c.nx); var ii=i; if(ii<0){ii=-1-ii;} if(ii>=nx){ii=2*nx-1-ii;} var jj=j; if(jj<0){jj+=ny;} if(jj>=ny){jj-=ny;} return u32(jj*nx+ii); }
struct Cel { eta:f32, p:f32, q:f32, h:f32, d:f32, age:f32 }
fn cel(i:i32,j:i32,b:u32)->Cel { let k=at(i,j); let v=S[b+k]; let z=Z[k].x; let f=select(1.0,-1.0,i<0||i>=i32(c.nx)); return Cel(v.x-c.tide,v.y*f,v.z,v.x-z,c.tide-z,v.w); }
fn mm(a:f32,b:f32)->f32 { return select(0.0,sign(a)*min(abs(a),abs(b)),a*b>0.0); }
fn lim(a:f32,b:f32,e:f32)->f32 { let l=b-a; let r=e-b; return 0.5*mm(mm(1.5*l,1.5*r),0.5*(l+r)); }
fn lim3(a:vec3f,b:vec3f,e:vec3f)->vec3f { return vec3f(lim(a.x,b.x,e.x),lim(a.y,b.y,e.y),lim(a.z,b.z,e.z)); }
fn up5(a:vec3f,b:vec3f,m:vec3f,e:vec3f,f:vec3f)->vec3f { return (2.0*a-13.0*b+47.0*m+27.0*e-3.0*f)/60.0; }
// Flux through the face between cells 2 and 3 of a six-cell line. n = normal flux, t = transverse flux.
// Returns mass flux, normal momentum as seen by cell 2, as seen by cell 3, transverse momentum.
// Each cell is (level, normal flux, transverse flux) with its depth h; d2, d3: still-water depths; rough: a breaker is near.
const WET=0.004;
fn vel(q:vec3f,h0:f32)->vec2f { let h=max(h0,0.0); return q.yz*(2.0*h/(h*h+max(h*h,2.5e-5))); }
fn face(q0:vec3f,q1:vec3f,q2:vec3f,q3:vec3f,q4:vec3f,q5:vec3f,h0:f32,h1:f32,hc2:f32,hc3:f32,h4:f32,h5:f32,d2:f32,d3:f32,rough:bool)->vec4f {
  let hm=min(min(min(h0,h1),min(hc2,hc3)),min(h4,h5));
  if(hm<0.06){
    let h2=max(hc2,0.0); let h3=max(hc3,0.0); let e2=q2.x; let e3=q3.x; if(h2<1e-4&&h3<1e-4){ return vec4f(0.0,0.5*g*e2*e2,0.5*g*e3*e3,0.0); }
    var el=e2; var er=e3; var hl=h2; var hr=h3; let v1=vel(q1,h1); let v2=vel(q2,h2); let v3=vel(q3,h3); let v4=vel(q4,h4); var ql=v2; var qr=v3;
    if(min(min(h1,h2),h3)>WET){ el+=lim(q1.x,e2,e3); hl+=lim(h1,h2,h3); ql+=vec2f(lim(v1.x,v2.x,v3.x),lim(v1.y,v2.y,v3.y)); }
    if(min(min(h4,h2),h3)>WET){ er-=lim(e2,e3,q4.x); hr-=lim(h2,h3,h4); qr-=vec2f(lim(v2.x,v3.x,v4.x),lim(v2.y,v3.y,v4.y)); }
    let dm=min(hl-el,hr-er); let a=max(0.0,el+dm); let b=max(0.0,er+dm); let ul=ql.x; let ur=qr.x; let cl=sqrt(g*a); let cr=sqrt(g*b);
    let kl=0.5*g*e2*e2+g*h2*(el-e2); let kr=0.5*g*e3*e3+g*h3*(er-e3);
    var sl=min(ul-cl,ur-cr); var sr=max(ul+cl,ur+cr); if(a<=0.0){sl=ur-2.0*cr;} if(b<=0.0){sr=ul+2.0*cl;}
    sl=min(sl,0.0); sr=max(sr,0.0); if(sr-sl<1e-6){ return vec4f(0.0,kl-0.5*g*a*a,kr-0.5*g*b*b,0.0); }
    let fm=(sr*a*ul-sl*b*ur+sl*sr*(b-a))/(sr-sl);
    let fq=(sr*(a*ul*ul+0.5*g*a*a)-sl*(b*ur*ur+0.5*g*b*b)+sl*sr*(b*ur-a*ul))/(sr-sl);
    return vec4f(fm,fq-0.5*g*a*a+kl,fq-0.5*g*b*b+kr,fm*select(qr.y,ql.y,fm>0.0));
  }
  var l:vec3f; var r:vec3f;
  if(rough||hm<0.15){ l=q2+lim3(q1,q2,q3); r=q3-lim3(q2,q3,q4); } else { l=up5(q0,q1,q2,q3,q4); r=up5(q5,q4,q3,q2,q1); }
  let el=l.x; let er=r.x; let nl=l.y; let nr=r.y;
  let df=0.5*(d2+d3); let hl=max(el+df,0.02); let hr=max(er+df,0.02); let ul=nl/hl; let ur=nr/hr; let cl=sqrt(g*hl); let cr=sqrt(g*hr);
  let sl=min(min(ul-cl,ur-cr),0.0); let sr=max(max(ul+cl,ur+cr),0.0);
  let pl=0.5*g*(el*el+2.0*el*df); let pr=0.5*g*(er*er+2.0*er*df);
  let fm=(sr*nl-sl*nr+sl*sr*(er-el))/(sr-sl); let fq=(sr*(nl*ul+pl)-sl*(nr*ur+pr)+sl*sr*(nr-nl))/(sr-sl);
  return vec4f(fm,fq-g*q2.x*df,fq-g*q3.x*df,fm*select(r.z/hr,l.z/hl,fm>0.0));
}
fn br(q:Cel)->bool { return q.age>0.0||q.eta>0.6*q.d; }
fn vx(q:Cel)->vec3f { return vec3f(q.eta,q.p,q.q); }
fn vy(q:Cel)->vec3f { return vec3f(q.eta,q.q,q.p); }

@compute @workgroup_size(8,16) fn rhs(@builtin(global_invocation_id) G0:vec3u){
  if(G0.x>=c.nx||G0.y>=c.ny||G0.z>=c.ns){return;}
  let i=i32(G0.x); let j=i32(G0.y); let b0=G0.z*n1(); let k=b0+G0.y*c.nx+G0.x; let N=n1()*c.ns; let e1=E[(1u-s.ring)*N+k];
  let me=cel(i,j,b0); let x2=cel(i-1,j,b0); let x4=cel(i+1,j,b0); let y2=cel(i,j-1,b0); let y4=cel(i,j+1,b0);
  if(max(max(max(x2.h,x4.h),max(y2.h,y4.h)),me.h)<1e-4){   // dry land all round: nothing moves
    E[s.ring*N+k]=vec4f(0.0); let q=select(-0.5*e1,vec4f(0.0),s.n==0u); D[k]=vec4f(q.xyz*c.dt,0.0); return; }
  let x0=cel(i-3,j,b0); let x1=cel(i-2,j,b0); let x5=cel(i+2,j,b0); let x6=cel(i+3,j,b0); let y0=cel(i,j-3,b0); let y1=cel(i,j-2,b0); let y5=cel(i,j+2,b0); let y6=cel(i,j+3,b0);
  let bx=br(x1)||br(x2)||br(me)||br(x4)||br(x5); let by=br(y1)||br(y2)||br(me)||br(y4)||br(y5);
  let fw=face(vx(x0),vx(x1),vx(x2),vx(me),vx(x4),vx(x5),x0.h,x1.h,x2.h,me.h,x4.h,x5.h,x2.d,me.d,bx||br(x0));
  let fe=face(vx(x1),vx(x2),vx(me),vx(x4),vx(x5),vx(x6),x1.h,x2.h,me.h,x4.h,x5.h,x6.h,me.d,x4.d,bx||br(x6));
  let fs=face(vy(y0),vy(y1),vy(y2),vy(me),vy(y4),vy(y5),y0.h,y1.h,y2.h,me.h,y4.h,y5.h,y2.d,me.d,by||br(y0));
  let fnn=face(vy(y1),vy(y2),vy(me),vy(y4),vy(y5),vy(y6),y1.h,y2.h,me.h,y4.h,y5.h,y6.h,me.d,y4.d,by||br(y6));
  let r=1.0/c.dx;
  var e=vec4f(-(fe.x-fw.x+fnn.x-fs.x)*r, -(fe.y-fw.z+fnn.w-fs.w)*r, -(fnn.y-fs.z+fe.w-fw.w)*r, 0.0);
  // breaking age
  // a break travels with its wave front: a cell inherits age only from itself and from the side the front comes from (higher water)
  let gx=x4.eta-x2.eta; let gy=y4.eta-y2.eta; let gm=0.4*max(abs(gx),abs(gy)); let ux=select(0,select(-1,1,gx>0.0),abs(gx)>gm); let uy=select(0,select(-1,1,gy>0.0),abs(gy)>gm);
  let am=max(me.age,S[b0+at(i+ux,j+uy)].w);
  // stored value: up to HOLD = fading after the front has passed, above HOLD = breaking, for (value - HOLD) seconds
  let h=max(me.h,0.0); let ch=sqrt(g*h); var age=max(min(me.age,HOLD)-c.dt,0.0);
  if(h>0.03&&G0.x>=c.nrel){ if(e.x>0.40*ch){ age=max(am,HOLD)+c.dt; } else if(am>HOLD){ let th=mix(0.40,0.15,clamp((am-HOLD)/(5.0*sqrt(h/g)),0.0,1.0)); if(e.x>th*ch){ age=am+c.dt; } } } else { age=0.0; }
  // dispersive terms, only in unbroken water that is wet all round
  var dsp=0.0; let c1=cel(i+1,j+1,b0); let c2=cel(i-1,j+1,b0); let c3=cel(i+1,j-1,b0); let c4=cel(i-1,j-1,b0);
  var hm=min(min(c1.h,c2.h),min(c3.h,c4.h)); hm=min(hm,min(min(min(min(x1.h,x2.h),min(me.h,x4.h)),x5.h),min(min(y1.h,y2.h),min(y4.h,y5.h))));
  let d=me.d; var cx=0.0;
  // weight of the dispersive terms: fades to zero towards a breaker (3 cells), towards the shoreline, and in waves close to breaking height
  let nb=select(select(select(0.0,0.44,max(max(x0.age,x6.age),max(y0.age,y6.age))>0.0),0.72,max(max(x1.age,x5.age),max(y1.age,y5.age))>0.0),1.0,max(max(max(x2.age,x4.age),max(y2.age,y4.age)),me.age)>0.0);
  let ea=(x0.eta+x1.eta+x2.eta+x4.eta+x5.eta+x6.eta+y0.eta+y1.eta+y2.eta+y4.eta+y5.eta+y6.eta+2.0*me.eta)/14.0;   // local mean level: grid noise must not steer this switch
  let om=c.disp*(1.0-nb)*smoothstep(0.10,0.25,min(hm,d))*(1.0-smoothstep(0.55,0.85,ea/max(d,0.01)));
  if(om>0.0&&age==0.0){
    dsp=om; let r2=r*r; let dX=(x4.d-x2.d)*0.5*r; let dY=(y4.d-y2.d)*0.5*r;
    let exx=(x4.eta-2.0*me.eta+x2.eta)*r2; let eyy=(y4.eta-2.0*me.eta+y2.eta)*r2; let exy=(c1.eta-c2.eta-c3.eta+c4.eta)*0.25*r2;
    let exxx=(x5.eta-2.0*x4.eta+2.0*x2.eta-x1.eta)*0.5*r2*r; let eyyy=(y5.eta-2.0*y4.eta+2.0*y2.eta-y1.eta)*0.5*r2*r;
    let exyy=((c1.eta-2.0*x4.eta+c3.eta)-(c2.eta-2.0*x2.eta+c4.eta))*0.5*r2*r; let exxy=((c1.eta-2.0*y4.eta+c2.eta)-(c3.eta-2.0*y2.eta+c4.eta))*0.5*r2*r;
    let b=om*Bm*g*d*d; e.y+=b*(d*(exxx+exyy)+dX*(2.0*exx+eyy)+dY*exy); e.z+=b*(d*(eyyy+exxy)+dY*(2.0*eyy+exx)+dX*exy);
    // cross-derivative terms. Here: the alongshore increment extrapolated from the last two steps (kept in .x by update). The other half is added in solveY from the fresh cross-shore increment.
    // Error recursion z^2 - 2Gz + G = 0 with G < 1, so |z| = sqrt(G) < 1: stable at every wavelength and second order in time.
    let q1=D0[b0+at(i+1,j+1)].x; let q2=D0[b0+at(i-1,j+1)].x; let q3=D0[b0+at(i+1,j-1)].x; let q4=D0[b0+at(i-1,j-1)].x; let qe=D0[b0+at(i+1,j)].x; let qw=D0[b0+at(i-1,j)].x; let qn=D0[b0+at(i,j+1)].x; let qs=D0[b0+at(i,j-1)].x;
    cx=om*kap*d*d*(q1-q2-q3+q4)*0.25*r2+om*d/6.0*0.5*r*(dX*(qn-qs)+dY*(qe-qw));
  }
  E[s.ring*N+k]=e;
  var inc=1.5*e-0.5*e1; if(s.n==0u){inc=e;}
  D[k]=vec4f(inc.x*c.dt,inc.y*c.dt+cx,inc.z*c.dt,select(-dsp,age,age>0.0));   // w<0 marks a dispersive cell
}
// Reef force, solved together with the dispersive terms: x = added mass, y = drag rate (1/s).
// Added mass 2*solid fraction: Morison with Cm = 2 (0.60 here); the porous-flow form (1+0.34*(1-n)/n)/n-1 gives 0.64 at n = 0.70.
fn reef(k:u32,zr:vec2f,l:u32)->vec2f { if(l!=0u||zr.y<=0.0){return vec2f(0.0);} let v=S[k]; let h=v.x-zr.x; if(h<0.05){return vec2f(0.0);}
  let mm=floor(zr.y); let cv=(zr.y-mm)*2.0; let hr=min(h,select(mm*0.001,c.reefH,mm==0.0)); return vec2f(2.0*c.reefPhi*cv*hr/h,0.5*c.cd*c.reefLam*cv*hr*length(v.yz)/(h*h)); }
// Thomas elimination, one line per invocation
@compute @workgroup_size(64) fn solveX(@builtin(global_invocation_id) G0:vec3u){
  let ln=G0.x; if(ln>=c.ny*c.ns){return;} let l=ln/c.ny; let bz=(ln-l*c.ny)*c.nx; let b=ln*c.nx; let r=1.0/c.dx; var cp=0.0; var dp=0.0; let last=c.nx-1u;
  var z0=Z[bz]; var zm=z0.x;
  for(var i=0u;i<c.nx;i++){ let k=b+i; let v=D[k]; let zp=Z[bz+min(i+1u,last)]; var A=0.0; var Bb=1.0; var Cc=0.0;
    if(v.w<0.0){ let d=c.tide-z0.x; let dX=(zm-zp.x)*0.5*r; let t=-v.w*kap*d*d*r*r; let u=-v.w*d*dX*r/6.0; A=u-t; Bb=1.0+2.0*t; Cc=-u-t; }
    var y=v.y; if(z0.y>0.0){ let rf=reef(k,z0,l); Bb+=rf.x+c.dt*rf.y; y-=c.dt*rf.y*S[k].y; } let m=1.0/(Bb-A*cp); cp=Cc*m; dp=(y-A*dp)*m; W[k]=cp; D[k].y=dp; zm=z0.x; z0=zp; }
  var x=dp; for(var i=i32(c.nx)-2;i>=0;i--){ let k=b+u32(i); x=D[k].y-W[k]*x; D[k].y=x; }
}
// Periodic lines: sweep an overlapped line; the influence of the cut decays over about one depth per e-fold
@compute @workgroup_size(64) fn solveY(@builtin(global_invocation_id) G0:vec3u){
  let nl=c.nx*c.ns; let ln=G0.x; if(ln>=nl){return;} let l=ln/c.nx; let i=ln-l*c.nx; let b0=l*n1(); let ny=i32(c.ny); let len=ny+2*PAD; let r=1.0/c.dx; var cp=0.0; var dp=0.0;
  let e=min(i+1u,c.nx-1u); let w=max(i,1u)-1u; var j=((-PAD%ny)+ny)%ny; var rm=u32((j+ny-1)%ny)*c.nx; var r0=u32(j)*c.nx;   // rows before, here, after
  for(var q=0;q<len;q++){ j=select(j+1,0,j+1>=ny); let rp=u32(j)*c.nx; let kz=r0+i; let kk=b0+kz; let v=D[kk]; let z0=Z[kz]; var A=0.0; var Bb=1.0; var Cc=0.0; var y=v.z;
    if(v.w<0.0){ let d=c.tide-z0.x; let dX=(Z[r0+w].x-Z[r0+e].x)*0.5*r; let dY=(Z[rm+i].x-Z[rp+i].x)*0.5*r;
      y+=-v.w*(kap*d*d*(D[b0+rp+e].y-D[b0+rp+w].y-D[b0+rm+e].y+D[b0+rm+w].y)*0.25*r*r+d/6.0*0.5*r*(dY*(D[b0+r0+e].y-D[b0+r0+w].y)+dX*(D[b0+rp+i].y-D[b0+rm+i].y))); let t=-v.w*kap*d*d*r*r; let u=-v.w*d*dY*r/6.0; A=u-t; Bb=1.0+2.0*t; Cc=-u-t; }
    if(z0.y>0.0){ let rf=reef(kk,z0,l); Bb+=rf.x+c.dt*rf.y; y-=c.dt*rf.y*S[kk].z; } let m=1.0/(Bb-A*cp); cp=Cc*m; dp=(y-A*dp)*m; let o=(u32(q)*nl+ln)*2u; W[o]=cp; W[o+1u]=dp; rm=r0; r0=rp; }
  var x=dp; for(var q=len-2;q>=PAD;q--){ let o=(u32(q)*nl+ln)*2u; x=W[o+1u]-W[o]*x; if(q<PAD+ny){ D[b0+u32(q-PAD)*c.nx+i].z=x; } }
}
fn advance(k:u32,kz:u32,t:vec3f,ga:f32){
  let zr=Z[kz]; let v=S[k]; let inc=D[k]; D[k].x=select(2.0*inc.z-D0[k].z,inc.z,s.n==0u);
  var w=max(v.x+inc.x,zr.x); var P=v.y+inc.y; var Q=v.z+inc.z; var h=w-zr.x;
  if(h>0.05){ w=max(w+s.dtide,zr.x); h=w-zr.x; }
  if(h<0.001){ P=0.0; Q=0.0; } else {
    let hs=max(h,0.005); let sp=length(vec2f(P,Q))/hs;
    let f=g*c.manning*c.manning*sp/pow(hs,1.3333); let q=1.0/(1.0+c.dt*f); P*=q; Q*=q;
    let cap=2.5*sqrt(g*h)*h; let m=length(vec2f(P,Q)); if(m>cap){ P*=cap/m; Q*=cap/m; }
  }
  if(ga>0.0){ w=mix(w,c.tide+s.dtide+t.x,ga); P=mix(P,t.y,ga); Q=mix(Q,t.z,ga); }
  S[k]=vec4f(w,P,Q,max(inc.w,0.0));
  let eta=w-c.tide; M[k]=mix(M[k],vec2f(eta,eta*eta),s.tstat);
}
@compute @workgroup_size(16,8) fn update(@builtin(global_invocation_id) G0:vec3u){
  if(G0.x>=c.nx||G0.y>=c.ny||G0.z>=c.ns){return;} let kz=G0.y*c.nx+G0.x;
  if(G0.x>=c.nrel){ advance(G0.z*n1()+kz,kz,vec3f(0.0),0.0); return; }
  if(G0.z>0u){return;}   // offshore relaxation zone: makes waves, absorbs reflections. The same waves enter every layer, so they are summed once.
  let x=f32(G0.x)*c.dx; let y=f32(G0.y)*c.dx; var t=vec3f(0.0);
  for(var m=0u;m<c.ncomp;m++){ let q=C[m]; let th=q.k.x*x+q.k.y*y-q.w*s.tau-q.ph; let e=q.a*cos(th); t+=vec3f(e,q.k*(e*q.w/dot(q.k,q.k))); }
  t*=s.ramp; let sx=f32(G0.x)/f32(c.nrel); let ga=(exp(pow(1.0-sx,3.5))-1.0)/1.7182818;
  for(var l=0u;l<c.ns;l++){ advance(l*n1()+kz,kz,t,ga); }
}
@compute @workgroup_size(1) fn probe(@builtin(global_invocation_id) G0:vec3u){ if(G0.x<s.nprobe){ let k=PR[G0.x]; LOG[s.log*s.nprobe+G0.x]=vec4f(S[k].xyz,S[k].w); } }
`;
