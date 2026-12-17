// NIGHT SHIFT 400 — 街路灯の「周期ライト場」
//
// 埠頭の道路には等間隔にナトリウム灯が並ぶ。全部を本物の光源にすると重いので、
// 「いま描いている点から近い街路灯」をシェーダー内で数式から割り出して照らす。
// 道路・コンテナ・車体のすべてがこの同じ関数を使うので、どこまで走っても灯りが途切れない。

import * as THREE from 'three';

export const LAMP = { spacing: 36, height: 8.6, z: 7.2, color: new THREE.Color(1.0, 0.56, 0.22), intensity: 190 };

export const lampUniforms = {
  uLampGain: { value: 1 },
  uLampCol: { value: LAMP.color.clone() },
};

export const LAMP_GLSL = /* glsl */`
uniform float uLampGain;
uniform vec3 uLampCol;
vec3 lampField(vec3 wp, vec3 n) {
  const float S = ${LAMP.spacing.toFixed(1)};
  vec3 acc = vec3(0.0);
  for (int r = 0; r < 2; r++) {
    float zs = r == 0 ? -1.0 : 1.0;
    float off = r == 0 ? 0.0 : S * 0.5;
    float k0 = floor((wp.x - off) / S + 0.5);
    for (int i = -1; i <= 1; i++) {
      vec3 lp = vec3((k0 + float(i)) * S + off, ${LAMP.height.toFixed(1)}, zs * ${LAMP.z.toFixed(1)});
      vec3 L = lp - wp;
      float d2 = dot(L, L);
      vec3 l = L * inversesqrt(d2);
      float cone = smoothstep(0.1, 0.7, l.y);
      acc += max(dot(n, l), 0.0) * cone * ${LAMP.intensity.toFixed(1)} / (d2 + 8.0);
    }
  }
  return uLampCol * acc * uLampGain;
}
`;

/** 拡散光に加えて、塗装面に流れるハイライト（鏡面反射）も返す版。 */
export const LAMP_SPEC_GLSL = /* glsl */`
void lampFieldBRDF(vec3 wp, vec3 n, vec3 v, float shin, out vec3 diff, out vec3 spec) {
  const float S = ${LAMP.spacing.toFixed(1)};
  float dAcc = 0.0, sAcc = 0.0;
  float norm = (shin + 8.0) * 0.0398;
  for (int r = 0; r < 2; r++) {
    float zs = r == 0 ? -1.0 : 1.0;
    float off = r == 0 ? 0.0 : S * 0.5;
    float k0 = floor((wp.x - off) / S + 0.5);
    for (int i = -1; i <= 1; i++) {
      vec3 lp = vec3((k0 + float(i)) * S + off, ${LAMP.height.toFixed(1)}, zs * ${LAMP.z.toFixed(1)});
      vec3 L = lp - wp;
      float d2 = dot(L, L);
      vec3 l = L * inversesqrt(d2);
      float cone = smoothstep(0.1, 0.7, l.y);
      float e = max(dot(n, l), 0.0) * cone * ${LAMP.intensity.toFixed(1)} / (d2 + 8.0);
      dAcc += e;
      vec3 hv = l + v;
      vec3 h = hv * inversesqrt(max(dot(hv, hv), 1e-6));
      sAcc += e * norm * pow(clamp(dot(n, h), 0.0, 1.0), shin);
    }
  }
  diff = uLampCol * dAcc * uLampGain;
  spec = uLampCol * sAcc * uLampGain;
}
`;

/** MeshStandard / MeshPhysical 系の材質に、街路灯の光（拡散＋ハイライト）を足す。 */
export function applyLampField(material) {
  material.onBeforeCompile = shader => {
    shader.uniforms.uLampGain = lampUniforms.uLampGain;
    shader.uniforms.uLampCol = lampUniforms.uLampCol;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLFWorldPos;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 lfWP = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          lfWP = instanceMatrix * lfWP;
        #endif
        vLFWorldPos = (modelMatrix * lfWP).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vLFWorldPos;\n${LAMP_GLSL}\n${LAMP_SPEC_GLSL}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        {
          vec3 lfN = inverseTransformDirection(normal, viewMatrix);
          vec3 lfV = inverseTransformDirection(geometryViewDir, viewMatrix);
          vec3 lfD, lfS;
          float lfSh = clamp(2.0 / pow(max(material.roughness, 0.08), 4.0) - 2.0, 2.0, 500.0);
          lampFieldBRDF(vLFWorldPos, lfN, lfV, lfSh, lfD, lfS);
          reflectedLight.directDiffuse += lfD * material.diffuseColor * RECIPROCAL_PI;
          reflectedLight.directSpecular += lfS * material.specularColor * 0.6;
          #ifdef USE_CLEARCOAT
            vec3 lfCN = inverseTransformDirection(geometryClearcoatNormal, viewMatrix);
            float lfCS = clamp(2.0 / pow(max(material.clearcoatRoughness, 0.13), 4.0) - 2.0, 2.0, 1600.0);
            lampFieldBRDF(vLFWorldPos, lfCN, lfV, lfCS, lfD, lfS);
            float lfF = 0.04 + 0.96 * pow(clamp(1.0 - dot(lfCN, lfV), 0.0, 1.0), 5.0);
            clearcoatSpecularDirect += lfS * lfF * material.clearcoat;
          #endif
        }`);
  };
  material.customProgramCacheKey = () => 'lampfield3';
  return material;
}
