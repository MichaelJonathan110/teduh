// Lapisan kota 3D: WebGL2 murni di dalam konteks MapLibre (custom layer).
//
//   • fasad prosedural per jenis bangunan: jendela, lantai, balkon, papan nama
//     toko, dinding kaca yang memantulkan langit
//   • cahaya dari posisi matahari sebenarnya + peta bayangan (shadow map), jadi
//     sisi gedung dan atap ikut tertutup bayangan gedung lain
//   • malam hari jendela menyala
//   • pola jendela disaring secara analitik (tanpa kedip moiré saat jauh)

import { buildCityMesh, treeMesh, STRIDE } from './city-mesh.js';

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aNor; layout(location=2) in vec4 aUv;
layout(location=3) in vec4 aCol; layout(location=4) in vec4 aAcc; layout(location=5) in vec4 aQ; layout(location=6) in float aId;
uniform mat4 uM, uL; uniform float uGrow; uniform vec4 uO; // uO: letak & skala petak dalam bingkai
out vec3 vP, vN, vS; out float vZ; out vec2 vUv;
flat out vec2 vSec; flat out vec3 vCol, vAcc, vQ; flat out float vPart, vStyle, vSeed, vId;
void main(){
  vPart = floor(aNor.w*127.+.5); vStyle = floor(aCol.a*255.+.5); vSeed = aAcc.a; vId = aId;
  vCol = aCol.rgb; vAcc = aAcc.rgb; vQ = aQ.rgb; vUv = aUv.xy; vSec = aUv.zw;
  vN = normalize(aNor.xyz); vZ = aPos.z;
  float d = length(aPos.xy)/1600.;
  float g = clamp(uGrow*1.9 - d*.7 - vSeed*.2, 0., 1.); g = 1.-pow(1.-g, 3.);
  vP = vec3(aPos.xy*uO.zw + uO.xy, aPos.z*g);
  vec4 s = uL*vec4(vP + vN*.7, 1.); vS = s.xyz*.5+.5;
  gl_Position = uM*vec4(vP, 1.);
}`;

const COMMON = `
uniform vec3 uEye, uSun, uSunCol, uSky, uHor, uFocus; uniform float uNight, uShadowOn, uFocusOn;
uniform highp sampler2DShadow uSh; uniform float uTexel;
float h1(vec2 p){ p=fract(p*vec2(.1031,.1030)); p+=dot(p,p.yx+33.33); return fract((p.x+p.y)*p.x); }
float lit(vec3 s, float nl){
  if(uShadowOn<.5) return 1.;
  if(s.x<.002||s.y<.002||s.x>.998||s.y>.998||s.z>1.) return 1.;
  float b = s.z-.0009, a=0.;
  a+=texture(uSh,vec3(s.xy+vec2(-.6,-.4)*uTexel,b)); a+=texture(uSh,vec3(s.xy+vec2(.5,-.7)*uTexel,b));
  a+=texture(uSh,vec3(s.xy+vec2(.7,.5)*uTexel,b));   a+=texture(uSh,vec3(s.xy+vec2(-.4,.7)*uTexel,b));
  return a*.25;
}
// tembus pandang (dither) untuk apa pun yang menghalangi kamera ke pejalan
void xray(vec3 P){
  if(uFocusOn<.5) return;
  vec3 d=uFocus-uEye; float L=length(d); d/=L; float t=dot(P-uEye,d);
  if(t>L-1.||t<0.) return;
  float r=length(P-uEye-d*t), k=smoothstep(26.,12.,r);
  ivec2 q=ivec2(gl_FragCoord.xy)&3; int m=(q.x^q.y)*4+q.y; float th=(float(m&15)+.5)/16.;
  if(k*.9>th) discard;
}
vec3 skyAt(vec3 r){ return mix(uHor,uSky,smoothstep(-.05,.7,r.z)); }
vec3 shade(vec3 alb, vec3 N, float sh, float ao){
  float nl=max(dot(N,uSun),0.);
  vec3 amb=mix(vec3(.74,.70,.64)*(uHor*.5+.5), uSky*.45+.52, N.z*.5+.5);
  return alb*(amb*mix(.66,.2,uNight)*ao + uSunCol*nl*sh*.92);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vP, vN, vS; in float vZ; in vec2 vUv;
flat in vec2 vSec; flat in vec3 vCol, vAcc, vQ; flat in float vPart, vStyle, vSeed, vId;
uniform float uMode, uHover;
${COMMON}
out vec4 o;
float I(float t,float a,float b){ return floor(t)*(b-a)+clamp(fract(t)-a,0.,b-a); }
float P(float x,float a,float b,float w){ w=max(w,1e-4); return clamp((I(x+w*.5,a,b)-I(x-w*.5,a,b))/w,0.,1.); }
float S(float x,float a,float b,float w){ w=max(w,1e-4); return clamp((min(x+w*.5,b)-max(x-w*.5,a))/w,0.,1.); }
void main(){
  xray(vP);
  vec3 N=normalize(vN), V=normalize(uEye-vP);
  bool back=dot(N,V)<0. && vPart<.5; if(dot(N,V)<0.&&vPart>.5) N=-N;
  vec3 alb=vCol, glassCol=vec3(.25,.33,.39), em=vec3(0.); float glass=0., ao=1.;
  float z=vZ, st=vStyle, H=vSec.y-vSec.x;

  if(vPart<.5 && !back){
    // ----- dinding
    float L=vUv.y, fl=3.3, bay=3.2; vec4 win=vec4(.28,.72,.32,.76);
    if(st<.5){ fl=3.1; bay=3.4; }
    else if(st<1.5){ fl=3.5; bay=4.; win=vec4(.16,.84,.3,.76); }
    else if(st<2.5){ fl=3.8; bay=1.7; win=vec4(.04,.96,.36,.84); }
    else if(st<3.5){ fl=4.; bay=1.5; win=vec4(.035,.965,.17,.985); }
    else if(st<4.5){ fl=3.2; bay=3.6; win=vec4(.12,.88,.14,.8); }
    else if(st<5.5){ fl=3.4; bay=3.; win=vec4(.2,.8,.26,.82); }
    else if(st<6.5){ fl=5.5; bay=6.; win=vec4(.02,.98,.03,.97); }
    else if(st<7.5){ fl=3.8; bay=2.9; win=vec4(.14,.86,.36,.8); }
    else if(st<8.5){ fl=4.6; bay=3.; win=vec4(.32,.68,.2,.8); }
    else if(st<9.5){ fl=5.; bay=3.2; win=vec4(.3,.7,.12,.78); }
    else if(st<10.5){ fl=4.2; bay=5.; win=vec4(.1,.9,.72,.9); }
    else if(st<11.5){ fl=3.8; bay=5.; win=vec4(.07,.93,.11,1.); }
    else { fl=5.2; bay=3.4; win=vec4(.06,.94,.2,.9); }
    float nf=max(1.,floor(H/fl+.35)), nb=max(1.,floor(L/bay+.5));
    vec2 c=vec2(vUv.x/L*nb,(z-vSec.x)/H*nf), w=fwidth(c), id=floor(c);
    float detail=1.-smoothstep(.6,2.2,max(w.x,w.y));
    float rn=h1(id+floor(vSeed*255.)+vec2(0.,31.)), rw=h1(vec2(vSeed*91.,floor(atan(N.y,N.x)*3.)));
    bool ground=id.y<.5, top=id.y>nf-1.5;
    float gx=P(c.x,win.x,win.y,w.x), gy=P(c.y,win.z,win.w,w.y);
    float g=gx*gy;

    if(st<.5){                                    // rumah kampung
      float side=step(.45,rw); g*=mix(1.,.5,side)*step(.22,mix(1.,rn,detail));
      float fr=P(c.x,win.x-.05,win.y+.05,w.x)*P(c.y,win.z-.06,win.w+.06,w.y);
      alb=mix(alb,mix(vec3(.95),vAcc,.55),(fr-g)*step(.01,g)*.8);
      if(ground&&L>3.){ float d=S(vUv.x,L*.5-.5,L*.5+.5,fwidth(vUv.x))*S(z,0.,2.1,fwidth(z)); alb=mix(alb,vAcc*.62,d*(1.-side)); g*=1.-d; }
      alb*=mix(1.,.8,S(z,0.,.6,fwidth(z)));
    } else if(st<1.5){                            // ruko: etalase + papan nama
      float fr=P(c.x,win.x-.04,win.y+.04,w.x)*P(c.y,win.z-.05,win.w+.05,w.y); alb=mix(alb,alb*.82,(fr-g)*.9);
      if(ground){
        float kind=h1(vec2(id.x,vSeed*77.)), in1=P(c.x,.05,.95,w.x);
        float open=in1*S(z,0.,2.5,fwidth(z)), sign=in1*S(z,2.65,3.5,fwidth(z));
        vec3 door=kind<.45?vec3(.63,.66,.67)*(.86+.14*P(z*5.,0.,.5,fwidth(z)*5.)):vec3(.13,.12,.11);
        alb=mix(alb,door,open); g=kind<.45?0.:open*.7;
        vec3 sg=kind<.35?vAcc:kind<.6?vAcc.gbr:kind<.8?vec3(.95,.93,.88):vAcc.brg;
        alb=mix(alb,sg,sign*step(6.,H+3.));
        float txt=sign*S(z,2.88,3.26,fwidth(z))*P(c.x*7.,.18,.82,w.x*7.)*step(.2,fract(c.x))*step(fract(c.x),.8);
        alb=mix(alb,kind<.8&&kind>.6?vAcc*.7:vec3(1.),txt*.85);
        em+=sg*sign*uNight*.8; if(kind>=.45) em+=vec3(1.,.8,.5)*open*uNight*.7;
      }
    } else if(st<2.5){                            // kantor beton: jendela pita
      alb=mix(alb,alb*.86,P(c.y,.3,.36,w.y)+P(c.y,.84,.88,w.y));
      alb=mix(alb,alb*1.06,P(c.x/4.,0.,.07,w.x/4.)); g*=1.-P(c.x/4.,0.,.07,w.x/4.); glassCol=vec3(.26,.37,.44);
    } else if(st<3.5){                            // menara kaca
      glassCol=vCol*(.82+.2*h1(id*.37+vSeed*9.)*detail+.06);
      alb=mix(vAcc,vCol*.62,P(c.y,.0,.17,w.y));
      float fin=P(c.x/5.,0.,.05,w.x/5.)*step(.35,vSeed); alb=mix(alb,vAcc,fin); g*=1.-fin;
    } else if(st<4.5){                            // apartemen: balkon + lajur warna
      float bal=step(.5,fract(id.x*.5+.25)), rail=P(c.y,0.,.33,w.y)*P(c.x,.04,.96,w.x);
      float rec=P(c.x,.04,.96,w.x)*P(c.y,.0,.86,w.y);
      alb=mix(alb,alb*.5,bal*rec); alb=mix(alb,mix(vec3(.9),vAcc,.45),bal*rail); g*=1.-bal*rail; 
      float lane=step(fract(id.x/6.+vSeed),.17); alb=mix(alb,vAcc,lane*(1.-bal)*.9);
      alb=mix(alb,alb*.8,P(c.y,.94,1.,w.y));
    } else if(st<5.5){                            // hotel
      alb=mix(alb,vAcc,P(c.y,.9,1.,w.y)*.45); alb=mix(alb,alb*1.07,P(c.x/3.,0.,.1,w.x/3.)); glassCol=vec3(.2,.23,.25);
    } else if(st<6.5){                            // mal: panel besar, pita nama
      alb*=mix(.86,1.,g); g=0.; alb*=.95+.08*h1(id+vSeed*5.)*detail;
      if(top){ float bd=S(z,vSec.y-3.,vSec.y-1.2,fwidth(z)); alb=mix(alb,vAcc,bd*.9); em+=vAcc*bd*uNight*.7; }
      if(ground){ g=P(c.x*3.,.04,.96,w.x*3.)*S(z,.2,4.,fwidth(z)); glassCol=vec3(.2,.25,.27); }
    } else if(st<7.5){                            // sekolah & layanan publik
      alb=mix(alb,vAcc,S(z,0.,.9,fwidth(z))*.75); alb=mix(alb,alb*.84,P(c.y,.9,1.,w.y));
      g*=1.-P(c.x*2.,.46,.54,w.x*2.)*.9;
    } else if(st<8.5){                            // kolonial: jendela jangkung, jalusi, pelipit
      float sh2=(P(c.x,.2,.32,w.x)+P(c.x,.68,.8,w.x))*gy; alb=mix(alb,vAcc*(.82+.25*P(z*7.,0.,.5,fwidth(z)*7.)),sh2);
      alb=mix(alb,min(alb*1.1,vec3(1.)),P(c.y,.9,.98,w.y)); alb=mix(alb,alb*.76,P(c.y,.98,1.,w.y)); alb*=mix(1.,.82,S(z,0.,.8,fwidth(z)));
      g*=1.-P(c.x*3.,.46,.54,w.x*3.)*.7;
    } else if(st<9.5){                            // masjid: lengkung + pelipit warna
      vec2 f=fract(c); float arch=smoothstep(.02,-.02,length(vec2((f.x-.5)/.2,max(f.y-.58,0.)/.2))-1.);
      g=mix(g,arch*step(.12,f.y),detail); alb=mix(alb,vAcc,P(c.y,.86,.96,w.y)*.85);
      float ring=smoothstep(.02,-.02,length(vec2((f.x-.5)/.27,max(f.y-.58,0.)/.27))-1.)*step(.08,f.y); alb=mix(alb,vAcc,(ring-arch)*detail*.8); glassCol=vec3(.12,.2,.18);
    } else if(st<10.5){                           // gudang: spandek bergelombang
      alb*=.9+.14*P(vUv.x*2.6,0.,.5,fwidth(vUv.x)*2.6);
      if(ground&&L>6.){ float d=P(c.x,.2,.8,w.x)*S(z,0.,3.2,fwidth(z)); alb=mix(alb,vec3(.42,.46,.48),d*step(.5,h1(id+3.))); }
    } else if(st<11.5){                           // konstruksi: pelat & kolom terbuka
      alb=mix(alb*.55,alb,1.-g); float net=step(.45,h1(vec2(floor(id.y/3.),rw*9.))); alb=mix(alb,vec3(.36,.66,.5),net*.8*g); g=0.;
    } else { glassCol=vec3(.2,.28,.31); alb=mix(alb,vAcc,P(c.y,.92,1.,w.y)); }

    if(H>26. && st>1.5 && st<5.6 && z<5.2){       // lobi menara
      float lb=P(vUv.x/2.4,.05,.95,fwidth(vUv.x)/2.4)*S(z,.3,4.4,fwidth(z)); g=lb; glassCol=vec3(.2,.26,.29);
      alb=mix(vCol*.9,vec3(.86),S(z,4.5,5.2,fwidth(z))); em+=vec3(1.,.82,.55)*lb*uNight*.8;
    }
    glass=clamp(g,0.,1.);
    float on=step(st<3.5&&st>1.5?.5:.56,h1(id*1.7+vSeed*53.+rw)); 
    vec3 lamp=mix(vec3(1.,.74,.4),vec3(.82,.93,1.),step(st<3.5&&st>1.5?.4:.82,h1(id*2.3+7.)));
    em+=lamp*glass*mix(.45,on,detail)*uNight*(.55+.45*rn);
    ao=mix(.6,1.,smoothstep(0.,min(9.,H*.6),z));
  } else if(vPart<.5){ alb=vCol*.8; }
  else if(vPart<1.5){
    // ----- atap datar: noda, sambungan, helipad
    vec2 q=vUv; alb*=.9+.14*h1(floor(q/5.)+vSeed*9.); alb*=1.-.1*P(q.x/5.,0.,.03,fwidth(q.x)/5.);
    if(vSec.x>7.){ float r=length(q), R=min(vSec.x*.55,11.), w=fwidth(r)+.001;
      alb=mix(alb,vec3(.33,.37,.38),smoothstep(w,-w,r-R)); alb=mix(alb,vec3(.96,.8,.2),smoothstep(w,-w,abs(r-R*.86)-.3));
      float a=max(S(abs(q.x),R*.24,R*.36,w)*step(abs(q.y),R*.42),S(abs(q.y),-1.,R*.07,w)*step(abs(q.x),R*.3)); alb=mix(alb,vec3(.97),a); }
  } else if(vPart<2.5){
    // ----- genteng / seng: baris mengikuti lereng
    float w=fwidth(vUv.y), wx=fwidth(vUv.x);
    alb*=.84+.2*P(vUv.y/.42,.0,.62,w/.42); alb*=.95+.07*P(vUv.x/.3,0.,.5,wx/.3);
    alb*=.9+.18*h1(floor(vUv/vec2(1.6,.84))+vSeed*17.)*(1.-smoothstep(.5,2.,w)); 
  } else if(vPart>3.5){ alb*=.93+.1*P(vUv.x,0.,.5,fwidth(vUv.x)); }

  if(uMode>.5){ alb=mix(vQ,vQ*.72,glass*.8); glass=0.; em*=0.; }
  vec3 A=alb*alb, G=glassCol*glassCol;
  float nl=dot(N,uSun), sh=nl>0.?lit(vS,nl):0.;
  vec3 col=shade(A,N,sh,ao);
  if(glass>0.){
    vec3 r=reflect(-V,N); float fr=.34+.66*pow(1.-max(dot(N,V),0.),4.);
    vec3 env=skyAt(r); env*=env;
    // bayangan kota yang terpantul di kaca
    float ang=atan(r.y,r.x), sk=.06+.16*h1(vec2(floor(ang*14.),vSeed*40.)); env=mix(env*.42,env,smoothstep(sk-.02,sk+.03,r.z+vP.z*.0012));
    vec3 gl=G*(uSunCol*max(nl,0.)*sh*.5+uSky*.5)*(1.-uNight*.8)+env*fr*mix(vec3(1.),glassCol*1.5+.2,.45)*(vStyle>2.5&&vStyle<3.5?1.5:.95);
    gl+=uSunCol*pow(max(dot(r,uSun),0.),260.)*sh*5.;
    col=mix(col,gl*mix(.75,1.,ao),glass);
  }
  if(vPart>3.5){ vec3 r=reflect(-V,N); col+=uSunCol*pow(max(dot(r,uSun),0.),40.)*sh*.5; }
  col+=em*em*1.1;
  if(abs(vId-uHover)<.5) col=mix(col*1.25,vec3(1.,.62,.06),.28);
  o=vec4(pow(clamp(col,0.,1.6)/(1.+.12*col),vec3(.5)),1.);
}`;

const TVS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNor; layout(location=2) in float aLeaf;
layout(location=3) in vec4 iT; layout(location=4) in vec2 iS;
uniform mat4 uM, uL; uniform float uGrow; uniform vec4 uO;
out vec3 vP, vN, vS; out float vLeaf; flat out vec2 vSd;
void main(){
  float a=iS.x*6.2832, c=cos(a), s=sin(a); mat2 R=mat2(c,s,-s,c);
  float g=clamp(uGrow*2.2-.9-iS.x*.3,0.,1.); g=1.-pow(1.-g,3.);
  vec3 p=vec3(R*aPos.xy*iT.z,aPos.z*iT.w)*g;
  vP=vec3(iT.xy*uO.zw+uO.xy,0.)+p; vN=normalize(vec3(R*aNor.xy/iT.z,aNor.z/iT.w)); vLeaf=aLeaf; vSd=iS;
  vec4 q=uL*vec4(vP+vN*.5,1.); vS=q.xyz*.5+.5;
  gl_Position=uM*vec4(vP,1.);
}`;
const TFS = `#version 300 es
precision highp float;
in vec3 vP, vN, vS; in float vLeaf; flat in vec2 vSd;
${COMMON}
out vec4 o;
void main(){
  xray(vP);
  vec3 N=normalize(vN); vec3 alb=vec3(.36,.27,.19);
  if(vLeaf>.05){
    float sd=vSd.x; vec3 a=mix(vec3(.17,.36,.16),vec3(.33,.46,.17),sd), b=mix(vec3(.36,.56,.22),vec3(.52,.62,.24),fract(sd*7.));
    alb=mix(a,b,smoothstep(.55,1.,vLeaf)); alb*=.86+.26*h1(floor(vP.xy*1.7)+floor(vP.z*1.7));
    if(vSd.y>1.5) alb=mix(alb,vec3(.5,.9,.28),.62); else if(vSd.y>.5) alb=mix(alb,vec3(.35,.78,.42),.4);
  }
  vec3 A=alb*alb; float nl=dot(N,uSun), sh=lit(vS,nl);
  vec3 col=shade(A,N,sh,.75+.25*smoothstep(.45,.9,vLeaf)); 
  if(vLeaf>.05) col+=A*uSunCol*sh*max(dot(N,-uSun)*.25+.2,0.)*.6;
  o=vec4(sqrt(clamp(col,0.,1.)),1.);
}`;
const DVS = (tree) => `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos; ${tree ? 'layout(location=3) in vec4 iT; layout(location=4) in vec2 iS;' : ''}
uniform mat4 uL; uniform vec4 uO;
void main(){ ${tree ? 'float a=iS.x*6.2832,c=cos(a),s=sin(a); vec3 p=vec3(iT.xy+mat2(c,s,-s,c)*aPos.xy*iT.z,aPos.z*iT.w);' : 'vec3 p=aPos;'} p.xy=p.xy*uO.zw+uO.xy; gl_Position=uL*vec4(p,1.); }`;
// Bayangan di tanah untuk bagian kota di luar kawasan analisis (di dalam
// kawasan, bayangan tetap poligon hasil hitungan yang dipakai merutekan).
const GVS = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos; uniform mat4 uM, uL; uniform vec3 uG; out vec3 vS; out vec2 vP, vE;
void main(){ vE=aPos; vP=uG.xy+aPos*uG.z; vec4 s=uL*vec4(vP,.25,1.); vS=s.xyz*.5+.5; gl_Position=uM*vec4(vP,.25,1.); }`;
const GFS = `#version 300 es
precision highp float;
in vec3 vS; in vec2 vP, vE; uniform vec4 uBox;
${COMMON}
out vec4 o;
void main(){
  if(vP.x>uBox.x&&vP.y>uBox.y&&vP.x<uBox.z&&vP.y<uBox.w) discard;
  float a=(1.-lit(vS,1.))*.3*smoothstep(1.,.86,max(abs(vE.x),abs(vE.y)));
  if(a<.004) discard;
  o=vec4(vec3(.043,.227,.29)*a,a);
}`;
const DFS = `#version 300 es
precision mediump float; void main(){}`;

// ---------------------------------------------------------------- matriks (kolom-utama)

const mul = (a, b) => {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
};
/** Titik mata kamera: solusi x=0, y=0, w=0 dari baris matriks proyeksi. */
function eyeOf(m) {
  const A = [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[3], m[7], m[11]]], b = [-m[12], -m[13], -m[15]];
  const det = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  const D = det(A);
  return [0, 1, 2].map((k) => det(A.map((row, i) => row.map((v, j) => (j === k ? b[i] : v)))) / D);
}

/** Apakah kotak petak (radius × tinggi) mungkin terlihat kamera? */
function visible(m, { o, radius: r, top }) {
  const out = [0, 0, 0, 0, 0];
  for (let i = 0; i < 8; i++) {
    const x = o[0] + (i & 1 ? r : -r), y = o[1] + (i & 2 ? r : -r), z = i & 4 ? top : 0;
    const X = m[0] * x + m[4] * y + m[8] * z + m[12], Y = m[1] * x + m[5] * y + m[9] * z + m[13], W = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (X < -W) out[0]++;
    if (X > W) out[1]++;
    if (Y < -W) out[2]++;
    if (Y > W) out[3]++;
    if (W <= 0) out[4]++;
  }
  return !out.includes(8);
}

const lin = (h, k = 1) => [1, 3, 5].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255) * k);

export class CityLayer {
  constructor({ shadowSize = 4096 } = {}) {
    this.id = 'city';
    this.type = 'custom';
    this.renderingMode = '3d';
    this.size = shadowSize;
    this.hover = -1;
    this.mode = 0;
    this.show = { buildings: true, trees: true, shadows: true };
    this.sun = { altitude: 45, azimuth: 300 };
    this.atmo = { sky: '#8fc3e6', horizon: '#eaf1ee', sun: [1, 0.95, 0.86], night: 0 };
    this.focus = null;
    this.dirty = true;
    this.area = null; // kawasan analisis: { origin, probe, o, vao, ... }
    this.chunks = new Map(); // petak kota di luar kawasan
    this.origin = null;
  }

  // ---------------------------------------------------------------- siklus hidup

  onAdd(map, gl) {
    this.map = map;
    this.gl = gl;
    const prog = (vs, fs) => {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader kota: ' + gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program kota: ' + gl.getProgramInfoLog(p));
      const u = {};
      for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) { const { name } = gl.getActiveUniform(p, i); u[name] = gl.getUniformLocation(p, name); }
      return { p, u };
    };
    this.pCity = prog(VS, FS);
    this.pTree = prog(TVS, TFS);
    this.pDepth = prog(DVS(false), DFS);
    this.pDepthTree = prog(DVS(true), DFS);
    this.pGround = prog(GVS, GFS);

    this.size = Math.min(this.size, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    this.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, this.size, this.size);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this.fbo = gl.createFramebuffer();
    const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.tex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prev);

    const t = treeMesh();
    this.treeGeo = { count: t.indices.length, vbo: gl.createBuffer(), ibo: gl.createBuffer() };
    this.vaoG = gl.createVertexArray();
    gl.bindVertexArray(this.vaoG);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.treeGeo.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, t.data, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.treeGeo.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, t.indices, gl.STATIC_DRAW);
    for (const c of this.#all()) this.#alloc(c);
    this.#touch();
  }

  onRemove(_map, gl) {
    for (const p of [this.pCity, this.pTree, this.pDepth, this.pDepthTree, this.pGround]) gl.deleteProgram(p.p);
    gl.deleteTexture(this.tex);
    gl.deleteFramebuffer(this.fbo);
    for (const c of this.#all()) this.#free(c);
  }

  // ---------------------------------------------------------------- data

  #all() { return this.area ? [this.area, ...this.chunks.values()] : [...this.chunks.values()]; }

  /** @param scene ShadowScene · @returns rupa tiap bangunan (untuk tooltip) */
  setScene(scene, { animate = true } = {}) {
    const { mesh, looks } = buildCityMesh(scene.base.buildings, scene.payload.buildings);
    if (this.area) this.#free(this.area);
    this.area = {
      origin: scene.meta.center, probe: scene.proj.inv([1000, 1000]), bbox: scene.meta.bbox, radius: Infinity,
      vertices: mesh.vertices, indices: mesh.indices, trees: scene.treeInstances(),
      born: animate ? performance.now() : -1e9, span: 2600,
    };
    this.hover = -1;
    this.#setOrigin(scene.meta.center);
    if (this.gl) this.#alloc(this.area);
    this.#touch();
    this.#animate();
    return looks;
  }

  /** Float32Array [x, y, r, h, benih, jenis] per pohon (jenis 1 = warga, 2 = usulan). */
  setTrees(data) {
    if (!this.area) return;
    this.area.trees = data;
    if (this.gl) this.#allocTrees(this.area);
    this.#touch();
  }

  /** Petak kota dari ubin peta dasar (lihat world-city.js). */
  addChunk(key, { origin, probe, radius, top, vertices, indices, trees }, { animate = true } = {}) {
    this.removeChunk(key);
    const c = { origin, probe, radius, top, vertices, indices, trees, born: animate ? performance.now() : -1e9, span: 1300 };
    if (!this.origin) this.#setOrigin(origin);
    c.o = this.#offset(c);
    this.chunks.set(key, c);
    if (this.gl) this.#alloc(c);
    this.#touch();
    this.#animate();
  }
  removeChunk(key) {
    const c = this.chunks.get(key);
    if (!c) return;
    this.#free(c);
    this.chunks.delete(key);
    this.#touch();
  }

  // Semua petak digambar dalam satu bingkai meter yang berpusat di dekat kamera,
  // supaya presisi tetap terjaga dari Sabang sampai Merauke.
  #setOrigin([lng, lat]) {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], 0), s = mc.meterInMercatorCoordinateUnits();
    this.origin = { x: mc.x, y: mc.y, s };
    this.model = [s, 0, 0, 0, 0, -s, 0, 0, 0, 0, s, 0, mc.x, mc.y, 0, 1];
    this.lm = null;
    this.dirty = true;
    for (const c of this.#all()) c.o = this.#offset(c);
  }
  recenter(lnglat) {
    if (!this.origin || Math.hypot(...this.toFrame(lnglat)) > 15_000) this.#setOrigin(lnglat);
  }
  toFrame(lnglat) {
    const o = this.origin, m = maplibregl.MercatorCoordinate.fromLngLat(lnglat, 0);
    return [(m.x - o.x) / o.s, (o.y - m.y) / o.s];
  }
  /** [x, y, skala x, skala y]: satuan lokal petak → bingkai (probe = titik lokal 1000, 1000). */
  #offset(c) {
    const [x, y] = this.toFrame(c.origin), [px, py] = this.toFrame(c.probe);
    return [x, y, (px - x) / 1000, (py - y) / 1000];
  }

  #animate() {
    if (this.animating) return;
    this.animating = true;
    const step = (now) => {
      this.map?.triggerRepaint();
      if (this.#all().some((c) => now - c.born < c.span + 60)) requestAnimationFrame(step);
      else this.animating = false;
    };
    requestAnimationFrame(step);
  }

  #alloc(c) {
    const { gl } = this;
    c.vao = gl.createVertexArray();
    c.vbo = gl.createBuffer();
    c.ibo = gl.createBuffer();
    gl.bindVertexArray(c.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, c.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, c.vertices, gl.STATIC_DRAW);
    [[0, 3, gl.FLOAT, false, 0], [1, 4, gl.BYTE, true, 12], [2, 4, gl.FLOAT, false, 16], [3, 4, gl.UNSIGNED_BYTE, true, 32], [4, 4, gl.UNSIGNED_BYTE, true, 36], [5, 4, gl.UNSIGNED_BYTE, true, 40], [6, 1, gl.FLOAT, false, 44]]
      .forEach(([l, n, type, norm, o]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, type, norm, STRIDE, o); });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, c.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, c.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    c.count = c.indices.length;
    c.vertices = c.indices = null; // sudah di GPU
    this.#allocTrees(c);
  }
  #allocTrees(c) {
    const { gl } = this;
    c.tn = c.trees.length / 6;
    if (!c.vaoT) {
      c.vaoT = gl.createVertexArray();
      c.bufT = gl.createBuffer();
      gl.bindVertexArray(c.vaoT);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.treeGeo.vbo);
      [[0, 3, 0], [1, 3, 12], [2, 1, 24]].forEach(([l, n, o]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 28, o); });
      gl.bindBuffer(gl.ARRAY_BUFFER, c.bufT);
      [[3, 4, 0], [4, 2, 16]].forEach(([l, n, o]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 24, o); gl.vertexAttribDivisor(l, 1); });
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.treeGeo.ibo);
      gl.bindVertexArray(null);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, c.bufT);
    gl.bufferData(gl.ARRAY_BUFFER, c.trees, gl.STATIC_DRAW);
  }
  #free(c) {
    const { gl } = this;
    if (!gl || !c.vao) return;
    gl.deleteVertexArray(c.vao);
    gl.deleteVertexArray(c.vaoT);
    for (const b of [c.vbo, c.ibo, c.bufT]) gl.deleteBuffer(b);
  }
  #touch() {
    this.dirty = true;
    this.map?.painter?.context?.setDirty?.();
    this.map?.triggerRepaint();
  }

  // ---------------------------------------------------------------- keadaan

  setSun(sun, atmo) {
    this.sun = sun;
    if (atmo) this.atmo = atmo;
    this.dirty = true;
    this.map?.triggerRepaint();
  }
  setVisible(part, on) { this.show[part] = on; this.dirty = true; this.map?.triggerRepaint(); }
  setQuality(on) { this.mode = on ? 1 : 0; this.map?.triggerRepaint(); }
  setHover(id) { if (id === this.hover) return; this.hover = id; this.map?.triggerRepaint(); }
  /** Titik [x, y] lokal yang harus selalu terlihat (pejalan saat simulasi). */
  setFocus(xy) { this.focus = xy; }

  #sunVec() {
    const alt = (Math.max(this.sun.altitude, 1.5) * Math.PI) / 180, az = (this.sun.azimuth * Math.PI) / 180;
    return [Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)];
  }

  /** Kotak cahaya ortografis mengelilingi pusat pandang; dikunci ke kisi agar bayangan tidak merayap. */
  #lightMatrix() {
    const c = this.map.getCenter();
    const [cx, cy] = this.toFrame([c.lng, c.lat]);
    const R = Math.max(260, Math.min(1900, 900 * 2 ** (15.6 - this.map.getZoom())));
    const L = this.#sunVec();
    const k = this.lm;
    if (!this.dirty && k && Math.hypot(cx - k.cx, cy - k.cy) < k.R * 0.18 && R / k.R < 1.25 && R / k.R > 0.6) return false;
    const rl = Math.hypot(L[0], L[1]) || 1;
    const r = rl < 1e-4 ? [1, 0, 0] : [L[1] / rl, -L[0] / rl, 0];
    const u = [r[1] * L[2] - r[2] * L[1], r[2] * L[0] - r[0] * L[2], r[0] * L[1] - r[1] * L[0]];
    const s = 1 / (R * 1.35), d = 1 / (R * 2 + 900);
    const t = (v) => v[0] * cx + v[1] * cy;
    this.lm = { cx, cy, R, m: [r[0] * s, u[0] * s, -L[0] * d, 0, r[1] * s, u[1] * s, -L[1] * d, 0, r[2] * s, u[2] * s, -L[2] * d, 0, -t(r) * s, -t(u) * s, t(L) * d, 1] };
    return true;
  }

  prerender(gl) {
    if (!this.origin || this.sun.altitude <= 2 || this.map.getZoom() < 12.2) return;
    if (!this.#lightMatrix()) return;
    this.dirty = false;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.size, this.size);
    gl.depthRange(0, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.6, 3);
    const { cx, cy, R } = this.lm, reach = R * 1.95; // termasuk sudut kotak cahaya
    const list = this.#all().filter((c) => c.vao && Math.hypot(c.o[0] - cx, c.o[1] - cy) < reach + c.radius);
    const pass = ({ p, u }, draw) => {
      gl.useProgram(p);
      gl.uniformMatrix4fv(u.uL, false, new Float32Array(this.lm.m));
      for (const c of list) { gl.uniform4fv(u.uO, c.o); draw(c); }
    };
    if (this.show.buildings) pass(this.pDepth, (c) => { gl.bindVertexArray(c.vao); gl.drawElements(gl.TRIANGLES, c.count, gl.UNSIGNED_INT, 0); });
    if (this.show.trees) pass(this.pDepthTree, (c) => {
      if (!c.tn) return;
      gl.bindVertexArray(c.vaoT);
      gl.drawElementsInstanced(gl.TRIANGLES, this.treeGeo.count, gl.UNSIGNED_SHORT, 0, c.tn);
    });
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  render(gl, arg) {
    if (!this.origin || this.map.getZoom() < 12.2) return;
    const M = mul(arg?.defaultProjectionData?.mainMatrix ?? arg?.modelViewProjectionMatrix ?? arg, this.model);
    const eye = eyeOf(M), a = this.atmo, day = this.sun.altitude > 2;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    const now = performance.now(), ao = this.area?.o;
    const focus = this.focus && ao ? [this.focus[0] * ao[2] + ao[0], this.focus[1] * ao[3] + ao[1], 1.5] : [0, 0, 0];
    const c0 = this.map.getCenter(), [ex, ey] = this.toFrame([c0.lng, c0.lat]), zoom = this.map.getZoom();
    const seen = this.#all().filter((c) => c.vao && (c === this.area || (zoom >= 13.6 && visible(M, c))));
    const each = (u, draw) => {
      for (const c of seen) {
        gl.uniform4fv(u.uO, c.o);
        gl.uniform1f(u.uGrow, Math.min(1, (now - c.born) / c.span));
        draw(c);
      }
    };
    const common = ({ p, u }) => {
      gl.useProgram(p);
      gl.uniformMatrix4fv(u.uM, false, new Float32Array(M));
      gl.uniformMatrix4fv(u.uL, false, new Float32Array(this.lm?.m || this.model));
      gl.uniform3fv(u.uEye, eye);
      gl.uniform3fv(u.uSun, this.#sunVec());
      gl.uniform3fv(u.uSunCol, a.sun);
      gl.uniform3fv(u.uSky, lin(a.sky));
      gl.uniform3fv(u.uHor, lin(a.horizon));
      gl.uniform1f(u.uNight, a.night);
      gl.uniform1f(u.uShadowOn, day && this.lm ? 1 : 0);
      gl.uniform1f(u.uTexel, 1 / this.size);
      gl.uniform1f(u.uFocusOn, this.focus ? 1 : 0);
      gl.uniform3fv(u.uFocus, focus);
      gl.uniform1i(u.uSh, 0);
    };
    if (this.show.buildings) {
      common(this.pCity);
      gl.uniform1f(this.pCity.u.uMode, this.mode);
      each(this.pCity.u, (c) => {
        gl.uniform1f(this.pCity.u.uHover, c === this.area ? this.hover : -9);
        gl.bindVertexArray(c.vao);
        gl.drawElements(gl.TRIANGLES, c.count, gl.UNSIGNED_INT, 0);
      });
    }
    if (this.show.trees && zoom > 13.6) {
      common(this.pTree);
      each(this.pTree.u, (c) => {
        if (!c.tn || (c !== this.area && Math.hypot(c.o[0] - ex, c.o[1] - ey) > 1300)) return;
        gl.bindVertexArray(c.vaoT);
        gl.drawElementsInstanced(gl.TRIANGLES, this.treeGeo.count, gl.UNSIGNED_SHORT, 0, c.tn);
      });
    }
    if (this.show.shadows && this.show.buildings && day && this.lm && this.chunks.size && zoom >= 13.6) {
      common(this.pGround);
      const u = this.pGround.u, b = this.area?.bbox;
      gl.uniform3fv(u.uG, [this.lm.cx, this.lm.cy, this.lm.R * 1.25]);
      gl.uniform4fv(u.uBox, b ? [...this.toFrame([b[0], b[1]]), ...this.toFrame([b[2], b[3]])] : [0, 0, 0, 0]);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.bindVertexArray(this.vaoG);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);
  }
}
