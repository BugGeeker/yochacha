import * as T from "three";
import type { Doc, MapFile } from "./store";
const vertexShader = `
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
uniform float width;
varying vec3 dye, normalV;
varying vec2 vPaint;
void main(){
 #include <beginnormal_vertex>
 #include <skinbase_vertex>
 #include <skinnormal_vertex>
 #include <begin_vertex>
 #include <morphtarget_vertex>
 #include <skinning_vertex>
 normalV=normalize(normalMatrix*objectNormal);
 vPaint=uv;
 #ifdef USE_COLOR
 dye=color.rgb;
 #else
 dye=vec3(1.);
 #endif
 transformed+=normalize(objectNormal)*width;
 #include <project_vertex>
}`;
const fragmentShader = `
varying vec3 normalV,dye;
varying vec2 vPaint;
uniform vec3 tint;
uniform sampler2D paint;
uniform vec3 key,fill,rim,dir,shade;
uniform float ambient,alpha,amount,steps,width;
void main(){
 vec3 n=normalize(normalV);
 if(!gl_FrontFacing)n=-n;
 float k=dot(n,dir);
 float f=max(0.,dot(n,vec3(-dir.x,.32,.67)));
 float level=.68*smoothstep(.06,.17,k)+.32*smoothstep(.5,.72,k);
 level=mix(.5+.5*k,level,steps);
 vec3 shadow=mix(shade,vec3(1.),.21);
 vec3 light=shadow*ambient+key*(.19+.52*level)+fill*(.2+.3*f);
 float edge=pow(1.-abs(n.z),3.);
 vec4 base=vec4(dye*tint,alpha);
 #ifdef HAS_PAINT
 base*=texture2D(paint,vPaint);
 #endif
 if(base.a<.01)discard;
 vec3 lit=base.rgb*light+rim*edge*(.24+.46*max(k,0.));
 gl_FragColor=vec4(width>0.?vec3(.040,.017,.069):mix(base.rgb,lit,amount),base.a);
 #include <colorspace_fragment>
}`;
export function toon(
  name: string,
  base: T.Material,
  outline = false,
  vertexColors = true,
) {
  const surface = base as T.MeshStandardMaterial;
  const mat = new T.ShaderMaterial({
    name,
    vertexColors,
    defines: surface.map ? { HAS_PAINT: 1 } : {},
    vertexShader,
    fragmentShader,
    side: outline ? T.BackSide : T.DoubleSide,
    transparent: base.transparent,
    depthWrite: base.depthWrite,
    uniforms: {
      paint: { value: surface.map ?? null },
      tint: { value: surface.color ?? new T.Color(0xffffff) },
      key: { value: new T.Color() },
      fill: { value: new T.Color() },
      rim: { value: new T.Color() },
      dir: { value: new T.Vector3() },
      shade: { value: new T.Color() },
      ambient: { value: 0 },
      alpha: { value: base.opacity },
      steps: { value: 1 },
      width: { value: 0 },
      amount: { value: 1 },
    },
  });
  return mat;
}
export function style(
  m: T.ShaderMaterial,
  doc: Doc,
  map: MapFile,
  wire: boolean,
) {
  const { light: l, mat } = doc,
    u = m.uniforms;
  const a = (l.az * Math.PI) / 180,
    b = (l.alt * Math.PI) / 180;
  u.dir.value.set(
    Math.sin(a) * Math.cos(b),
    Math.sin(b),
    Math.cos(a) * Math.cos(b),
  );
  u.key.value.set(l.color).multiplyScalar(l.key);
  u.fill.value.set(l.fillColor).multiplyScalar(l.fill);
  u.rim.value.set(l.rimColor).multiplyScalar(l.rim);
  u.shade.value.set(mat.shade);
  u.ambient.value = l.ambient;
  u.steps.value = mat.steps;
  u.amount.value =
    m.name === "Face" ? mat.face : (map.materials[m.name]?.shade ?? 1);
  if (m.side === T.BackSide) {
    u.width.value = 0.008 * mat.outline;
    m.visible = !wire && mat.outline > 0;
  } else m.wireframe = wire;
}
